// Checkout orchestrator: wires pieces 4-8 together.
//   create order -> pay (wallet spend | gateway initialise)
//   gateway webhook/poll -> mark paid once -> ledger -> fulfil
//   fulfil: provider buy with safe-retry rules -> delivered + cashback,
//           clear failure -> refund, ambiguous -> status checks, then
//           needs_review + auto-refund after the configured window
//           (default 15 min, settings refund.initiate_after_minutes).
// All mutating flows run through one queue so webhook vs poll vs sweep
// vs manual refund cannot interleave on the same order.
import { ApiError, badRequest } from "../errors.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { Ledger, type Now } from "../ledger/ledger.ts";
import { OrderService, type Order } from "../orders/orders.ts";
import { PaymentService, type Payment } from "../payments/payments.ts";
import type { ProviderAdapter } from "../provider/provider.ts";
import { RefundService, type Refund } from "../refunds/refunds.ts";
import { WalletService } from "../wallet/wallet.ts";
import type { FraudService } from "../fraud/fraud.ts";
import { normalizePhone } from "../phone.ts";

export interface CheckoutDeps {
  catalogue: Catalogue;
  ledger: Ledger;
  orders: OrderService;
  payments: PaymentService;
  wallet: WalletService;
  refunds: RefundService;
  provider: ProviderAdapter;
  now?: Now;
  /** Minutes before an unconfirmable order is flagged + auto-refunded. */
  refundInitiateAfterMinutes?: number;
  /** Max provider buy attempts, clear failures only. */
  providerMaxAttempts?: number;
  /** Piece 11: velocity/hold check before order creation. Optional so
   *  piece 4-8 unit stacks can run without it; the HTTP app always wires it. */
  fraud?: FraudService;
}

