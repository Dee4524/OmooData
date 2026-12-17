import test from "node:test";
import assert from "node:assert/strict";
import { buildStack, topUpWallet } from "./helpers.ts";

test("fraud: account velocity queues review; approve grants one-time bypass", async () => {
  const stack = buildStack({ fraudConfig: { accountOrdersPerHour: 2 } });
  await topUpWallet(stack, "u1", 5000_00);
  const buy = (n: number, recipient: string) => stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: recipient,
    payment_method: "wallet", idempotency_key: `fraud-vel-000${n}`,
  });
  await buy(1, "08031234567");
  await buy(2, "08051234567");
  // Third order within the hour: no order created, no money moved.
  const walletBefore = stack.wallet.balanceKobo("u1");
  await assert.rejects(buy(3, "08021234567"), (e: any) => e.code === "FRAUD_REVIEW_REQUIRED" && e.status === 429);
  assert.equal(stack.orders.listForUser("u1").length, 2);
  assert.equal(stack.wallet.balanceKobo("u1"), walletBefore);
  const pending = stack.fraud.listCases("pending");
  assert.equal(pending.length, 1);
  assert.equal(pending[0].reasons[0].code, "ACCOUNT_ORDERS_PER_HOUR");
  // Retry while pending: same case, not a duplicate.
  await assert.rejects(buy(3, "08021234567"), (e: any) => e.code === "FRAUD_REVIEW_REQUIRED");
  assert.equal(stack.fraud.listCases("pending").length, 1);
  // Approve -> retry with the SAME idempotency key goes through once.
  stack.fraud.decideCase(pending[0].id, "approve", "admin-1", "known customer");
  const { order } = await buy(3, "08021234567");
  assert.equal(order.status, "delivered");
  // Bypass consumed: the next order is velocity-checked again (now a
  // hard breach: 4th order in the hour against a limit of 2).
  await assert.rejects(buy(4, "08061234567"), (e: any) => e.code === "FRAUD_BLOCKED");
  assert.ok(stack.audit.entries.some((e) => e.action === "fraud.case_approve"));
});

test("fraud: hard velocity breach blocks (403), not just review", async () => {
  const stack = buildStack({ fraudConfig: { accountOrdersPerHour: 2, hardMultiplier: 2 } });
  await topUpWallet(stack, "u1", 5000_00);
  // Inflate order count directly (as if from another channel).
  for (let i = 1; i <= 4; i += 1) {
    stack.orders.create({
      user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: `0803123456${i}`,
      payment_method: "card", idempotency_key: `fraud-hard-000${i}`,
    });
  }
  await assert.rejects(
    stack.checkout.createOrder({
      user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08051234567",
      payment_method: "wallet", idempotency_key: "fraud-hard-0009",
    }),
    (e: any) => e.code === "FRAUD_BLOCKED" && e.status === 403,
  );
  assert.equal(stack.fraud.listCases("pending")[0].decision, "block");
});

test("fraud: new accounts get lower limits than established accounts", async () => {
  const start = new Date("2026-12-17T12:00:00.000Z");
  const stack = buildStack({
    startAt: start,
    accountCreatedAt: { newbie: start.toISOString(), oldie: "2026-01-01T00:00:00.000Z" },
    fraudConfig: { newAccountOrdersPerHour: 2, accountOrdersPerHour: 20 },
  });
  await topUpWallet(stack, "newbie", 5000_00, "fraud-new-topup");
  await topUpWallet(stack, "oldie", 5000_00, "fraud-old-topup");
  const buy = (user: string, n: number) => stack.checkout.createOrder({
    user_id: user, plan_id: "mtn-1gb-30d", recipient_phone: `0803123456${n}`,
    payment_method: "wallet", idempotency_key: `fraud-${user}-000${n}`,
  });
  await buy("newbie", 1);
  await buy("newbie", 2);
  await assert.rejects(buy("newbie", 3), (e: any) => e.code === "FRAUD_REVIEW_REQUIRED");
  await buy("oldie", 1);
  await buy("oldie", 2);
  await buy("oldie", 3); // established limit is far higher
  const check = stack.fraud.check(
    { user_id: "newbie", recipient_phone: "08031234567", amount_kobo: 415_00 },
    { dryRun: true },
  );
  assert.equal(check.new_account, true);
  assert.equal(stack.fraud.listCases("pending").length, 1); // dry run queued nothing
});

test("fraud: recipient and device velocity scopes", async () => {
  const stack = buildStack({
    fraudConfig: { recipientOrdersPerDayPerAccount: 2, deviceOrdersPerDay: 2 },
  });
  await topUpWallet(stack, "u1", 5000_00);
  const buy = (n: number, recipient: string, device?: string, user = "u1") =>
    stack.checkout.createOrder({
      user_id: user, plan_id: "mtn-1gb-30d", recipient_phone: recipient,
      payment_method: "wallet", idempotency_key: `fraud-scope-00${n}`, device_id: device ?? null,
    });
  await buy(1, "08031234567");
  await buy(2, "08031234567");
  await assert.rejects(buy(3, "08031234567"), (e: any) => e.code === "FRAUD_REVIEW_REQUIRED");
  assert.equal(
    stack.fraud.listCases("pending")[0].reasons[0].code,
    "RECIPIENT_ORDERS_PER_DAY_ACCOUNT",
  );
  await buy(4, "08051234567"); // different recipient is fine

  // Device scope across accounts (card orders: no wallet needed).
  const card = (user: string, n: number) => stack.checkout.createOrder({
    user_id: user, plan_id: "mtn-1gb-30d", recipient_phone: `0806123456${n}`,
    payment_method: "card", idempotency_key: `fraud-device-0${n}`, device_id: "device-xyz",
  });
  await card("u2", 1);
  await card("u3", 2);
  await assert.rejects(card("u4", 3), (e: any) => e.code === "FRAUD_REVIEW_REQUIRED");
  const deviceCase = stack.fraud.listCases("pending")
    .find((c) => c.user_id === "u4");
  assert.equal(deviceCase?.reasons[0].code, "DEVICE_ORDERS_PER_DAY");
});

