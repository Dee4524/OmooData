import test from "node:test";
import assert from "node:assert/strict";
import { buildStack } from "./helpers.ts";

async function cardOrder(stack: ReturnType<typeof buildStack>, key = "pay-order-0001") {
  return stack.checkout.createOrder({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "transfer", idempotency_key: key,
  });
}

test("payments: initialise is idempotent per order, server amount", async () => {
  const stack = buildStack();
  const { order, payment, authorization_url } = await cardOrder(stack);
  assert.equal(order.status, "awaiting_payment");
  assert.equal(payment?.amount_kobo, 415_00);
  assert.equal(payment?.currency, "NGN");
  assert.ok(authorization_url?.includes("mock-gateway.test"));
  const again = await stack.checkout.initialisePayment(order);
  assert.equal(again.payment.reference, payment?.reference);
  assert.equal(stack.payments.payments.size, 1);
});

test("payments: signed webhook marks paid once, duplicate harmless, fulfilment runs", async () => {
  const stack = buildStack();
  const { order, payment } = await cardOrder(stack);
  stack.payments.mockGatewayPay(payment!.reference);
  const { rawBody, signature } = stack.payments.mockWebhook(payment!.reference);
  const first = await stack.checkout.handleWebhook(rawBody, signature);
  assert.equal(first.duplicate, false);
  assert.equal(order.status, "delivered"); // mock provider success
  const txCount = stack.ledger.transactions.length;
  const second = await stack.checkout.handleWebhook(rawBody, signature);
  assert.equal(second.duplicate, true);
  assert.equal(stack.ledger.transactions.length, txCount); // no double effects
  assert.equal(order.status, "delivered");
  // Cashback 0.5% transfer on ₦415 = 207 kobo (floor), after delivery.
  assert.equal(stack.wallet.balanceKobo("u1"), 207);
  assert.equal(stack.ledger.trialBalance().NGN.balanced, true);
});

test("payments: forged signature rejected, nothing marked paid", async () => {
  const stack = buildStack();
  const { order, payment } = await cardOrder(stack);
  stack.payments.mockGatewayPay(payment!.reference);
  const { rawBody } = stack.payments.mockWebhook(payment!.reference);
  await assert.rejects(
    stack.checkout.handleWebhook(rawBody, "deadbeef".repeat(16)),
    (e: any) => e.code === "WEBHOOK_SIGNATURE_INVALID" && e.status === 401,
  );
  await assert.rejects(stack.checkout.handleWebhook(rawBody, null), (e: any) => e.status === 401);
  assert.equal(payment!.status, "initialized");
  assert.equal(order.status, "awaiting_payment");
});

test("payments: wrong amount / currency rejected even with valid signature", async () => {
  const stack = buildStack();
  const { order, payment } = await cardOrder(stack);
  // Gateway says a different amount was paid; signature is genuine for
  // that body, but it does not match our payment record.
  stack.payments.mockGatewayPay(payment!.reference, { amount_kobo: 100 });
  const wrong = stack.payments.mockWebhook(payment!.reference);
  await assert.rejects(
    stack.checkout.handleWebhook(wrong.rawBody, wrong.signature),
    (e: any) => e.code === "PAYMENT_AMOUNT_MISMATCH",
  );
  assert.equal(payment!.status, "initialized");
  assert.equal(order.status, "awaiting_payment");
  assert.equal(stack.ledger.transactions.length, 0);
  // Polling path applies the same check.
  await assert.rejects(stack.checkout.pollPayment(payment!.reference), (e: any) => e.code === "PAYMENT_AMOUNT_MISMATCH");
});

test("payments: unknown reference rejected", async () => {
  const stack = buildStack();
  const rawBody = JSON.stringify({
    event: "charge.success",
    data: { reference: "omo_unknown", amount: 41500, currency: "NGN", status: "success" },
  });
  const signature = stack.payments.signWebhook(rawBody);
  await assert.rejects(stack.checkout.handleWebhook(rawBody, signature), (e: any) => e.status === 404);
});

test("payments: polling fallback confirms payment without webhook", async () => {
  const stack = buildStack();
  const { order, payment } = await cardOrder(stack);
  const pending = await stack.checkout.pollPayment(payment!.reference);
  assert.equal(pending.gateway_status, "pending");
  assert.equal(order.status, "awaiting_payment");
  stack.payments.mockGatewayPay(payment!.reference);
  const confirmed = await stack.checkout.pollPayment(payment!.reference);
  assert.equal(confirmed.gateway_status, "success");
  assert.equal(order.status, "delivered");
  const again = await stack.checkout.pollPayment(payment!.reference);
  assert.equal(again.duplicate, true);
});
