// Piece 6: payments, TEST MODE MOCK ONLY. No real gateway, no live keys.
// Models the Paystack-style flow we will integrate later: initialise ->
// customer pays at gateway -> signed webhook (HMAC-SHA512 of the raw body,
// x-paystack-signature style) and/or polling verify fallback. Amount,
// currency and reference are always verified against our own payment
// record before anything is marked paid; marking paid happens exactly
// once and duplicate webhooks are harmless.
import { createHmac, timingSafeEqual } from "node:crypto";
import { ApiError, badRequest, notFound } from "../errors.ts";
import type { PaymentMethod } from "../money.ts";
import { gatewayFeeKobo } from "../money.ts";
import type { Now } from "../ledger/ledger.ts";

export type PaymentPurpose = "order" | "wallet_topup";
export type PaymentStatus = "initialized" | "paid" | "failed" | "rejected";

export interface Payment {
  id: string;
  purpose: PaymentPurpose;
  order_id: string | null;
  user_id: string;
  reference: string; // unique, ours
  amount_kobo: number;
  currency: "NGN";
  method: Exclude<PaymentMethod, "wallet">;
  gateway_fee_kobo: number;
  status: PaymentStatus;
  idempotency_key: string;
  effects_applied: boolean; // ledger/order effects of "paid" applied once
  created_at: string;
  paid_at: string | null;
}

export interface WebhookResult {
  payment: Payment;
  duplicate: boolean;
  event: string;
}

interface GatewayTx {
  reference: string;
  amount_kobo: number;
  currency: string;
  status: "pending" | "success" | "failed";
  gateway_id: number;
}

export class PaymentService {
  payments = new Map<string, Payment>(); // by reference
  private byIdempotency = new Map<string, Payment>();
  private gateway = new Map<string, GatewayTx>(); // mock gateway's own view
  private gatewayRefunds = new Map<string, { reference: string; amount_kobo: number }>();
  private nextGatewayId = 1;
  private webhookSecret: string;
  private now: Now;
  /** Test hook: make the mock gateway refuse refunds. */
  mockRefundShouldFail = false;

  constructor(webhookSecret: string, now: Now = () => new Date()) {
    if (!webhookSecret || webhookSecret.length < 8) throw new Error("payment webhook secret required");
    this.webhookSecret = webhookSecret;
    this.now = now;
  }

