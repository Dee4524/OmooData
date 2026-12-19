import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/http/app.ts";

const pub = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");

test("hidden wins over modal/auth display (no blank OK overlay)", () => {
  const css = pub("styles.css");
  assert.match(css, /\[hidden\]\{display:none!important\}/);
  const html = pub("index.html");
  // modal lives outside #app so it can show pre-login and never overlays home blank
  assert.ok(html.indexOf('id="modal"') > html.indexOf('id="support"'));
  assert.match(html, /id="modal" class="modal" hidden/);
  const app = pub("app.js");
  assert.doesNotMatch(app, /\balert\(/);
  assert.match(app, /if\(!msg\)return/); // never show empty modal
  assert.match(app, /Api\.restore\(\)/); // session restore on load
  const api = pub("api.js");
  assert.match(api, /async restore\(\)/);
  assert.match(api, /live\('\/me'\)/);
  assert.match(api, /setItem\('omd_access'/);
  assert.match(api, /setItem\('omd_refresh'/);
});

test("persisted token restores session via /v1/me after reload", async () => {
  const app = createApp(loadConfig({ NODE_ENV: "test" }));
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  try {
    const signup = await fetch(`${base}/v1/auth/signup`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Restore Test", phone: "08039876543", password: "password123" }),
    });
    assert.equal(signup.status, 201);
    const { tokens, user } = await signup.json() as any;
    assert.ok(tokens.access_token && tokens.refresh_token);
    const me = await fetch(`${base}/v1/me`, {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    assert.equal(me.status, 200);
    assert.equal(((await me.json()) as any).user.name, user.name);
  } finally { app.server.close(); }
});
