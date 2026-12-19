// High-severity QA regressions: concurrency, partial failure, provider
// throws, chargeback separation, customer-field stripping, malformed
// input, staff refund, rate-limit/CORS, support/beneficiary/notification.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { buildStack, topUpWallet } from "./helpers.ts";
import { FamilyService } from "../src/family/family.ts";
import { NotificationOutbox } from "../src/notifications/notifications.ts";
import { loadConfig } from "../src/config.ts";
import { AuditLog } from "../src/audit.ts";
import { AuthService } from "../src/auth/service.ts";
import { createApp } from "../src/http/app.ts";
import { publicOrder } from "../src/orders/orders.ts";
import { publicPayment } from "../src/payments/payments.ts";
import { RateLimiter } from "../src/security/security.ts";
import { SupportService } from "../src/support/support.ts";
import { BeneficiaryService } from "../src/beneficiaries/beneficiaries.ts";

const members = [
  { name: "Mum", phone: "08031234567", percent: 50 },
  { name: "Bro", phone: "08051234567", percent: 50 },
];
function familyStack() {
  const s = buildStack();
  const family = new FamilyService({
    catalogue: s.catalogue, ledger: s.ledger, checkout: s.checkout,
    now: s.now, notifications: new NotificationOutbox(s.now), audit: s.audit,
  });
  return { ...s, family };
}

