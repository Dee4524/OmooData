import test from "node:test";
import assert from "node:assert/strict";
import { buildStack, topUpWallet } from "./helpers.ts";

async function walletOrder(stack: ReturnType<typeof buildStack>, key: string, plan = "mtn-1gb-30d", phone = "08031234567") {
  return stack.checkout.createOrder({
    user_id: "u1", plan_id: plan, recipient_phone: phone,
    payment_method: "wallet", idempotency_key: key,
  });
}

test("provider: success delivers, cashback only after delivery, cost posted", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  const { order } = await walletOrder(stack, "prov-ok-000001");
  assert.equal(order.status, "delivered");
  // 5000 - 415 + 4.15 cashback (1% wallet) = 4589.15
  assert.equal(stack.wallet.balanceKobo("u1"), 4589_15);
  assert.equal(stack.ledger.balance(stack.ledger.system("provider_cost").id), 380_00);
  assert.equal((await stack.provider.balance()).balance_kobo, 1_000_000_00 - 380_00);
});

test("provider: clear failure retries only after status check, then succeeds", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  stack.provider.queueScenarios("clear_failure", "success");
  const { order } = await walletOrder(stack, "prov-retry-001");
  assert.equal(order.status, "delivered");
  assert.equal(order.provider_attempts, 2);
  assert.equal(stack.provider.buyCalls, 2);
  assert.ok(stack.provider.statusCalls >= 1); // status checked before retry
});

test("provider: clear failure exhausted -> failed -> auto refund to wallet", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  stack.provider.queueScenarios("clear_failure", "clear_failure", "clear_failure");
  const { order } = await walletOrder(stack, "prov-fail-0001");
  assert.equal(order.status, "refunded");
  assert.equal(order.provider_attempts, 3);
  assert.equal(stack.wallet.balanceKobo("u1"), 5000_00); // fully restored, no cashback
  const refund = stack.refunds.forOrder(order.id);
  assert.equal(refund?.status, "completed");
  assert.equal(refund?.destination, "wallet");
  const events = stack.orders.eventsFor(order.id).map((e) => e.to_status);
  assert.ok(events.includes("failed") && events.includes("refund_initiated"));
});

test("provider: ambiguous timeout is NEVER retried; late success delivers once", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  stack.provider.queueScenarios("late_success");
  const { order } = await walletOrder(stack, "prov-late-0001");
  // Buy timed out, immediate status check confirmed delivery.
  assert.equal(order.status, "delivered");
  assert.equal(stack.provider.buyCalls, 1);
  assert.equal(stack.wallet.balanceKobo("u1"), 4589_15);
});

test("provider: unconfirmable -> needs_review + auto-refund after 15 min (injected clock)", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  stack.provider.queueScenarios("timeout_ambiguous");
  const { order } = await walletOrder(stack, "prov-amb-00001");
  assert.equal(order.status, "processing"); // unknown, not failed, not retried
  assert.ok(order.ambiguous_since);
  assert.equal(stack.provider.buyCalls, 1);
  assert.equal(stack.wallet.balanceKobo("u1"), 4585_00); // spent, no cashback yet

  stack.advanceMinutes(10);
  let sweep = await stack.checkout.sweep();
  assert.equal(sweep.refunded, 0);
  assert.equal(order.status, "processing");

  stack.advanceMinutes(6); // 16 min total > 15 min window
  sweep = await stack.checkout.sweep();
  assert.equal(sweep.refunded, 1);
  assert.equal(order.auto_refund_flag, true);
  assert.equal(order.status, "refunded");
  assert.equal(stack.wallet.balanceKobo("u1"), 5000_00);
  assert.equal(stack.provider.buyCalls, 1); // still never retried
  const reasons = stack.orders.eventsFor(order.id).map((e) => e.reason);
  assert.ok(reasons.includes("provider_unconfirmable_timeout"));
});

test("provider: ambiguous then status failed -> refund, no retry buy", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  stack.provider.queueScenarios("timeout_then_failed");
  const { order } = await walletOrder(stack, "prov-tf-000001");
  assert.equal(order.status, "refunded");
  assert.equal(stack.provider.buyCalls, 1);
  assert.equal(stack.wallet.balanceKobo("u1"), 5000_00);
});

test("provider: insufficient provider float -> needs_review + refund, no retry", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  stack.provider.balanceKobo = 100_00; // float below plan cost
  const { order } = await walletOrder(stack, "prov-float-001");
  assert.equal(order.status, "refunded");
  assert.equal(order.auto_refund_flag, true);
  assert.equal(stack.wallet.balanceKobo("u1"), 5000_00);
  assert.equal(stack.provider.buyCalls, 1);
});

test("provider: Glo delivered gets zero cashback", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  const { order } = await walletOrder(stack, "prov-glo-00001", "glo-1gb-30d", "08051234567");
  assert.equal(order.status, "delivered");
  assert.equal(stack.wallet.balanceKobo("u1"), 5000_00 - 399_00);
  assert.equal(stack.ledger.findByIdempotencyKey(`cashback:${order.id}`), null);
});
