import test from "node:test";
import assert from "node:assert/strict";
import { buildStack, topUpWallet } from "./helpers.ts";

test("admin: order board counts by state and flags stuck >5min", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "admin-board-001",
  }); // delivered
  await stack.checkout.createOrder({
    user_id: "u1", plan_id: "glo-1gb-30d", recipient_phone: "08051234567",
    payment_method: "transfer", idempotency_key: "admin-board-002",
  }); // awaiting_payment
  stack.provider.queueScenarios("timeout_ambiguous");
  const { order: stuckOrder, payment } = await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08021234567",
    payment_method: "card", idempotency_key: "admin-board-003",
  });
  stack.payments.mockGatewayPay(payment!.reference);
  const hook = stack.payments.mockWebhook(payment!.reference);
  await stack.checkout.handleWebhook(hook.rawBody, hook.signature);
  assert.equal(stuckOrder.status, "processing"); // ambiguous, not stuck yet

  let board = stack.admin.orderBoard() as any;
  assert.equal(board.counts_by_status.delivered, 1);
  assert.equal(board.counts_by_status.awaiting_payment, 1);
  assert.equal(board.counts_by_status.processing, 1);
  assert.equal(board.counts_by_status.needs_review, 0);
  assert.equal(board.stuck.length, 0);
  assert.equal(board.today.delivered_gross_kobo, 415_00);

  stack.advanceMinutes(6);
  board = stack.admin.orderBoard() as any;
  assert.equal(board.stuck.length, 1);
  assert.equal(board.stuck[0].order_id, stuckOrder.id);
  assert.ok(board.stuck[0].stuck_for_minutes >= 5);
  assert.ok(board.stuck[0].ambiguous_since);
});

test("admin: float panel shows balance, today spend, hours-of-cover estimate", async () => {
  const stack = buildStack();
  const before = await stack.admin.floatPanel() as any;
  assert.equal(before.provider_balance_kobo, 1_000_000_00); // mock float
  assert.equal(before.today_provider_spend_kobo, 0);
  assert.equal(before.estimated_hours_cover, null); // no spend yet: unknown, not fake
  assert.equal(before.low_float, false);

  await topUpWallet(stack, "u1", 5000_00);
  await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "admin-float-001",
  });
  const panel = await stack.admin.floatPanel() as any;
  assert.equal(panel.today_provider_spend_kobo, 380_00); // provider cost
  assert.equal(panel.trailing_24h_provider_spend_kobo, 380_00);
  assert.equal(panel.provider_balance_kobo, 1_000_000_00 - 380_00);
  assert.ok(panel.estimated_hours_cover > 24);
  assert.equal(panel.low_float, false);
  assert.equal(panel.rewards_cap.cap_percent_revenue, 1);

  // Same spend with a huge low-float threshold -> flagged low.
  const strict = buildStack({ adminConfig: { floatLowHoursCover: 100_000 } });
  await topUpWallet(strict, "u1", 5000_00);
  await strict.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "admin-float-002",
  });
  assert.equal((await strict.admin.floatPanel() as any).low_float, true);
  const evaluated = await strict.admin.evaluateAlerts();
  assert.equal(evaluated.queued, 1);
  assert.equal(strict.alerts.alerts[0].kind, "low_float");
  assert.equal(strict.alerts.alerts[0].delivery, "stub_no_send");
  assert.equal(strict.alerts.alerts[0].sent_at, null);
});

test("admin: daily 3-way reconciliation is clean on a healthy day", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  const { order: walletOrder } = await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "admin-recon-001",
  });
  const { order: cardOrder, payment } = await stack.checkout.createOrder({
    user_id: "u1", plan_id: "glo-1gb-30d", recipient_phone: "08051234567",
    payment_method: "card", idempotency_key: "admin-recon-002",
  });
  stack.payments.mockGatewayPay(payment!.reference);
  const hook = stack.payments.mockWebhook(payment!.reference);
  await stack.checkout.handleWebhook(hook.rawBody, hook.signature);
  assert.equal(cardOrder.status, "delivered");
  await stack.checkout.refund(walletOrder, "staff_refund"); // refunded after delivery

  const run = stack.admin.runReconciliation("2026-12-17", "admin-1");
  assert.equal(run.status, "clean");
  assert.deepEqual(run.mismatches, []);
  assert.equal(run.totals.orders_created, 2);
  assert.equal(run.totals.orders_delivered, 1); // wallet order now refunded
  assert.equal(run.totals.payments_paid_count, 2); // topup + card order
  assert.equal(run.totals.wallet_topups_paid_kobo, 5000_00);
  assert.equal(run.totals.refunds_completed_count, 1);
  assert.equal(run.totals.refunds_completed_kobo, 415_00);
  assert.equal(run.totals.provider_cost_expected_kobo, 380_00 + 385_00);
  assert.equal(run.totals.provider_cost_ledger_kobo, 380_00 + 385_00);
  assert.equal(run.totals.ledger_balanced, true);
  assert.equal(stack.admin.latestReconciliation()?.id, run.id);
  assert.equal(stack.alerts.alerts.length, 0); // clean day queues no alert
});

test("admin: reconciliation detects typed mismatches and queues stub alert", async () => {
  const stack = buildStack();
  // Paid top-up whose effects were never applied (webhook lost).
  const init = await stack.checkout.initialiseWalletTopup({
    user_id: "u1", amount_kobo: 1000_00, payment_method: "transfer",
    idempotency_key: "admin-recon-topup",
  });
  stack.payments.mockGatewayPay(init.payment.reference);
  stack.payments.poll(init.payment.reference); // marks paid, no ledger credit
  // Order marked paid with no paid payment behind it (tampered state).
  const { order } = await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "card", idempotency_key: "admin-recon-003",
  });
  order.paid_at = stack.now().toISOString();

  const run = stack.admin.runReconciliation("2026-12-17", "admin-1");
  assert.equal(run.status, "mismatches_found");
  const types = run.mismatches.map((m) => m.type);
  assert.ok(types.includes("paid_topup_without_wallet_credit"));
  assert.ok(types.includes("paid_order_without_paid_payment"));
  const item = run.mismatches.find((m) => m.type === "paid_order_without_paid_payment");
  assert.equal(item?.order_id, order.id);
  assert.equal(item?.expected_kobo, 415_00);
  assert.equal(item?.severity, "critical");
  // Telegram stub: queued + logged, never sent.
  assert.equal(stack.alerts.alerts.length, 1);
  assert.equal(stack.alerts.alerts[0].kind, "reconciliation_mismatch");
  assert.equal(stack.alerts.alerts[0].channel, "telegram");
  assert.equal(stack.alerts.alerts[0].status, "queued");
  assert.equal(stack.alerts.alerts[0].sent_at, null);
  // Re-running the same day does not spam a duplicate alert.
  stack.admin.runReconciliation("2026-12-17", "admin-1");
  assert.equal(stack.alerts.alerts.length, 1);
});

test("admin: alert evaluation queues stuck-order alert once (dedupe)", async () => {
  const stack = buildStack();
  stack.provider.queueScenarios("timeout_ambiguous");
  await topUpWallet(stack, "u1", 5000_00);
  await stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "admin-alert-001",
  });
  stack.advanceMinutes(10);
  const first = await stack.admin.evaluateAlerts();
  assert.equal(first.queued, 1);
  assert.equal(stack.alerts.alerts[0].kind, "stuck_orders");
  const second = await stack.admin.evaluateAlerts();
  assert.equal(second.queued, 0);
  assert.equal(second.deduplicated, 1);
  assert.equal(stack.alerts.alerts.length, 1);
});