test("family: concurrent same-key different payload -> one gift + 409; partial failure drains prepaid", async () => {
  const s = familyStack();
  await topUpWallet(s, "u1", 2_000_000);
  const circle = s.family.createCircle("u1", { members });
  const results = await Promise.allSettled([
    s.family.execute("u1", circle.id, { budget_kobo: 500_000, idempotency_key: "fam-conc-0001" }),
    s.family.execute("u1", circle.id, { budget_kobo: 600_000, idempotency_key: "fam-conc-0001" }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const rejected = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
  assert.equal(rejected.reason.code, "IDEMPOTENCY_CONFLICT");
  assert.equal(rejected.reason.status, 409);
  assert.equal(s.family.gifts.size, 1);

  // Checkout throws after release for one member: gift recorded partial,
  // leftover is actual prepaid remaining, nothing stranded, no throw.
  const s2 = familyStack();
  await topUpWallet(s2, "u1", 2_000_000);
  const before = s2.wallet.balanceKobo("u1");
  const circle2 = s2.family.createCircle("u1", { members });
  const original = s2.checkout.createOrder.bind(s2.checkout);
  s2.checkout.createOrder = async (input: any) => {
    if (input.recipient_phone.endsWith("8051234567")) throw new Error("boom");
    return original(input);
  };
  const { gift } = await s2.family.execute("u1", circle2.id, {
    budget_kobo: 500_000, idempotency_key: "fam-partial-01",
  });
  assert.equal(gift.status, "partial");
  assert.equal(s2.ledger.balance(s2.ledger.system("family_prepaid").id), 0);
  assert.ok(s2.wallet.balanceKobo("u1") < before); // only delivered member spent (net of cashback)
  const replay = await s2.family.execute("u1", circle2.id, {
    budget_kobo: 500_000, idempotency_key: "fam-partial-01",
  });
  assert.equal(replay.replayed, true);
  await assert.rejects(
    () => s2.family.execute("u1", circle2.id, { total_mb: 2048, idempotency_key: "fam-partial-01" }),
    (e: any) => e.code === "IDEMPOTENCY_CONFLICT",
  );
});

test("family quote bounds + malformed members are 400s", () => {
  const s = familyStack();
  const circle = s.family.createCircle("u1", { members });
  for (const bad of [
    { total_mb: 102_401 }, { total_mb: 1.5 }, { total_mb: Number.NaN },
    { budget_kobo: 10_000_001 }, { budget_kobo: 1.5 }, { budget_kobo: -5 },
    { total_mb: 1024, budget_kobo: 1000 }, {},
  ]) {
    assert.throws(() => s.family.quote(circle, bad as any), (e: any) => e.status === 400);
  }
  assert.ok(s.family.quote(circle, { total_mb: 102_400 }));
  assert.ok(s.family.quote(circle, { budget_kobo: 10_000_000 }));
  for (const badMembers of ["nope", [null], [{ phone: 123, percent: 100 }],
    [{ phone: "08031234567", percent: "100" }], [{ phone: "08031234567", percent: 100, network: 5 }]]) {
    assert.throws(
      () => s.family.createCircle("u1", { members: badMembers as any }),
      (e: any) => e.status === 400,
    );
  }
});

test("auth: concurrent duplicate signup, lockout burst, OTP cooldown, caps, admin bootstrap", async () => {
  const delivered: string[] = [];
  const auth = new AuthService(
    loadConfig({ NODE_ENV: "test", ADMIN_EMAILS: "boss@example.com" }),
    new AuditLog(), (_u, otp) => delivered.push(otp),
  );
  const signups = await Promise.allSettled([
    auth.signup({ name: "First User", phone: "08031234567", password: "password123" }),
    auth.signup({ name: "Second User", phone: "+2348031234567", password: "password123" }),
  ]);
  assert.equal(signups.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(auth.users.size, 1);

  await Promise.allSettled(Array.from({ length: 6 }, () =>
    auth.login({ identifier: "08031234567", password: "wrong-password" })));
  await assert.rejects(
    () => auth.login({ identifier: "08031234567", password: "password123" }),
    (e: any) => e.code === "ACCOUNT_LOCKED",
  );

  const boss = await auth.signup({ name: "Boss User", email: "boss@example.com", password: "password123" });
  assert.equal((boss.user as any).role, "admin");
  await assert.rejects(() => auth.signup({ name: "x".repeat(81), email: "a@b.co", password: "password123" }),
    (e: any) => e.code === "NAME_TOO_LONG");
  await assert.rejects(() => auth.signup({ name: "Long Pass", email: "a@b.co", password: "x".repeat(129) }),
    (e: any) => e.code === "PASSWORD_TOO_LONG");

  auth.requestPasswordRecovery("boss@example.com");
  auth.requestPasswordRecovery("boss@example.com"); // cooldown: no second send
  assert.equal(delivered.length, 1);
  await auth.resetPassword({ identifier: "boss@example.com", otp: delivered[0], new_password: "newpassword123" });
});

test("checkout: provider buy/status throws become sweepable ambiguous, sweep continues", async () => {
  const s = buildStack();
  await topUpWallet(s, "u1", 5000_00);
  const realBuy = s.provider.buy.bind(s.provider);
  s.provider.buy = async () => { throw new Error("provider down"); };
  const { order } = await s.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "qa-buy-throw-1",
  });
  assert.equal(order.status, "processing");
  assert.ok(order.ambiguous_since);
  s.provider.buy = realBuy;
  s.advanceMinutes(16);
  const sweep = await s.checkout.sweep();
  assert.equal(sweep.refunded, 1);
  assert.equal(order.status, "refunded");

  // Status throws for one order only: other ambiguous order still refunds.
  const s2 = buildStack();
  await topUpWallet(s2, "u1", 9000_00);
  s2.provider.queueScenarios("timeout_ambiguous", "timeout_ambiguous");
  const a = (await s2.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "qa-ambig-a01",
  })).order;
  const b = (await s2.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08061234567",
    payment_method: "wallet", idempotency_key: "qa-ambig-b01",
  })).order;
  const realStatus = s2.provider.status.bind(s2.provider);
  s2.provider.status = async (ref: string) => {
    if (ref.startsWith(a.id)) throw new Error("status down");
    return realStatus(ref);
  };
  s2.advanceMinutes(16);
  a.ambiguous_since = s2.now().toISOString(); // a not yet past refund window
  const sweep2 = await s2.checkout.sweep();
  assert.equal(sweep2.refunded, 1);
  assert.equal(b.status, "refunded");
  assert.ok(a.ambiguous_since); // still sweepable next round
});

test("checkout: effects_applied only after fulfilment; retry completes cashback", async () => {
  const s = buildStack();
  const { order, payment } = await s.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "transfer", idempotency_key: "qa-effects-01",
  });
  assert.ok(payment);
  s.payments.mockGatewayPay(payment!.reference);
  const realCashback = s.wallet.creditCashback.bind(s.wallet);
  let failOnce = true;
  s.wallet.creditCashback = async (o: any) => {
    if (failOnce) { failOnce = false; throw new Error("cashback boom"); }
    return realCashback(o);
  };
  const { rawBody, signature } = s.payments.mockWebhook(payment!.reference);
  await assert.rejects(() => s.checkout.handleWebhook(rawBody, signature));
  assert.equal(payment!.effects_applied, false);
  const retry = await s.checkout.pollPayment(payment!.reference);
  assert.equal(retry.payment.effects_applied, true);
  assert.equal(order.status, "delivered");
  assert.ok(s.wallet.balanceKobo("u1") > 0); // cashback landed on retry, once
});

