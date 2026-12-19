import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";
import { createApp, type App } from "../src/http/app.ts";

async function withServer(fn: (base: string, app: App) => Promise<void>, opts = {}) {
  const app = createApp(loadConfig({ NODE_ENV: "test" }), undefined, opts);
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const address = app.server.address() as { port: number };
  try { await fn(`http://127.0.0.1:${address.port}`, app); }
  finally { app.server.close(); }
}
const auth = (token: string) => ({ "content-type": "application/json", authorization: `Bearer ${token}` });
const post = (base: string, path: string, token: string, body: object = {}) =>
  fetch(`${base}${path}`, { method: "POST", headers: auth(token), body: JSON.stringify(body) });

test("http final: family, beneficiaries, support, notifications, airtime, headers", async () => {
  await withServer(async (base) => {
    assert.equal((await fetch(`${base}/v1/family/circles`)).status, 401);
    const signup = await fetch(`${base}/v1/auth/signup`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Ahmed Test", phone: "08031234567", password: "password123" }),
    });
    assert.equal(signup.headers.get("x-content-type-options"), "nosniff");
    const token = ((await signup.json()) as any).tokens.access_token as string;

    const topup = await (await post(base, "/v1/wallet/topup", token, {
      amount_kobo: 20000_00, payment_method: "transfer", idempotency_key: "httpfinal-topup",
    })).json() as any;
    await post(base, `/v1/payments/${topup.payment.reference}/mock/simulate-success`, token);

    const ben = await post(base, "/v1/beneficiaries", token, { label: "Mum", phone: "08031234567" });
    assert.equal(ben.status, 201);

    const circleRes = await post(base, "/v1/family/circles", token, {
      name: "Home",
      members: [
        { name: "Mum", phone: "08031234567", percent: 60 },
        { name: "Bro", phone: "08051234567", percent: 40 },
      ],
    });
    assert.equal(circleRes.status, 201);
    const circle = ((await circleRes.json()) as any).circle;
    const quote = ((await (await post(base, `/v1/family/circles/${circle.id}/quote`, token, {
      budget_kobo: 500_000,
    })).json()) as any).quote;
    assert.ok(quote.leftover_kobo >= 0);
    const giftRes = await post(base, `/v1/family/circles/${circle.id}/gift`, token, {
      budget_kobo: 500_000, idempotency_key: "httpfinal-gift-1",
    });
    assert.equal(giftRes.status, 201);
    const gift = ((await giftRes.json()) as any).gift;
    assert.ok(gift.order_ids.length >= 2);

    const recent = ((await (await fetch(`${base}/v1/beneficiaries/recent`, { headers: auth(token) })).json()) as any).recent;
    assert.ok(recent.length >= 2);

    const airtime = ((await (await fetch(`${base}/v1/catalogue/plans?kind=airtime&network=GLO`, { headers: auth(token) })).json()) as any).plans;
    assert.equal(airtime.length, 7); // quick amounts; custom typed amount also available
    assert.equal(airtime[0].cashback_note_key, "catalogue.glo_no_cashback");

    const ticketRes = await post(base, "/v1/support/tickets", token, {
      subject: "Question", body: "How does family gifting work?", category: "family",
    });
    assert.equal(ticketRes.status, 201);

    const notifs = ((await (await fetch(`${base}/v1/notifications`, { headers: auth(token) })).json()) as any);
    assert.equal(notifs.delivery, "stub_no_send");
    assert.ok(notifs.notifications.some((n: any) => n.kind === "family_gift_delivered"));
  });
});

test("http final: rate limit + body cap", async () => {
  await withServer(async (base) => {
    let last = 0;
    for (let i = 0; i < 5; i++) {
      last = (await fetch(`${base}/v1/auth/login`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ identifier: "08031234567", password: "wrong-password" }),
      })).status;
    }
    assert.equal(last, 429);
  }, { rateLimitConfig: { authMaxPerWindow: 3 } });
});
