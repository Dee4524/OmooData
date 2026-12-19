import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/http/app.ts";

const pub = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
const front = (f: string) =>
  readFileSync(new URL(`../../omoodata-frontend/${f}`, import.meta.url), "utf8");

test("buy handler: no native confirm, visible errors, in-page confirmation", () => {
  const app = pub("app.js");
  assert.doesNotMatch(app, /\bconfirm\(/); // native confirm can silently no-op in webviews
  assert.match(app, /id="buyMsg"|buyMsg\(/);
  assert.match(app, /No plan selected/);
  assert.match(app, /valid Nigerian phone number/);
  assert.match(app, /is not enough for/); // wallet pre-check, visible before confirm
  assert.match(app, /confirmText=`Buy \$\{plan\.label\}/); // in-page confirmation
  assert.match(app, /Api\.quote\(net,plan,phone,pay\)/); // server quote before confirm
  assert.match(app, /btn\.disabled=true/);
  assert.match(app, /showReceipt\(o\)/);
  assert.match(app, /catch\(e\)\{const m=/); // errors surfaced, never swallowed
  const html = pub("index.html");
  assert.match(html, /id="buyMsg"[^>]*aria-live="polite"/);
  assert.match(html, /id="modalCancel"/);
  const api = pub("api.js");
  assert.match(api, /No connection to OmooData/);
  assert.match(api, /if \(!plan \|\| !plan\.id\)/);
});

test("ported warning refreshes on network switch, not only phone input", () => {
  const app = pub("app.js");
  assert.match(app, /function updatePorted\(\)/);
  assert.match(app, /net=b\.dataset\.n;buyMsg\(''\);renderNets\(\);renderPlans\(\);updatePorted\(\)/);
  assert.match(app, /\$\('#phone'\)\.oninput=\(\)=>\{buyMsg\(''\);updatePorted\(\)\}/);
  assert.match(app, /we warn, never block/);
});

test("frontend/ and backend/public copies stay in sync", () => {
  for (const f of ["app.js", "api.js", "index.html"]) assert.equal(front(f), pub(f), f);
});

test("backend order E2E: wallet insufficient visible, topup then buy delivered, card delivered", async () => {
  const app = createApp(loadConfig({ NODE_ENV: "test" }));
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const j = async (p: string, m = "GET", b?: object, t?: string) => {
    const r = await fetch(base + p, { method: m,
      headers: { "content-type": "application/json", ...(t ? { authorization: "Bearer " + t } : {}) },
      body: b ? JSON.stringify(b) : undefined });
    return [r.status, await r.json()] as [number, any];
  };
  try {
    const [, s] = await j("/v1/auth/signup", "POST",
      { name: "Buy Test", phone: "08031234567", password: "password123" });
    const t = s.tokens.access_token;
    // empty wallet: clear, visible error (frontend pre-checks this too)
    const [ws, w] = await j("/v1/orders", "POST",
      { plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
        payment_method: "wallet", idempotency_key: "buy-test-w1" }, t);
    assert.equal(ws, 422);
    assert.equal(w.error.code, "INSUFFICIENT_FUNDS");
    assert.match(w.error.message, /wallet balance is not enough/i);
    // fund wallet (test-mode simulate) then wallet buy delivers
    const [, top] = await j("/v1/wallet/topup", "POST",
      { amount_kobo: 100000, payment_method: "card", idempotency_key: "buy-test-top1" }, t);
    await j(`/v1/payments/${top.payment.reference}/mock/simulate-success`, "POST", {}, t);
    const [bs, buy] = await j("/v1/orders", "POST",
      { plan_id: "mtn-1gb-30d", recipient_phone: "08051234567", // Glo-looking, MTN plan: warn, never block
        payment_method: "wallet", idempotency_key: "buy-test-w2" }, t);
    assert.equal(bs, 201);
    assert.equal(buy.order.status, "delivered");
    assert.ok(buy.order.cashback_kobo > 0);
    // card buy: awaiting_payment -> simulate -> delivered
    const [, card] = await j("/v1/orders", "POST",
      { plan_id: "glo-1gb-30d", recipient_phone: "08051234567",
        payment_method: "card", idempotency_key: "buy-test-c1" }, t);
    assert.equal(card.order.status, "awaiting_payment");
    const [, done] = await j(
      `/v1/payments/${card.payment.reference}/mock/simulate-success`, "POST", {}, t);
    assert.equal(done.order.status, "delivered");
    assert.equal(done.order.cashback_kobo, 0); // Glo: no cashback
    const [, orders] = await j("/v1/orders", "GET", undefined, t);
    assert.equal(orders.orders.filter((o: any) => o.status === "delivered").length, 2);
  } finally { app.server.close(); }
});