test("fraud: chargeback hold kind separation, dedupe, user/order validation", async () => {
  const s = buildStack();
  await topUpWallet(s, "u1", 5000_00);
  const { order } = await s.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "qa-cb-order-1",
  });
  const manual = s.fraud.placeHold({ user_id: "u1", kind: "manual", reason: "check" });
  const cb = s.fraud.recordChargeback({
    user_id: "u1", order_id: order.id, amount_kobo: 415_00, reason: "dispute",
  });
  assert.notEqual(cb.hold_id, manual.id);
  const dupe = s.fraud.recordChargeback({
    user_id: "u1", order_id: order.id, amount_kobo: 415_00, reason: "dispute again",
  });
  assert.equal(dupe.id, cb.id);
  assert.equal(s.fraud.chargebacks.length, 1);
  s.fraud.releaseHold(manual.id, "admin-1", "manual cleared");
  assert.equal(s.fraud.isFrozen("u1"), true); // chargeback hold remains
  assert.equal(cb.status, "open");
  s.fraud.releaseHold(cb.hold_id, "admin-1", "won");
  assert.equal(s.fraud.isFrozen("u1"), false);
  assert.equal(cb.status, "resolved");
  assert.throws(() => s.fraud.recordChargeback({ user_id: "u1", order_id: "missing", amount_kobo: 100 }),
    (e: any) => e.code === "ORDER_NOT_FOUND");
  assert.throws(() => s.fraud.recordChargeback({ user_id: "other", order_id: order.id, amount_kobo: 100 }),
    (e: any) => e.code === "ORDER_USER_MISMATCH");
});

test("customer views strip internal fields; settings subset only", async () => {
  const s = buildStack();
  const quote = s.catalogue.publicQuote({
    plan_id: "mtn-1gb-30d", recipient_phone: "08031234567", payment_method: "card",
  }) as any;
  for (const k of ["provider_cost_kobo", "gateway_fee_kobo", "net_kobo"]) assert.equal(k in quote, false, k);
  assert.ok(quote.price_kobo > 0);
  const plans = s.catalogue.listPlans("MTN") as any[];
  assert.equal("provider_product_code" in plans[0], false);
  const { order, payment } = await s.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "card", idempotency_key: "qa-strip-0001", device_id: "dev-1",
  });
  const po = publicOrder(order) as any;
  for (const k of ["provider_cost_kobo", "gateway_fee_kobo", "device_id", "idempotency_key"]) {
    assert.equal(k in po, false, k);
  }
  const pp = publicPayment(payment!) as any;
  for (const k of ["gateway_fee_kobo", "idempotency_key", "effects_applied"]) assert.equal(k in pp, false, k);
});

test("support/beneficiary/notifications validation + per-user dedupe", () => {
  const outbox = new NotificationOutbox();
  const a = outbox.enqueue({ user_id: "u1", kind: "generic", message_key: "x", dedupe_key: "same" });
  const b = outbox.enqueue({ user_id: "u2", kind: "generic", message_key: "x", dedupe_key: "same" });
  assert.equal(a.deduplicated, false);
  assert.equal(b.deduplicated, false);
  assert.notEqual(a.notification.id, b.notification.id);
  assert.equal(outbox.enqueue({ user_id: "u1", kind: "generic", message_key: "x", dedupe_key: "same" }).deduplicated, true);

  const support = new SupportService(() => new Date(), outbox,
    (orderId, userId) => orderId === "o1" && userId === "u1");
  assert.throws(() => support.create("u1", { subject: "s", body: "b", category: "bogus" }),
    (e: any) => e.code === "CATEGORY_INVALID");
  assert.throws(() => support.create("u1", { subject: "s", body: "b", order_id: "someone-elses" }),
    (e: any) => e.code === "ORDER_INVALID");
  assert.ok(support.create("u1", { subject: "s", body: "b", order_id: "o1", category: "order" }));
  assert.throws(() => support.listAll("bogus"), (e: any) => e.code === "STATUS_INVALID");

  const s = buildStack();
  const ben = new BeneficiaryService(s.orders, s.now);
  assert.deepEqual(ben.recent("u1", Number.NaN), []); // NaN limit does not break
});

