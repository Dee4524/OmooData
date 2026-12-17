import test from "node:test";
import assert from "node:assert/strict";
import { buildStack, topUpWallet } from "./helpers.ts";

test("wallet: top-up credits once (duplicate webhook), spend + insufficient funds", async () => {
  const stack = buildStack();
  const payment = await topUpWallet(stack, "u1", 1000_00);
  assert.equal(stack.wallet.balanceKobo("u1"), 1000_00);
  const { rawBody, signature } = stack.payments.mockWebhook(payment.reference);
  const dup = await stack.checkout.handleWebhook(rawBody, signature);
  assert.equal(dup.duplicate, true);
  assert.equal(stack.wallet.balanceKobo("u1"), 1000_00);
  // Spend more than balance: rejected, order closed as failed, no debit.
  await assert.rejects(
    stack.checkout.createOrder({
      user_id: "u1", plan_id: "mtn-5gb-30d", recipient_phone: "08031234567",
      payment_method: "wallet", idempotency_key: "wallet-big-001",
    }),
    (e: any) => e.code === "INSUFFICIENT_FUNDS",
  );
  assert.equal(stack.wallet.balanceKobo("u1"), 1000_00);
  const failed = stack.orders.listForUser("u1")[0];
  assert.equal(failed.status, "failed");
  assert.equal(failed.failure_reason, "wallet_insufficient_funds");
});

test("wallet: concurrent wallet orders cannot overspend", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 1000_00);
  // Two ₦415 orders fit in ₦1,000 (plus cashback); a third must not overspend.
  const results = await Promise.allSettled([1, 2, 3, 4].map((i) =>
    stack.checkout.createOrder({
      user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
      payment_method: "wallet", idempotency_key: `conc-order-000${i}`,
    })));
  const delivered = stack.orders.listForUser("u1").filter((o) => o.status === "delivered");
  assert.ok(delivered.length >= 2 && delivered.length <= 3);
  assert.ok(stack.wallet.balanceKobo("u1") >= 0);
  assert.equal(stack.ledger.trialBalance().NGN.balanced, true);
  assert.ok(results.some((r) => r.status === "rejected"));
});

test("refund: exactly one per order, destination source (card/transfer)", async () => {
  const stack = buildStack();
  const { order, payment } = await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "card", idempotency_key: "refund-card-01",
  });
  stack.payments.mockGatewayPay(payment!.reference);
  const { rawBody, signature } = stack.payments.mockWebhook(payment!.reference);
  await stack.checkout.handleWebhook(rawBody, signature);
  assert.equal(order.status, "delivered");
  assert.equal(stack.wallet.balanceKobo("u1"), 207); // 0.5% cashback
  const first = await stack.checkout.refund(order, "manual_staff_refund");
  const second = await stack.checkout.refund(order, "manual_staff_refund");
  assert.equal(first.id, second.id);
  assert.equal(stack.refunds.refunds.size, 1);
  assert.equal(first.destination, "source_card");
  assert.equal(first.amount_kobo, 415_00);
  assert.equal(order.status, "refunded");
  assert.equal(stack.payments.gatewayRefundCount(), 1);
  // Cashback reversed: wallet back to 0.
  assert.equal(first.cashback_reversed_kobo, 207);
  assert.equal(stack.wallet.balanceKobo("u1"), 0);
  assert.equal(stack.ledger.balance(stack.ledger.system("refunds_payable").id), 0);
  assert.equal(stack.ledger.trialBalance().NGN.balanced, true);
});

test("refund: cashback already spent -> receivable, refund still completes", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 415_00, "topup-exact-01");
  const { order } = await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "refund-spent-1",
  });
  assert.equal(order.status, "delivered");
  assert.equal(stack.wallet.balanceKobo("u1"), 415); // only cashback left
  // Drain the cashback with a ledger spend to revenue (simulating use).
  await stack.ledger.post({
    idempotency_key: "drain-cashback", reference_type: "test", reference_id: "u1",
    lines: [
      { account_id: stack.ledger.userWallet("u1").id, direction: "debit", amount_minor: 415 },
      { account_id: stack.ledger.system("platform_revenue").id, direction: "credit", amount_minor: 415 },
    ],
  });
  const refund = await stack.checkout.refund(order, "manual_staff_refund");
  assert.equal(refund.status, "completed");
  assert.equal(order.status, "refunded");
  // Full price back to wallet; spent cashback recorded as receivable.
  assert.equal(stack.wallet.balanceKobo("u1"), 415_00);
  assert.equal(stack.ledger.balance(stack.ledger.userReceivable("u1").id), 415);
});

for (const step of ["after_intent", "after_liability", "after_gateway_refund", "after_payout"]) {
  test(`refund: crash-resume after ${step} converges to one refund`, async () => {
    let crashed = false;
    const stack = buildStack({
      refundFailpoint: (s) => {
        if (s === step && !crashed) {
          crashed = true;
          throw new Error(`SIMULATED_CRASH at ${s}`);
        }
      },
    });
    const { order, payment } = await stack.checkout.createOrder({
      user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
      payment_method: "transfer", idempotency_key: `crash-${step}-01`,
    });
    stack.payments.mockGatewayPay(payment!.reference);
    const { rawBody, signature } = stack.payments.mockWebhook(payment!.reference);
    await stack.checkout.handleWebhook(rawBody, signature);
    assert.equal(order.status, "delivered");

    await assert.rejects(stack.checkout.refund(order, "crash_test"), /SIMULATED_CRASH/);
    // Intent exists even though execution crashed (intent-first).
    assert.equal(stack.refunds.refunds.size, 1);
    const resumed = await stack.refunds.resumePending();
    assert.equal(resumed.length, 1);
    assert.equal(resumed[0].status, "completed");
    assert.equal(order.status, "refunded");
    assert.equal(stack.payments.gatewayRefundCount(), 1); // never paid twice
    assert.equal(stack.ledger.balance(stack.ledger.system("refunds_payable").id), 0);
    assert.equal(stack.ledger.trialBalance().NGN.balanced, true);
    // Resuming again is a no-op.
    assert.equal((await stack.refunds.resumePending()).length, 0);
  });
}

test("refund: gateway refund failure -> needs_review, resume completes", async () => {
  const stack = buildStack();
  const { order, payment } = await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "transfer", idempotency_key: "refund-gwfail1",
  });
  stack.payments.mockGatewayPay(payment!.reference);
  const { rawBody, signature } = stack.payments.mockWebhook(payment!.reference);
  await stack.checkout.handleWebhook(rawBody, signature);
  stack.payments.mockRefundShouldFail = true;
  const refund = await stack.checkout.refund(order, "manual_staff_refund");
  assert.equal(refund.status, "needs_review");
  assert.equal(order.status, "needs_review");
  stack.payments.mockRefundShouldFail = false;
  const resumed = await stack.refunds.resumePending();
  assert.equal(resumed[0].status, "completed");
  assert.equal(order.status, "refunded");
  assert.equal(stack.payments.gatewayRefundCount(), 1);
});

test("refund: unpaid order cannot be refunded", async () => {
  const stack = buildStack();
  const { order } = await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "transfer", idempotency_key: "refund-unpaid1",
  });
  await assert.rejects(stack.checkout.refund(order, "x"), (e: any) => e.code === "ORDER_NOT_PAID");
});
