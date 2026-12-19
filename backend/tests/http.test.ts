import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/http/app.ts";

async function withServer(fn: (base: string) => Promise<void>) {
  const app = createApp(loadConfig({ NODE_ENV: "test" }));
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const address = app.server.address() as { port: number };
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    app.server.close();
  }
}

test("health public, catalogue behind login wall, signup unlocks", async () => {
  await withServer(async (base) => {
    const health = await fetch(`${base}/v1/health`);
    assert.equal(health.status, 200);
    assert.ok(health.headers.get("x-request-id"));

    const blocked = await fetch(`${base}/v1/catalogue/plans`);
    assert.equal(blocked.status, 401);
    const blockedBody = await blocked.json() as any;
    assert.equal(blockedBody.error.code, "UNAUTHORIZED");
    assert.ok(blockedBody.error.message_key);

    const signup = await fetch(`${base}/v1/auth/signup`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ahmed Test", phone: "08031234567", password: "password123" }),
    });
    assert.equal(signup.status, 201);
    const { tokens } = await signup.json() as any;

    const plans = await fetch(`${base}/v1/catalogue/plans?network=GLO`, {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    assert.equal(plans.status, 200);
    const body = await plans.json() as any;
    assert.ok(body.plans.length >= 2);
    assert.ok(body.plans.every((p: any) => p.network === "GLO"));

    const quote = await fetch(`${base}/v1/catalogue/quote`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${tokens.access_token}` },
      body: JSON.stringify({ plan_id: "glo-5gb-30d", recipient_phone: "08051234567", payment_method: "wallet" }),
    });
    assert.equal(quote.status, 200);
    const quoteBody = await quote.json() as any;
    assert.equal(quoteBody.quote.cashback_kobo, 0);
    assert.equal(quoteBody.quote.price_kobo, 199500);
  });
});

test("root serves bundled frontend login wall, API stays behind auth", async () => {
  await withServer(async (base) => {
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    assert.match(root.headers.get("content-type") ?? "", /text\/html/);
    const html = await root.text();
    assert.match(html, /OmooData/);
    assert.doesNotMatch(html, /UNAUTHORIZED/);
    // CSP must allow same-origin assets or the page renders unstyled
    // and stuck on "Connecting…" (API CSP is default-src 'none').
    const csp = root.headers.get("content-security-policy") ?? "";
    assert.match(csp, /style-src 'self'/);
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /img-src 'self' data: blob:/);
    assert.doesNotMatch(csp, /default-src 'none'/);
    const mime: Record<string, RegExp> = {
      "/styles.css": /text\/css/, "/api.js": /text\/javascript/,
      "/app.js": /text\/javascript/, "/assets/logo.svg": /image\/svg\+xml/,
    };
    for (const asset of Object.keys(mime)) {
      const r = await fetch(`${base}${asset}`);
      assert.equal(r.status, 200, asset);
      assert.match(r.headers.get("content-type") ?? "", mime[asset], asset);
      // Every static asset must carry the static CSP, not the API
      // default-src 'none' (live regression: stale push staging copy).
      const assetCsp = r.headers.get("content-security-policy") ?? "";
      assert.match(assetCsp, /default-src 'self'/, asset);
      assert.doesNotMatch(assetCsp, /default-src 'none'/, asset);
      assert.equal(r.headers.get("cache-control"), "no-cache", asset);
      await r.arrayBuffer();
    }
    const health = await fetch(`${base}/v1/health`);
    assert.equal(health.status, 200);
    assert.match(health.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    const blocked = await fetch(`${base}/v1/catalogue/plans`);
    assert.equal(blocked.status, 401);
  });
});