test("rate limiter: retry_after + eviction; config CORS/scheduler/admin parsing", () => {
  let now = new Date("2026-12-17T12:00:00Z");
  const limiter = new RateLimiter({ windowMs: 60_000, maxPerWindow: 1, authMaxPerWindow: 1 }, () => now);
  limiter.check("1.2.3.4", false);
  assert.throws(() => limiter.check("1.2.3.4", false),
    (e: any) => e.status === 429 && e.retry_after_seconds >= 1);
  for (let i = 0; i < 1100; i++) limiter.check(`10.0.${Math.floor(i / 250)}.${i % 250}`, false);
  now = new Date(now.getTime() + 61_000);
  limiter.check("9.9.9.9", false); // triggers eviction of expired buckets
  assert.ok(limiter.bucketCount < 1100);

  const prod = loadConfig({
    NODE_ENV: "production", AUTH_TOKEN_SECRET: "x".repeat(20),
    PAYMENT_WEBHOOK_SECRET_TEST: "y".repeat(10), DISABLE_SCHEDULER: "1",
    ADMIN_PHONES: "08031234567", ADMIN_EMAILS: "Boss@Example.com",
  });
  assert.equal(prod.corsOrigin, null); // same-origin in production
  assert.equal(prod.schedulerEnabled, false);
  assert.deepEqual(prod.adminPhones, ["+2348031234567"]);
  assert.deepEqual(prod.adminEmails, ["boss@example.com"]);
  assert.equal(loadConfig({ NODE_ENV: "test" }).corsOrigin, "*");
});

async function withApp(config: ReturnType<typeof loadConfig>, fn: (base: string, app: any) => Promise<void>) {
  const app = createApp(config);
  await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(app.server.address() as any).port}`;
  try { await fn(base, app); } finally { app.server.close(); }
}
const postJson = (base: string, path: string, body: unknown, token?: string, headers: any = {}) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("http: malformed path/body 400, settings subset, staff refund any, customer needs_review gate, XFF rate limit", async () => {
  await withApp(loadConfig({ NODE_ENV: "test", ADMIN_EMAILS: "boss@example.com" }), async (base, app) => {
    const cust = await (await postJson(base, "/v1/auth/signup",
      { name: "Cust User", phone: "08031234567", password: "password123" })).json() as any;
    const boss = await (await postJson(base, "/v1/auth/signup",
      { name: "Boss User", email: "boss@example.com", password: "password123" })).json() as any;
    assert.equal(boss.user.role, "admin"); // bootstrap via env
    const ct = cust.tokens.access_token, bt = boss.tokens.access_token;

    assert.equal((await fetch(`${base}/v1/orders/%E0%A4%A`, { headers: { authorization: `Bearer ${ct}` } })).status, 400);
    assert.equal((await postJson(base, "/v1/family/circles", { members: "nope" }, ct)).status, 400);
    assert.equal((await postJson(base, "/v1/orders", "[1,2]", ct)).status, 400);

    const settings = ((await (await fetch(`${base}/v1/settings`, {
      headers: { authorization: `Bearer ${ct}` },
    })).json()) as any).settings;
    assert.ok("support.hours_wat" in settings);
    for (const k of Object.keys(settings)) {
      assert.ok(!k.startsWith("fraud.") && !k.startsWith("margin.") && !k.startsWith("admin."), k);
    }

    // Delivered customer order: customer refund 403, staff refund any order 200.
    const topup = await (await postJson(base, "/v1/wallet/topup",
      { amount_kobo: 5000_00, payment_method: "transfer", idempotency_key: "qa-http-topup" }, ct)).json() as any;
    await postJson(base, `/v1/payments/${topup.payment.reference}/mock/simulate-success`, {}, ct);
    const orderBody = await (await postJson(base, "/v1/orders", {
      plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
      payment_method: "wallet", idempotency_key: "qa-http-order1",
    }, ct)).json() as any;
    assert.equal("provider_cost_kobo" in orderBody.order, false);
    const oid = orderBody.order.id;
    assert.equal((await postJson(base, `/v1/orders/${oid}/refund`, {}, ct)).status, 403);
    // Fresh needs_review (not stuck) is also gated for the customer.
    const order = app.orders.get(oid);
    order.status = "needs_review"; order.ambiguous_since = new Date().toISOString();
    assert.equal((await postJson(base, `/v1/orders/${oid}/refund`, {}, ct)).status, 403);
    order.status = "delivered"; order.ambiguous_since = null;
    // Chargeback validation + support ownership/category + NaN limit via HTTP wiring.
    assert.equal((await postJson(base, "/v1/admin/fraud/chargebacks",
      { user_id: "no-such-user", amount_kobo: 100 }, bt)).status, 400);
    assert.equal((await postJson(base, "/v1/admin/fraud/chargebacks",
      { user_id: cust.user.id, order_id: "no-such-order", amount_kobo: 100 }, bt)).status, 400);
    assert.equal((await postJson(base, "/v1/support/tickets",
      { subject: "s", body: "b", order_id: "not-mine" }, ct)).status, 400);
    assert.equal((await postJson(base, "/v1/support/tickets",
      { subject: "s", body: "b", category: "bogus" }, ct)).status, 400);
    assert.equal((await fetch(`${base}/v1/beneficiaries/recent?limit=abc`,
      { headers: { authorization: `Bearer ${ct}` } })).status, 200);
    const staffRefund = await postJson(base, `/v1/orders/${oid}/refund`, { reason: "staff" }, bt);
    assert.equal(staffRefund.status, 200);
    assert.equal(((await staffRefund.json()) as any).refund.status, "completed");
  });

  // X-Forwarded-For first IP is the limiter key; retry_after in body+header.
  await withApp(loadConfig({ NODE_ENV: "test" }), async (base) => {
    let last: Response | null = null;
    for (let i = 0; i < 35; i++) {
      last = await postJson(base, "/v1/auth/login",
        { identifier: "nobody@example.com", password: "wrong-password" }, undefined,
        { "x-forwarded-for": "203.0.113.9, 10.0.0.1" });
      if (last.status === 429) break;
    }
    assert.equal(last!.status, 429);
    assert.ok(Number(last!.headers.get("retry-after")) >= 1);
    assert.ok(((await last!.json()) as any).error.retry_after_seconds >= 1);
    // A different forwarded IP is a different bucket.
    const other = await postJson(base, "/v1/auth/login",
      { identifier: "nobody@example.com", password: "wrong-password" }, undefined,
      { "x-forwarded-for": "203.0.113.10" });
    assert.equal(other.status, 401);
  });
});

test("http: OTP webhook delivery + production CORS same-origin", async () => {
  const received: any[] = [];
  const hook = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => { received.push(JSON.parse(raw)); res.writeHead(200); res.end("{}"); });
  });
  await new Promise<void>((r) => hook.listen(0, "127.0.0.1", r));
  const hookUrl = `http://127.0.0.1:${(hook.address() as any).port}/otp`;
  try {
    await withApp(loadConfig({
      NODE_ENV: "production", AUTH_TOKEN_SECRET: "x".repeat(20),
      PAYMENT_WEBHOOK_SECRET_TEST: "y".repeat(10), OTP_WEBHOOK_URL: hookUrl,
    }), async (base) => {
      const signup = await postJson(base, "/v1/auth/signup",
        { name: "Hook User", email: "hook@example.com", password: "password123" });
      assert.equal(signup.status, 201);
      assert.equal(signup.headers.get("access-control-allow-origin"), null);
      await postJson(base, "/v1/auth/password-recovery/request", { identifier: "hook@example.com" });
      for (let i = 0; i < 50 && received.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(received.length, 1);
      assert.match(received[0].otp, /^\d{6}$/);
      assert.equal(received[0].email, "hook@example.com");
    });
  } finally {
    hook.close();
  }
});