export class CheckoutService {
  private deps: CheckoutDeps;
  private now: Now;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: CheckoutDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
  }

  orderByIdempotency(userId: string, key: string): Order | null {
    return this.deps.orders.findByIdempotency(userId, key);
  }
  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(fn, fn);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  // ---- Order creation + payment start ----

  async createOrder(input: {
    user_id: string;
    plan_id?: string;
    recipient_phone?: string;
    payment_method?: string;
    idempotency_key?: string;
    device_id?: string | null;
  }): Promise<{ order: Order; payment: Payment | null; authorization_url: string | null; replayed: boolean }> {
    return this.serialized(async () => {
      // Piece 11 fraud hook: velocity + holds are checked BEFORE the
      // order exists, so a review/block moves no money and leaves
      // nothing to unwind; the customer retries after admin approval
      // (one-time bypass). Idempotent replays skip the check entirely.
      let bypassAllowanceId: string | null = null;
      const fraud = this.deps.fraud;
      const isReplay = Boolean(
        input.idempotency_key
        && this.deps.orders.findByIdempotency(input.user_id, input.idempotency_key),
      );
      if (fraud && !isReplay && input.plan_id && input.recipient_phone
        && normalizePhone(input.recipient_phone)) {
        const quote = this.deps.catalogue.quote({
          plan_id: input.plan_id,
          recipient_phone: input.recipient_phone,
          payment_method: input.payment_method,
        }) as Record<string, unknown>;
        const decision = fraud.check({
          user_id: input.user_id,
          recipient_phone: input.recipient_phone,
          amount_kobo: quote.price_kobo as number,
          device_id: input.device_id ?? null,
          payment_method: input.payment_method,
          plan_id: input.plan_id,
        }, { consumeBypass: false });
        if (decision.decision !== "allow") {
          const onHold = decision.reasons.some((r) => r.scope === "hold");
          throw new ApiError(
            decision.decision === "block" ? 403 : 429,
            onHold ? "ACCOUNT_ON_HOLD"
              : decision.decision === "block" ? "FRAUD_BLOCKED" : "FRAUD_REVIEW_REQUIRED",
            onHold ? "fraud.account_on_hold"
              : decision.decision === "block" ? "fraud.velocity_limit" : "fraud.review_required",
          );
        }
        bypassAllowanceId = decision.bypass_allowance_id;
      }
      const { order, replayed } = this.deps.orders.create(input);
      if (fraud && bypassAllowanceId && !replayed) fraud.consumeAllowance(bypassAllowanceId);
      if (replayed) {
        const payment = this.deps.payments.forOrder(order.id);
        return { order, payment, authorization_url: null, replayed };
      }
      if (order.payment_method === "wallet") {
        try {
          await this.deps.wallet.spendForOrder(order);
        } catch (err) {
          // No money moved: close the order out instead of leaving it payable.
          this.deps.orders.transition(order, "failed", "wallet_insufficient_funds");
          throw err;
        }
        this.deps.orders.transition(order, "paid", "wallet_payment");
        await this.fulfilLocked(order);
        return { order, payment: null, authorization_url: null, replayed };
      }
      const init = this.initialisePaymentLocked(order);
      return { order, payment: init.payment, authorization_url: init.authorization_url, replayed };
    });
  }

  async initialisePayment(order: Order): Promise<{ payment: Payment; authorization_url: string }> {
    return this.serialized(async () => this.initialisePaymentLocked(order));
  }
  private initialisePaymentLocked(order: Order): { payment: Payment; authorization_url: string } {
    if (order.payment_method === "wallet") throw badRequest("WALLET_ORDER_HAS_NO_GATEWAY_PAYMENT");
    if (order.status !== "created" && order.status !== "awaiting_payment") {
      throw new ApiError(409, "ORDER_NOT_PAYABLE", "error.invalid_transition");
    }
    const init = this.deps.payments.initialise({
      purpose: "order",
      order_id: order.id,
      user_id: order.user_id,
      amount_kobo: order.price_kobo, // server price snapshot, never client
      method: order.payment_method,
      idempotency_key: `order:${order.id}:payment`,
    });
    order.payment_reference = init.payment.reference;
    if (order.status === "created") {
      this.deps.orders.transition(order, "awaiting_payment", "payment_initialised", {
        reference: init.payment.reference,
      });
    }
    return init;
  }

  async initialiseWalletTopup(input: {
    user_id: string;
    amount_kobo?: number;
    payment_method?: string;
    idempotency_key?: string;
  }): Promise<{ payment: Payment; authorization_url: string; replayed: boolean }> {
    return this.serialized(async () => {
      // Piece 11: a chargeback/manual hold freezes the wallet — no new
      // top-ups while held. (A top-up already paid at the gateway still
      // credits via webhook; it just cannot be spent until release.)
      if (this.deps.fraud?.isFrozen(input.user_id)) {
        throw new ApiError(403, "ACCOUNT_ON_HOLD", "fraud.account_on_hold");
      }
      const amount = input.amount_kobo ?? 0;
      // Placeholder top-up bounds pending product decision; documented in README.
      if (!Number.isInteger(amount) || amount < 100_00 || amount > 500_000_00) {
        throw badRequest("TOPUP_AMOUNT_OUT_OF_RANGE");
      }
      if (!input.idempotency_key || input.idempotency_key.length < 8) {
        throw badRequest("IDEMPOTENCY_KEY_REQUIRED");
      }
      return this.deps.payments.initialise({
        purpose: "wallet_topup",
        order_id: null,
        user_id: input.user_id,
        amount_kobo: amount,
        method: input.payment_method ?? "transfer",
        idempotency_key: `topup:${input.user_id}:${input.idempotency_key}`,
      });
    });
  }

  // ---- Payment confirmation (webhook + polling fallback) ----

  async handleWebhook(rawBody: string, signature: string | null): Promise<{ payment: Payment; duplicate: boolean }> {
    return this.serialized(async () => {
      const result = this.deps.payments.handleWebhook(rawBody, signature);
      await this.applyPaidLocked(result.payment);
      return { payment: result.payment, duplicate: result.duplicate };
    });
  }

  async pollPayment(reference: string): Promise<{ payment: Payment; gateway_status: string; duplicate: boolean }> {
    return this.serialized(async () => {
      const result = this.deps.payments.poll(reference);
      if (result.payment.status === "paid") await this.applyPaidLocked(result.payment);
      return result;
    });
  }

  /** Ledger + order effects of a paid payment, exactly once. */
  private async applyPaidLocked(payment: Payment): Promise<void> {
    if (payment.status !== "paid" || payment.effects_applied) return;
    const { ledger, orders, wallet } = this.deps;
    if (payment.purpose === "wallet_topup") {
      await wallet.creditTopup(payment.user_id, payment.amount_kobo, payment.reference);
      await this.postGatewayFeeLocked(payment);
      payment.effects_applied = true;
      return;
    }
    const order = orders.get(payment.order_id as string);
    // Dr gateway clearing (gross), Cr revenue; fee deducted from clearing.
    await ledger.post({
      idempotency_key: `payment:${payment.reference}:paid`,
      reference_type: "payment",
      reference_id: payment.reference,
      memo: `gateway payment for order ${order.id} (test mode)`,
      lines: [
        { account_id: ledger.system("gateway_clearing").id, direction: "debit", amount_minor: payment.amount_kobo },
        { account_id: ledger.system("platform_revenue").id, direction: "credit", amount_minor: payment.amount_kobo },
      ],
    });
    await this.postGatewayFeeLocked(payment);
    if (order.status === "awaiting_payment" || order.status === "created") {
      orders.transition(order, "paid", "gateway_payment_confirmed", { reference: payment.reference });
    }
    // effects_applied ONLY after fulfilment succeeds or reaches a
    // sweepable/retryable state. If fulfil throws, a webhook/poll retry
    // re-enters here (ledger posts above are idempotent) instead of
    // being swallowed as a duplicate with the order stuck paid.
    if (order.status === "paid") {
      await this.fulfilLocked(order);
    } else if (order.status === "delivered") {
      await this.deliveredLocked(order, "provider_success_retry"); // idempotent cost/cashback
    } else if (order.status === "processing" || order.status === "needs_review") {
      if (order.ambiguous_since) await this.checkAmbiguousLocked(order);
      else if (order.provider_attempts > 0) {
        // Crashed mid-buy: outcome unknown, never re-buy.
        order.ambiguous_since = this.now().toISOString();
        orders.note(order, "provider_outcome_unknown_after_crash", {});
        await this.checkAmbiguousLocked(order);
      } else await this.fulfilLocked(order);
    }
    payment.effects_applied = true;
  }

  private async postGatewayFeeLocked(payment: Payment): Promise<void> {
    if (payment.gateway_fee_kobo <= 0) return;
    const { ledger } = this.deps;
    await ledger.post({
      idempotency_key: `payment:${payment.reference}:gateway_fee`,
      reference_type: "payment",
      reference_id: payment.reference,
      memo: "gateway fee (test mode estimate)",
      lines: [
        { account_id: ledger.system("gateway_fees").id, direction: "debit", amount_minor: payment.gateway_fee_kobo },
        { account_id: ledger.system("gateway_clearing").id, direction: "credit", amount_minor: payment.gateway_fee_kobo },
      ],
    });
  }

  // ---- Fulfilment (provider) ----

  async fulfil(order: Order): Promise<Order> {
    return this.serialized(async () => this.fulfilLocked(order));
  }

  private async fulfilLocked(order: Order): Promise<Order> {
    const { orders, provider, catalogue } = this.deps;
    if (order.status === "delivered" || order.status === "refunded") return order;
    if (order.status !== "paid" && order.status !== "processing") {
      throw new ApiError(409, "ORDER_NOT_FULFILLABLE", "error.invalid_transition");
    }
    if (order.status === "paid") orders.transition(order, "processing", "provider_buy_started");
    const plan = catalogue.resolvePlan(order.plan_id);
    const maxAttempts = this.deps.providerMaxAttempts ?? 3;

    while (order.provider_attempts < maxAttempts) {
      order.provider_attempts += 1;
      const clientReference = `${order.id}:attempt:${order.provider_attempts}`;
      let result;
      try {
        result = await provider.buy({
          client_reference: clientReference,
          plan_id: order.plan_id,
          provider_product_code: plan?.provider_product_code ?? "",
          network: order.network,
          recipient_phone: order.recipient_phone,
          provider_cost_kobo: order.provider_cost_kobo,
          face_value_kobo: plan?.face_value_kobo ?? null,
        });
      } catch (err) {
        // A thrown buy is AMBIGUOUS (it may have landed): never retry
        // the buy, mark sweepable and check status instead.
        if (!order.ambiguous_since) order.ambiguous_since = this.now().toISOString();
        orders.note(order, "provider_buy_error_ambiguous", {
          attempt: order.provider_attempts,
          error: err instanceof Error ? err.message : "unknown",
        });
        await this.checkAmbiguousLocked(order);
        return order;
      }
      if (result.provider_reference) order.provider_reference = result.provider_reference;

      if (result.outcome === "success") {
        await this.deliveredLocked(order, "provider_success");
        return order;
      }
      if (result.outcome === "ambiguous") {
        // NEVER retry an ambiguous buy. Record when it went ambiguous and
        // check status once; the sweep keeps checking / auto-refunds.
        if (!order.ambiguous_since) order.ambiguous_since = this.now().toISOString();
        orders.note(order, "provider_ambiguous", { attempt: order.provider_attempts, reason: result.reason });
        await this.checkAmbiguousLocked(order);
        return order;
      }
      // Clear failure: retry is allowed ONLY after a status check
      // confirms the provider really did not deliver.
      orders.note(order, "provider_clear_failure", { attempt: order.provider_attempts, reason: result.reason });
      if (result.reason === "insufficient_provider_float") {
        order.auto_refund_flag = true;
        orders.transition(order, "needs_review", "insufficient_provider_float");
        await this.deps.refunds.refundOrder(order, "insufficient_provider_float");
        return order;
      }
      let status;
      try {
        status = await provider.status(clientReference);
      } catch (err) {
        if (!order.ambiguous_since) order.ambiguous_since = this.now().toISOString();
        orders.note(order, "provider_status_error_ambiguous", {
          error: err instanceof Error ? err.message : "unknown",
        });
        return order; // sweepable via ambiguous_since
      }
      if (status.status === "delivered") {
        await this.deliveredLocked(order, "provider_status_delivered_after_clear_failure");
        return order;
      }
      if (status.status !== "failed") {
        // Status disagrees with "clear failure": treat as ambiguous.
        if (!order.ambiguous_since) order.ambiguous_since = this.now().toISOString();
        orders.note(order, "provider_status_unconfirmed", { status: status.status });
        return order;
      }
      // Confirmed failed: loop retries with a fresh attempt reference.
    }

    orders.transition(order, "failed", "provider_clear_failure_exhausted");
    await this.deps.refunds.refundOrder(order, "provider_failed");
    return order;
  }

  /** One status check for an ambiguous order. No buy is ever retried here. */
  async checkAmbiguous(order: Order): Promise<Order> {
    return this.serialized(async () => this.checkAmbiguousLocked(order));
  }
  private async checkAmbiguousLocked(order: Order): Promise<Order> {
    if (order.status !== "processing" && order.status !== "needs_review") return order;
    if (!order.ambiguous_since) return order;
    const clientReference = `${order.id}:attempt:${order.provider_attempts}`;
    let status;
    try {
      status = await this.deps.provider.status(clientReference);
    } catch (err) {
      this.deps.orders.note(order, "provider_status_error", {
        error: err instanceof Error ? err.message : "unknown",
      });
      return order; // stays ambiguous/needs_review; sweep retries
    }
    this.deps.orders.note(order, "provider_status_check", { status: status.status });
    if (status.status === "delivered") {
      if (order.status === "needs_review") {
        this.deps.orders.transition(order, "processing", "provider_late_success_confirmed");
      }
      order.ambiguous_since = null;
      order.auto_refund_flag = false;
      await this.deliveredLocked(order, "provider_late_success");
    } else if (status.status === "failed") {
      order.ambiguous_since = null;
      this.deps.orders.transition(order, "failed", "provider_confirmed_failed");
      await this.deps.refunds.refundOrder(order, "provider_failed");
    }
    // pending/unknown: stay put; sweep decides when the window expires.
    return order;
  }

  private async deliveredLocked(order: Order, reason: string): Promise<void> {
    const { orders, ledger, wallet } = this.deps;
    if (order.status !== "delivered") orders.transition(order, "delivered", reason);
    // Provider cost against float, once.
    await ledger.post({
      idempotency_key: `order:${order.id}:provider_cost`,
      reference_type: "order",
      reference_id: order.id,
      memo: `provider cost for ${order.plan_id}`,
      lines: [
        { account_id: ledger.system("provider_cost").id, direction: "debit", amount_minor: order.provider_cost_kobo },
        { account_id: ledger.system("platform_float").id, direction: "credit", amount_minor: order.provider_cost_kobo },
      ],
    });
    // Cashback only now, only on delivery, 0 on Glo.
    await wallet.creditCashback(order);
  }

  // ---- Sweep: status checks + auto-refund window ----

  /**
   * Scheduler entry point (call every minute in production; tests inject
   * the clock). For each ambiguous order: re-check status; if still
   * unconfirmable past the window (default 15 min), flag needs_review +
   * auto-refund and initiate the refund to source.
   */
  async sweep(): Promise<{ checked: number; refunded: number; errors: number }> {
    return this.serialized(async () => {
      const windowMs = (this.deps.refundInitiateAfterMinutes ?? 15) * 60_000;
      let checked = 0;
      let refunded = 0;
      let errors = 0;
      for (const order of [...this.deps.orders.orders.values()]) {
        if (!order.ambiguous_since) continue;
        if (order.status !== "processing" && order.status !== "needs_review") continue;
        checked += 1;
        try {
          await this.checkAmbiguousLocked(order);
          if (!order.ambiguous_since) continue; // resolved by status check
          const ageMs = this.now().getTime() - new Date(order.ambiguous_since).getTime();
          if (ageMs >= windowMs) {
            order.auto_refund_flag = true;
            if (order.status === "processing") {
              this.deps.orders.transition(order, "needs_review", "provider_unconfirmable_timeout", {
                ambiguous_since: order.ambiguous_since,
              });
            }
            await this.deps.refunds.refundOrder(order, "provider_unconfirmable_timeout");
            refunded += 1;
          }
        } catch {
          errors += 1; // one bad order never blocks the sweep
        }
      }
      // Crash recovery for any refund left mid-flight (per-refund guard
      // inside resumePending; this catch is belt-and-braces).
      try { await this.deps.refunds.resumePending(); } catch { errors += 1; }
      return { checked, refunded, errors };
    });
  }

  async refund(order: Order, reason: string): Promise<Refund> {
    return this.serialized(async () => this.deps.refunds.refundOrder(order, reason));
  }
}