test("fraud: reject puts user+recipient on cooldown; hold action freezes account", async () => {
  const stack = buildStack({ fraudConfig: { accountOrdersPerHour: 1, hardMultiplier: 10 } });
  await topUpWallet(stack, "u1", 5000_00);
  const buy = (n: number, recipient: string) => stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: recipient,
    payment_method: "wallet", idempotency_key: `fraud-reject-0${n}`,
  });
  await buy(1, "08031234567");
  await assert.rejects(buy(2, "08051234567"), (e: any) => e.code === "FRAUD_REVIEW_REQUIRED");
  const reviewCase = stack.fraud.listCases("pending")[0];
  stack.fraud.decideCase(reviewCase.id, "reject", "admin-1", "looks like reselling");
  stack.advanceMinutes(61); // hourly velocity window passes...
  await assert.rejects(buy(3, "08051234567"), (e: any) => e.code === "FRAUD_BLOCKED"); // cooldown
  await buy(4, "08021234567"); // ...but a different recipient is allowed

  const stack2 = buildStack({ fraudConfig: { accountOrdersPerHour: 1, hardMultiplier: 10 } });
  await topUpWallet(stack2, "u1", 5000_00);
  await stack2.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "fraud-hold-0001",
  });
  await assert.rejects(
    stack2.checkout.createOrder({
      user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08051234567",
      payment_method: "wallet", idempotency_key: "fraud-hold-0002",
    }),
    (e: any) => e.code === "FRAUD_REVIEW_REQUIRED",
  );
  stack2.fraud.decideCase(stack2.fraud.listCases("pending")[0].id, "hold", "admin-1", "freeze it");
  assert.equal(stack2.fraud.isFrozen("u1"), true);
  await assert.rejects(
    stack2.checkout.createOrder({
      user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08021234567",
      payment_method: "card", idempotency_key: "fraud-hold-0003",
    }),
    (e: any) => e.code === "ACCOUNT_ON_HOLD",
  );
});

test("fraud: chargeback freezes wallet/rewards/orders; refund still lands; release unfreezes", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  const { order } = await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "fraud-cb-order-1",
  });
  assert.equal(order.status, "delivered");
  await stack.rewards.grantCoins("u1", 1000, "test grant");
  const chargeback = stack.fraud.recordChargeback({
    user_id: "u1", order_id: order.id, amount_kobo: 415_00,
    reason: "cardholder dispute", actor_user_id: "admin-1",
  });
  assert.equal(stack.fraud.isFrozen("u1"), true);
  await assert.rejects(
    stack.checkout.createOrder({
      user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
      payment_method: "wallet", idempotency_key: "fraud-cb-order-2",
    }),
    (e: any) => e.code === "ACCOUNT_ON_HOLD" && e.status === 403,
  );
  await assert.rejects(
    stack.checkout.initialiseWalletTopup({
      user_id: "u1", amount_kobo: 1000_00, payment_method: "transfer",
      idempotency_key: "fraud-cb-topup-1",
    }),
    (e: any) => e.code === "ACCOUNT_ON_HOLD",
  );
  await assert.rejects(
    stack.rewards.redeem("u1", { coins: 1000, idempotency_key: "fraud-cb-redeem" }),
    (e: any) => e.code === "ACCOUNT_ON_HOLD",
  );
  await assert.rejects(stack.rewards.checkIn("u1"), (e: any) => e.code === "ACCOUNT_ON_HOLD");
  // Coins are frozen, not confiscated.
  assert.equal(stack.rewards.coinsBalance("u1"), 1000);
  // Refund to source still lands in the (frozen) wallet.
  const walletBefore = stack.wallet.balanceKobo("u1");
  const refund = await stack.checkout.refund(order, "staff_refund_during_hold");
  assert.equal(refund.status, "completed");
  assert.ok(stack.wallet.balanceKobo("u1") > walletBefore);
  // Release: everything works again, chargeback resolves.
  stack.fraud.releaseHold(chargeback.hold_id, "admin-1", "dispute won");
  assert.equal(stack.fraud.isFrozen("u1"), false);
  assert.equal(stack.fraud.chargebacks[0].status, "resolved");
  const { redemption } = await stack.rewards.redeem("u1", {
    coins: 1000, idempotency_key: "fraud-cb-redeem2",
  });
  assert.equal(redemption.amount_kobo, 50_00);
  assert.ok(stack.audit.entries.some((e) => e.action === "fraud.chargeback_recorded"));
  assert.ok(stack.audit.entries.some((e) => e.action === "fraud.hold_released"));
});