test("refunds resumePending continues past a bad refund; scheduler wiring present", async () => {
  const s = buildStack();
  await topUpWallet(s, "u1", 5000_00);
  const { order } = await s.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "qa-resume-001",
  });
  const at = s.now().toISOString();
  const mk = (orderId: string) => ({
    id: crypto.randomUUID(), order_id: orderId, user_id: "u1",
    amount_kobo: order.price_kobo, destination: "wallet" as const,
    status: "intent" as const, reason: "test", gateway_refund_reference: null,
    cashback_reversed_kobo: 0, attempts: 0, created_at: at, updated_at: at,
    completed_at: null,
  });
  s.refunds.refunds.set("missing-order", mk("missing-order") as any);
  s.refunds.refunds.set(order.id, mk(order.id) as any);
  const done = await s.refunds.resumePending();
  assert.equal(done.length, 1);
  assert.equal(order.status, "refunded");
  assert.equal(s.refunds.forOrder("missing-order")?.status, "needs_review");

  const { readFileSync } = await import("node:fs");
  const server = readFileSync(new URL("../src/server.ts", import.meta.url), "utf8");
  assert.match(server, /checkout\.sweep\(\)/);
  assert.match(server, /family\.runDueSchedules\(\)/);
  assert.match(server, /rewards\.expireLots\(\)/);
  assert.match(server, /admin\.evaluateAlerts\(\)/);
  assert.match(server, /\.unref\(\)/);
  assert.match(server, /schedulerEnabled/);
});
