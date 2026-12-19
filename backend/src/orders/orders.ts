// Piece 5: orders, state machine, tracker. Server prices from the
// catalogue (client amount is never accepted). Idempotency key is unique
// per user: replay with the same payload returns the original order,
// replay with a different payload is a 409. Every transition appends an
// order_event (the tracker timeline); illegal transitions are rejected.
import { ApiError, badRequest, notFound } from "../errors.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { NetworkCode, PaymentMethod } from "../money.ts";
import { detectNetwork, normalizePhone } from "../phone.ts";
import type { Now } from "../ledger/ledger.ts";

export type OrderStatus =
  | "created" | "awaiting_payment" | "paid" | "processing" | "delivered"
  | "failed" | "refund_initiated" | "refunded" | "needs_review";

// The state machine. Anything not listed here is rejected with 409.
export const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  created: ["awaiting_payment", "paid", "failed", "needs_review"],
  awaiting_payment: ["paid", "failed", "needs_review"],
  paid: ["processing", "failed", "refund_initiated", "needs_review"],
  processing: ["delivered", "failed", "refund_initiated", "needs_review"],
  delivered: ["refund_initiated", "needs_review"],
  failed: ["refund_initiated", "needs_review"],
  refund_initiated: ["refunded", "needs_review"],
  refunded: [],
  needs_review: ["processing", "delivered", "failed", "refund_initiated"],
};

export interface Order {
  id: string;
  user_id: string;
  plan_id: string;
  plan_name?: string;
  plan_kind: "data" | "airtime";
  network: NetworkCode;
  recipient_phone: string;
  detected_network: NetworkCode | null;
  warning_key: string | null; // ported-number warning, never blocks
  payment_method: PaymentMethod;
  // Server-side price snapshot from the catalogue at creation time.
  price_kobo: number;
  provider_cost_kobo: number;
  gateway_fee_kobo: number;
  cashback_kobo: number; // promised; posted only after delivery (piece 8)
  cashback_rate_percent: number;
  currency: "NGN";
  status: OrderStatus;
  idempotency_key: string;
  device_id: string | null; // client device fingerprint id for fraud velocity (piece 11); optional
  payment_reference: string | null;
  provider_reference: string | null;
  provider_attempts: number;
  failure_reason: string | null;
  needs_review_reason: string | null;
  auto_refund_flag: boolean;
  ambiguous_since: string | null; // provider outcome unknown since (piece 7)
  paid_at: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
}
export interface OrderEvent {
  id: string;
  order_id: string;
  from_status: OrderStatus | null;
  to_status: OrderStatus;
  reason: string;
  detail: Record<string, unknown>;
  created_at: string;
}

export interface CreateOrderInput {
  user_id: string;
  plan_id?: string;
  recipient_phone?: string;
  payment_method?: string;
  idempotency_key?: string;
  device_id?: string | null;
}

export class OrderService {
  orders = new Map<string, Order>();
  events: OrderEvent[] = [];
  private byIdempotency = new Map<string, Order>(); // `${user_id}:${key}`
  private catalogue: Catalogue;
  private now: Now;

  constructor(catalogue: Catalogue, now: Now = () => new Date()) {
    this.catalogue = catalogue;
    this.now = now;
  }

  create(input: CreateOrderInput): { order: Order; replayed: boolean } {
    if (!input.idempotency_key || input.idempotency_key.length < 8) {
      throw badRequest("IDEMPOTENCY_KEY_REQUIRED");
    }
    if (!input.plan_id) throw badRequest("PLAN_REQUIRED");
    if (!input.recipient_phone) throw badRequest("RECIPIENT_REQUIRED");
    const recipient = normalizePhone(input.recipient_phone);
    if (!recipient) throw badRequest("PHONE_INVALID");
    const method = (input.payment_method ?? "transfer") as PaymentMethod;
    if (!["card", "transfer", "wallet"].includes(method)) throw badRequest("PAYMENT_METHOD_INVALID");

    const idemKey = `${input.user_id}:${input.idempotency_key}`;
    const existing = this.byIdempotency.get(idemKey);
    if (existing) {
      const same = existing.plan_id === input.plan_id
        && existing.recipient_phone === recipient
        && existing.payment_method === method;
      if (!same) throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "error.idempotency_conflict");
      return { order: existing, replayed: true };
    }

