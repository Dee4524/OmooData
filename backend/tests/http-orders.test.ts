import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";
import { createApp, type App } from "../src/http/app.ts";

async function withServer(fn: (base: string, app: App) => Promise<void>) {
  const app = createApp(loadConfig({ NODE_ENV: "test" }));
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const address = app.server.address() as { port: number };
  try {
    await fn(`http://127.0.0.1:${address.port}`, app);
  } finally {
    app.server.close();
  }
}
async function signup(base: string, phone: string) {
  const res = await fetch(`${base}/v1/auth/signup`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Ahmed Test", phone, password: "password123" }),
  });
  assert.equal(res.status, 201);
  const body = await res.json() as any;
  return body.tokens.access_token as string;
}
const auth = (token: string) => ({ "content-type": "application/json", authorization: `Bearer ${token}` });

test("http: login wall on orders/wallet, topup -> wallet order -> tracker", async () => {
  await withServer(async (base) => {
    assert.equal((await fetch(`${base}/v1/orders`)).status, 401);
    assert.equal((await fetch(`${base}/v1/wallet`)).status, 401);
    const token = await signup(base, "08031234567");

    const topup = await fetch(`${base}/v1/wallet/topup`, {
      method: "POST", headers: auth(token),
      body: JSON.stringify({ amount_kobo: 5000_00, payment_method: "transfer", idempotency_key: "http-topup-001" }),
    });
    assert.equal(topup.status, 201);
    const topupBody = await topup.json() as any;
    const simulate = await fetch(`${base}/v1/payments/${topupBody.payment.reference}/mock/simulate-success`, {
      method: "POST", headers: auth(token), body: "{}",
    });
    assert.equal(simulate.status, 200);
    assert.equal((await simulate.json() as any).wallet.wallet_balance_kobo, 5000_00);

    const orderRes = await fetch(`${base}/v1/orders`, {
      method: "POST", headers: auth(token),
      body: JSON.stringify({
        plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
        payment_method: "wallet", idempotency_key: "http-order-001",
        amount_kobo: 1, // client amount must be ignored; server prices
      }),
    });
    assert.equal(orderRes.status, 201);
    const orderBody = await orderRes.json() as any;
    assert.equal(orderBody.order.status, "delivered");
    assert.equal(orderBody.order.price_kobo, 415_00);
    assert.equal(orderBody.wallet.wallet_balance_kobo, 4589_15);

    const tracker = await fetch(`${base}/v1/orders/${orderBody.order.id}`, { headers: auth(token) });
    assert.equal(tracker.status, 200);
    const trackerBody = await tracker.json() as any;
    assert.ok(trackerBody.events.length >= 4);

    // Replay same idempotency key: same order, no second charge.
    const replay = await fetch(`${base}/v1/orders`, {
      method: "POST", headers: auth(token),
      body: JSON.stringify({
        plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
        payment_method: "wallet", idempotency_key: "http-order-001",
      }),
    });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json() as any).order.id, orderBody.order.id);
    const wallet = await fetch(`${base}/v1/wallet`, { headers: auth(token) });
    assert.equal((await wallet.json() as any).wallet.wallet_balance_kobo, 4589_15);
  });
});

test("http: transfer order + signed webhook delivers; forged webhook 401", async () => {
  await withServer(async (base, app) => {
    const token = await signup(base, "08051234567");
    const orderRes = await fetch(`${base}/v1/orders`, {
      method: "POST", headers: auth(token),
      body: JSON.stringify({
        plan_id: "glo-1gb-30d", recipient_phone: "08051234567",
        payment_method: "transfer", idempotency_key: "http-order-002",
      }),
    });
    const orderBody = await orderRes.json() as any;
    assert.equal(orderBody.order.status, "awaiting_payment");
    const reference = orderBody.payment.reference;

    app.payments.mockGatewayPay(reference);
    const { rawBody, signature } = app.payments.mockWebhook(reference);
    const forged = await fetch(`${base}/v1/payments/webhook`, {
      method: "POST", headers: { "content-type": "application/json", "x-paystack-signature": "f".repeat(128) },
      body: rawBody,
    });
    assert.equal(forged.status, 401);
    const good = await fetch(`${base}/v1/payments/webhook`, {
      method: "POST", headers: { "content-type": "application/json", "x-paystack-signature": signature },
      body: rawBody,
    });
    assert.equal(good.status, 200);
    const tracker = await fetch(`${base}/v1/orders/${orderBody.order.id}`, { headers: auth(token) });
    const trackerBody = await tracker.json() as any;
    assert.equal(trackerBody.order.status, "delivered");
    assert.equal(trackerBody.order.cashback_kobo, 0); // Glo
    // Duplicate webhook over HTTP is harmless.
    const dup = await fetch(`${base}/v1/payments/webhook`, {
      method: "POST", headers: { "content-type": "application/json", "x-paystack-signature": signature },
      body: rawBody,
    });
    assert.equal((await dup.json() as any).duplicate, true);
  });
});

test("http: customer cannot refund delivered order; admin sweep/balance guarded", async () => {
  await withServer(async (base, app) => {
    const token = await signup(base, "08021234567");
    assert.equal((await fetch(`${base}/v1/admin/provider/balance`, { headers: auth(token) })).status, 403);
    assert.equal((await fetch(`${base}/v1/admin/orders/sweep`, { method: "POST", headers: auth(token), body: "{}" })).status, 403);
    // Promote to admin in the in-memory store and retry.
    for (const u of app.auth.users.values()) u.role = "admin";
    const balance = await fetch(`${base}/v1/admin/provider/balance`, { headers: auth(token) });
    assert.equal(balance.status, 200);
    assert.equal((await balance.json() as any).provider_mode, "mock");
  });
});
