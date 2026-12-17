import test from "node:test";
import assert from "node:assert/strict";
import { buildStack } from "./helpers.ts";

test("orders: server pricing from catalogue, snapshot, Glo cashback 0", () => {
  const { orders } = buildStack();
  const { order, replayed } = orders.create({
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "wallet", idempotency_key: "order-key-0001",
  });
  assert.equal(replayed, false);
  assert.equal(order.status, "created");
  assert.equal(order.price_kobo, 415_00); // catalogue price, not client input
  assert.equal(order.provider_cost_kobo, 380_00);
  assert.equal(order.cashback_kobo, 415); // 1% wallet
  assert.equal(order.gateway_fee_kobo, 0);
  const glo = orders.create({
    user_id: "u1", plan_id: "glo-1gb-30d", recipient_phone: "08051234567",
    payment_method: "wallet", idempotency_key: "order-key-0002",
  }).order;
  assert.equal(glo.cashback_kobo, 0);
  assert.equal(glo.network, "GLO");
});

test("orders: idempotency key unique per user, replay vs conflict", () => {
  const { orders } = buildStack();
  const input = {
    user_id: "u1", plan_id: "mtn-1gb-30d", recipient_phone: "08031234567",
    payment_method: "transfer", idempotency_key: "same-key-12345",
  };
  const first = orders.create(input);
  const second = orders.create(input);
  assert.equal(second.replayed, true);
  assert.equal(second.order.id, first.order.id);
  assert.equal(orders.orders.size, 1);
  assert.throws(
    () => orders.create({ ...input, plan_id: "mtn-5gb-30d" }),
    (e: any) => e.code === "IDEMPOTENCY_CONFLICT",
  );
  // Same key, different user: a different order.
  const other = orders.create({ ...input, user_id: "u2" });
  assert.notEqual(other.order.id, first.order.id);
  assert.throws(
    () => orders.create({ ...input, idempotency_key: "short" }),
    (e: any) => e.code === "IDEMPOTENCY_KEY_REQUIRED",
  );
});

test("orders: state machine allows legal path, rejects illegal, tracker events", () => {
  const { orders } = buildStack();
  const { order } = orders.create({
    user_id: "u1", plan_id: "airtel-1gb-30d", recipient_phone: "08021234567",
    payment_method: "card", idempotency_key: "state-key-0001",
  });
  assert.throws(() => orders.transition(order, "delivered", "skip"), (e: any) => e.code === "INVALID_TRANSITION");
  assert.throws(() => orders.transition(order, "refunded", "skip"), (e: any) => e.code === "INVALID_TRANSITION");
  assert.equal(order.status, "created"); // unchanged after rejects
  orders.transition(order, "awaiting_payment", "payment_initialised");
  orders.transition(order, "paid", "gateway_payment_confirmed");
  assert.ok(order.paid_at);
  assert.throws(() => orders.transition(order, "awaiting_payment", "back"), (e: any) => e.code === "INVALID_TRANSITION");
  orders.transition(order, "processing", "provider_buy_started");
  orders.transition(order, "delivered", "provider_success");
  assert.ok(order.delivered_at);
  assert.throws(() => orders.transition(order, "processing", "back"), (e: any) => e.code === "INVALID_TRANSITION");
  const tracker = orders.tracker(order) as any;
  assert.deepEqual(
    tracker.events.map((e: any) => e.to_status),
    ["created", "awaiting_payment", "paid", "processing", "delivered"],
  );
  // Terminal refunded rejects everything.
  orders.transition(order, "refund_initiated", "manual");
  orders.transition(order, "refunded", "manual");
  assert.throws(() => orders.transition(order, "needs_review", "x"), (e: any) => e.code === "INVALID_TRANSITION");
});

test("orders: ownership — other user's order is 404, list is scoped", () => {
  const { orders } = buildStack();
  const { order } = orders.create({
    user_id: "u1", plan_id: "t2-2gb-30d", recipient_phone: "08091234567",
    payment_method: "transfer", idempotency_key: "own-key-000001",
  });
  assert.equal(orders.getForUser("u1", order.id).id, order.id);
  assert.throws(() => orders.getForUser("u2", order.id), (e: any) => e.status === 404);
  assert.equal(orders.listForUser("u2").length, 0);
  assert.equal(orders.listForUser("u1").length, 1);
});