    // Server pricing: catalogue quote applies margin guard + cashback rules
    // (0.5% card/transfer, 1% wallet, 0 on Glo). No client amount anywhere.
    const quote = this.catalogue.quote({
      plan_id: input.plan_id,
      recipient_phone: recipient,
      payment_method: method,
    }) as Record<string, unknown>;
    const at = this.now().toISOString();
    const order: Order = {
      id: crypto.randomUUID(),
      user_id: input.user_id,
      plan_id: input.plan_id,
      plan_name: (quote.plan_name as string) ?? input.plan_id,
      plan_kind: (quote.kind as "data" | "airtime") ?? "data",
      network: quote.network as NetworkCode,
      recipient_phone: recipient,
      detected_network: detectNetwork(recipient),
      warning_key: (quote.warning_key as string | null) ?? null,
      payment_method: method,
      price_kobo: quote.price_kobo as number,
      provider_cost_kobo: quote.provider_cost_kobo as number,
      gateway_fee_kobo: quote.gateway_fee_kobo as number,
      cashback_kobo: quote.cashback_kobo as number,
      cashback_rate_percent: quote.cashback_rate_percent as number,
      currency: "NGN",
      status: "created",
      idempotency_key: input.idempotency_key,
      device_id: input.device_id?.trim() ? input.device_id.trim().slice(0, 128) : null,
      payment_reference: null,
      provider_reference: null,
      provider_attempts: 0,
      failure_reason: null,
      needs_review_reason: null,
      auto_refund_flag: false,
      ambiguous_since: null,
      paid_at: null,
      delivered_at: null,
      created_at: at,
      updated_at: at,
    };
    this.orders.set(order.id, order);
    this.byIdempotency.set(idemKey, order);
    this.appendEvent(order, null, "created", "order_created", {
      plan_id: order.plan_id, price_kobo: order.price_kobo, payment_method: method,
    });
    return { order, replayed: false };
  }

  private appendEvent(
    order: Order, from: OrderStatus | null, to: OrderStatus,
    reason: string, detail: Record<string, unknown> = {},
  ): OrderEvent {
    const event: OrderEvent = {
      id: crypto.randomUUID(),
      order_id: order.id,
      from_status: from,
      to_status: to,
      reason,
      detail,
      created_at: this.now().toISOString(),
    };
    Object.freeze(event.detail);
    Object.freeze(event);
    this.events.push(event);
    return event;
  }

  /** The only way status changes. Illegal moves throw 409 and change nothing. */
  transition(order: Order, to: OrderStatus, reason: string, detail: Record<string, unknown> = {}): Order {
    if (order.status === to) return order; // idempotent no-op (webhook replays etc.)
    if (!TRANSITIONS[order.status].includes(to)) {
      throw new ApiError(409, "INVALID_TRANSITION", "error.invalid_transition");
    }
    const from = order.status;
    order.status = to;
    order.updated_at = this.now().toISOString();
    if (to === "paid" && !order.paid_at) order.paid_at = order.updated_at;
    if (to === "delivered" && !order.delivered_at) order.delivered_at = order.updated_at;
    if (to === "failed") order.failure_reason = reason;
    if (to === "needs_review") order.needs_review_reason = reason;
    this.appendEvent(order, from, to, reason, detail);
    return order;
  }

  /** Non-transition tracker note (status checks, retry attempts...). */
  note(order: Order, reason: string, detail: Record<string, unknown> = {}): void {
    this.appendEvent(order, order.status, order.status, reason, detail);
  }

  /** Existing order for (user, idempotency_key), or null. Used by the
   *  fraud hook so an idempotent replay is never velocity-blocked. */
  findByIdempotency(userId: string, idempotencyKey: string): Order | null {
    return this.byIdempotency.get(`${userId}:${idempotencyKey}`) ?? null;
  }
  get(orderId: string): Order {
    const order = this.orders.get(orderId);
    if (!order) throw notFound();
    return order;
  }
  /** Ownership-checked read: another user's order is a 404, not a 403 leak. */
  getForUser(userId: string, orderId: string): Order {
    const order = this.orders.get(orderId);
    if (!order || order.user_id !== userId) throw notFound();
    return order;
  }
  listForUser(userId: string): Order[] {
    return [...this.orders.values()]
      .filter((o) => o.user_id === userId)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  eventsFor(orderId: string): OrderEvent[] {
    return this.events.filter((e) => e.order_id === orderId);
  }
  /** Tracker view: order + full event timeline. */
  tracker(order: Order): object {
    return { order: publicOrder(order), events: this.eventsFor(order.id) };
  }
}

export function publicOrder(order: Order): object {
  const {
    provider_cost_kobo: _pc, gateway_fee_kobo: _gf, device_id: _d,
    idempotency_key: _ik, ...rest
  } = order;
  return { ...rest };
}