  initialise(input: {
    purpose: PaymentPurpose;
    order_id: string | null;
    user_id: string;
    amount_kobo: number;
    method: string;
    idempotency_key: string;
  }): { payment: Payment; authorization_url: string; replayed: boolean } {
    if (input.method !== "card" && input.method !== "transfer") throw badRequest("PAYMENT_METHOD_INVALID");
    if (!Number.isInteger(input.amount_kobo) || input.amount_kobo <= 0) throw badRequest("AMOUNT_INVALID");
    if (!input.idempotency_key) throw badRequest("IDEMPOTENCY_KEY_REQUIRED");
    const existing = this.byIdempotency.get(input.idempotency_key);
    if (existing) {
      const same = existing.purpose === input.purpose
        && existing.order_id === input.order_id
        && existing.user_id === input.user_id
        && existing.amount_kobo === input.amount_kobo
        && existing.method === input.method;
      if (!same) throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "error.idempotency_conflict");
      return { payment: existing, authorization_url: this.authorizationUrl(existing), replayed: true };
    }
    // One live payment per order: re-initialising returns the same payment
    // instead of minting a second reference the customer could also pay.
    if (input.purpose === "order" && input.order_id) {
      for (const p of this.payments.values()) {
        if (p.order_id === input.order_id && p.status !== "failed" && p.status !== "rejected") {
          return { payment: p, authorization_url: this.authorizationUrl(p), replayed: true };
        }
      }
    }
    const reference = `omo_${crypto.randomUUID().replaceAll("-", "")}`;
    const payment: Payment = {
      id: crypto.randomUUID(),
      purpose: input.purpose,
      order_id: input.order_id,
      user_id: input.user_id,
      reference,
      amount_kobo: input.amount_kobo,
      currency: "NGN",
      method: input.method,
      gateway_fee_kobo: gatewayFeeKobo(input.method, input.amount_kobo),
      status: "initialized",
      idempotency_key: input.idempotency_key,
      effects_applied: false,
      created_at: this.now().toISOString(),
      paid_at: null,
    };
    this.payments.set(reference, payment);
    this.byIdempotency.set(input.idempotency_key, payment);
    this.gateway.set(reference, {
      reference, amount_kobo: input.amount_kobo, currency: "NGN",
      status: "pending", gateway_id: this.nextGatewayId++,
    });
    return { payment, authorization_url: this.authorizationUrl(payment), replayed: false };
  }

  private authorizationUrl(payment: Payment): string {
    // Mock checkout page. NOT a real gateway URL; no real money moves.
    return `https://mock-gateway.test/checkout/${payment.reference}`;
  }

  getByReference(reference: string): Payment {
    const payment = this.payments.get(reference);
    if (!payment) throw notFound();
    return payment;
  }
  forOrder(orderId: string): Payment | null {
    for (const p of this.payments.values()) if (p.order_id === orderId) return p;
    return null;
  }

  signWebhook(rawBody: string): string {
    return createHmac("sha512", this.webhookSecret).update(rawBody).digest("hex");
  }
  verifySignature(rawBody: string, signature: string | null): boolean {
    if (!signature) return false;
    const expected = Buffer.from(this.signWebhook(rawBody), "utf8");
    const given = Buffer.from(signature.trim().toLowerCase(), "utf8");
    return expected.length === given.length && timingSafeEqual(expected, given);
  }

  /**
   * Verify a webhook and mark the payment paid exactly once.
   * Forged signature -> 401. Unknown reference -> 404. Wrong amount /
   * currency / non-success status -> 422 and nothing is marked paid.
   * Duplicate delivery of a good webhook -> { duplicate: true }.
   * The caller applies ledger/order effects when duplicate is false
   * (and guards with payment.effects_applied for crash safety).
   */
  handleWebhook(rawBody: string, signature: string | null): WebhookResult {
    if (!this.verifySignature(rawBody, signature)) {
      throw new ApiError(401, "WEBHOOK_SIGNATURE_INVALID", "error.webhook_signature");
    }
    let parsed: { event?: string; data?: Record<string, unknown> };
    try {
      parsed = JSON.parse(rawBody) as typeof parsed;
    } catch {
      throw badRequest("WEBHOOK_JSON_INVALID");
    }
    const data = parsed.data ?? {};
    const reference = typeof data.reference === "string" ? data.reference : "";
    const payment = this.payments.get(reference);
    if (!payment) throw notFound();
    if (parsed.event !== "charge.success" || data.status !== "success") {
      throw new ApiError(422, "WEBHOOK_NOT_SUCCESS", "error.payment_mismatch");
    }
    this.assertAmountCurrency(payment, data.amount, data.currency);
    return this.markPaid(payment, parsed.event);
  }

  private assertAmountCurrency(payment: Payment, amount: unknown, currency: unknown): void {
    if (amount !== payment.amount_kobo || currency !== payment.currency) {
      throw new ApiError(422, "PAYMENT_AMOUNT_MISMATCH", "error.payment_mismatch");
    }
  }

  private markPaid(payment: Payment, event: string): WebhookResult {
    if (payment.status === "paid") return { payment, duplicate: true, event };
    if (payment.status === "failed" || payment.status === "rejected") {
      throw new ApiError(409, "PAYMENT_NOT_PAYABLE", "error.payment_mismatch");
    }
    payment.status = "paid";
    payment.paid_at = this.now().toISOString();
    return { payment, duplicate: false, event };
  }

  /**
   * Polling fallback: ask the (mock) gateway to verify the reference and
   * apply the same checks as the webhook. Safe to call repeatedly; also
   * the recovery path if a webhook was missed.
   */
  poll(reference: string): { payment: Payment; gateway_status: string; duplicate: boolean } {
    const payment = this.getByReference(reference);
    const tx = this.gateway.get(reference);
    if (!tx) throw notFound();
    if (tx.status !== "success") {
      return { payment, gateway_status: tx.status, duplicate: payment.status === "paid" };
    }
    this.assertAmountCurrency(payment, tx.amount_kobo, tx.currency);
    const result = this.markPaid(payment, "charge.success.poll");
    return { payment, gateway_status: tx.status, duplicate: result.duplicate };
  }

  // ---- Mock-gateway simulation helpers (test mode only) ----

  /** Simulate the customer completing checkout at the gateway. */
  mockGatewayPay(reference: string, overrides: { amount_kobo?: number; currency?: string } = {}): void {
    const tx = this.gateway.get(reference);
    if (!tx) throw notFound();
    tx.status = "success";
    if (overrides.amount_kobo !== undefined) tx.amount_kobo = overrides.amount_kobo;
    if (overrides.currency !== undefined) tx.currency = overrides.currency;
  }
  /** Build a correctly signed webhook body for a paid-at-gateway reference. */
  mockWebhook(reference: string): { rawBody: string; signature: string } {
    const tx = this.gateway.get(reference);
    if (!tx) throw notFound();
    const rawBody = JSON.stringify({
      event: "charge.success",
      data: {
        id: tx.gateway_id, reference: tx.reference,
        amount: tx.amount_kobo, currency: tx.currency, status: tx.status,
      },
    });
    return { rawBody, signature: this.signWebhook(rawBody) };
  }

  /**
   * Mock gateway refund to source. Idempotent by refund reference:
   * retrying after a crash returns the same refund, never a second one.
   */
  gatewayRefund(input: { refund_reference: string; amount_kobo: number }): { refund_reference: string; status: "processed" } {
    if (this.mockRefundShouldFail) {
      throw new ApiError(502, "GATEWAY_REFUND_FAILED", "error.refund_failed");
    }
    const existing = this.gatewayRefunds.get(input.refund_reference);
    if (existing) {
      if (existing.amount_kobo !== input.amount_kobo) {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "error.idempotency_conflict");
      }
      return { refund_reference: existing.reference, status: "processed" };
    }
    this.gatewayRefunds.set(input.refund_reference, {
      reference: input.refund_reference, amount_kobo: input.amount_kobo,
    });
    return { refund_reference: input.refund_reference, status: "processed" };
  }
  gatewayRefundCount(): number {
    return this.gatewayRefunds.size;
  }
}

export function publicPayment(payment: Payment): object {
  const {
    effects_applied: _ignored, gateway_fee_kobo: _gf,
    idempotency_key: _ik, ...rest
  } = payment;
  return { ...rest, test_mode: true };
}
