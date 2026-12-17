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
  return { token: body.tokens.access_token as string, userId: body.user.id as string };
}
const auth = (token: string) => ({ "content-type": "application/json", authorization: `Bearer ${token}` });
const post = (base: string, path: string, token: string, body: object = {}) =>
  fetch(`${base}${path}`, { method: "POST", headers: auth(token), body: JSON.stringify(body) });

test("http 9-11: rewards behind login wall, unlock, check-in, redeem guards", async () => {
  await withServer(async (base) => {
    assert.equal((await fetch(`${base}/v1/rewards`)).status, 401);
    assert.equal((await fetch(`${base}/v1/rewards/check-in`, { method: "POST", body: "{}" })).status, 401);
    const { token } = await signup(base, "08031234567");

    const locked = await (await fetch(`${base}/v1/rewards`, { headers: auth(token) })).json() as any;
    assert.equal(locked.rewards.checkin.unlocked, false);
    assert.equal(locked.rewards.redeem_min_coins, 1000);
    assert.equal((await post(base, "/v1/rewards/check-in", token)).status, 403);

    // Top up ₦20,000 and deliver ₦11,970 to unlock check-in.
    const topup = await (await post(base, "/v1/wallet/topup", token, {
      amount_kobo: 20000_00, payment_method: "transfer", idempotency_key: "http911-topup-1",
    })).json() as any;
    await post(base, `/v1/payments/${topup.payment.reference}/mock/simulate-success`, token);
    for (const [i, recipient] of ["08031234567", "08051234567", "08021234567"].entries()) {
      const res = await post(base, "/v1/orders", token, {
        plan_id: "airtel-10gb-30d", recipient_phone: recipient,
        payment_method: "wallet", idempotency_key: `http911-order-${i}`,
      });
      assert.equal(res.status, 201);
      assert.equal((await res.json() as any).order.status, "delivered");
    }
    const checkin = await post(base, "/v1/rewards/check-in", token, { idempotency_key: "http911-checkin" });
    assert.equal(checkin.status, 201);
    const checkinBody = await checkin.json() as any;
    assert.equal(checkinBody.checkin.coins_awarded, 10);
    assert.equal(checkinBody.rewards.coins_balance, 10);
    assert.equal((await post(base, "/v1/rewards/check-in", token, { idempotency_key: "http911-checkin2" })).status, 409);
    // 10 coins is below the 1,000-coin redeem minimum.
    const redeem = await post(base, "/v1/rewards/redeem", token, {
      coins: 10, idempotency_key: "http911-redeem-1",
    });
    assert.equal(redeem.status, 422);
    assert.equal((await redeem.json() as any).error.code, "REDEEM_BELOW_MIN");
  });
});

test("http 9-11: admin/fraud endpoints role-gated; board, float, recon, alerts stub", async () => {
  await withServer(async (base, app) => {
    const { token } = await signup(base, "08051234567");
    for (const path of [
      "/v1/admin/orders/board", "/v1/admin/float", "/v1/admin/alerts",
      "/v1/admin/fraud/reviews", "/v1/admin/fraud/holds", "/v1/admin/reconciliation/latest",
    ]) {
      assert.equal((await fetch(`${base}${path}`, { headers: auth(token) })).status, 403, path);
    }
    assert.equal((await post(base, "/v1/admin/reconciliation/run", token)).status, 403);
    assert.equal((await post(base, "/v1/admin/fraud/chargebacks", token, {
      user_id: "x", amount_kobo: 100,
    })).status, 403);

    for (const u of app.auth.users.values()) u.role = "admin";
    const board = await (await fetch(`${base}/v1/admin/orders/board`, { headers: auth(token) })).json() as any;
    assert.equal(board.board.total_orders, 0);
    assert.equal(board.board.counts_by_status.delivered, 0);
    const float = await (await fetch(`${base}/v1/admin/float`, { headers: auth(token) })).json() as any;
    assert.equal(float.float.provider_balance_kobo, 1_000_000_00);
    assert.equal(float.float.estimated_hours_cover, null);
    const recon = await post(base, "/v1/admin/reconciliation/run", token, {});
    assert.equal(recon.status, 201);
    assert.equal((await recon.json() as any).reconciliation.status, "clean");
    const alert = await post(base, "/v1/admin/alerts/test", token, { message: "hello stub" });
    assert.equal(alert.status, 201);
    const alertBody = await alert.json() as any;
    assert.equal(alertBody.telegram_mode, "stub");
    assert.equal(alertBody.alert.delivery, "stub_no_send");
    assert.equal(alertBody.alert.sent_at, null);
    const alerts = await (await fetch(`${base}/v1/admin/alerts`, { headers: auth(token) })).json() as any;
    assert.equal(alerts.alerts.length, 1);
    const reviews = await (await fetch(`${base}/v1/admin/fraud/reviews?status=pending`, {
      headers: auth(token),
    })).json() as any;
    assert.deepEqual(reviews.reviews, []);
  });
});

test("http 9-11: chargeback hold freezes customer orders until released", async () => {
  await withServer(async (base, app) => {
    const customer = await signup(base, "08021234567");
    const admin = await signup(base, "08061234567");
    for (const u of app.auth.users.values()) {
      if (u.id === admin.userId) u.role = "admin";
    }
    const chargeback = await post(base, "/v1/admin/fraud/chargebacks", admin.token, {
      user_id: customer.userId, amount_kobo: 415_00, reason: "dispute",
    });
    assert.equal(chargeback.status, 201);
    const cbBody = await chargeback.json() as any;
    assert.equal(cbBody.chargeback.status, "open");

    const blocked = await post(base, "/v1/orders", customer.token, {
      plan_id: "mtn-1gb-30d", recipient_phone: "08021234567",
      payment_method: "card", idempotency_key: "http911-cb-order",
    });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json() as any).error.code, "ACCOUNT_ON_HOLD");
    const rewards = await (await fetch(`${base}/v1/rewards`, {
      headers: auth(customer.token),
    })).json() as any;
    assert.equal(rewards.rewards.frozen, true);

    const release = await post(
      base, `/v1/admin/fraud/holds/${cbBody.chargeback.hold_id}/release`,
      admin.token, { reason: "resolved" },
    );
    assert.equal(release.status, 200);
    const allowed = await post(base, "/v1/orders", customer.token, {
      plan_id: "mtn-1gb-30d", recipient_phone: "08021234567",
      payment_method: "card", idempotency_key: "http911-cb-order2",
    });
    assert.equal(allowed.status, 201);
  });
});
