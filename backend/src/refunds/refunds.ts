// Piece 8 (refund half): exactly one refund per order, destination is
// always the source (wallet -> wallet; card/transfer -> back through the
// gateway). Intent-first: the refund record with deterministic
// idempotency keys is written BEFORE any ledger/gateway effect, so a
// crash at any step can be resumed safely — every step is idempotent
// and re-running converges to one completed refund, never two payouts.
import { ApiError, badRequest } from "../errors.ts";
import { Ledger, type Now } from "../ledger/ledger.ts";
import type { Order, OrderService } from "../orders/orders.ts";
import type { PaymentService } from "../payments/payments.ts";
import type { WalletService } from "../wallet/wallet.ts";

export type RefundStatus = "intent" | "initiated" | "completed" | "needs_review";
export type RefundDestination = "wallet" | "source_card" | "source_transfer";

export interface Refund {
  id: string;
  order_id: string;
  user_id: string;
  amount_kobo: number; // full order price back to source
  destination: RefundDestination;
  status: RefundStatus;
  reason: string;
  gateway_refund_reference: string | null;
  cashback_reversed_kobo: number;
  attempts: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

/** Test hook: throw after a named step to simulate a crash mid-refund. */
export type RefundFailpoint = (step: string, refund: Refund) => void;

export class RefundService {
  refunds = new Map<string, Refund>(); // by order_id — the unique constraint
  private ledger: Ledger;
  private orders: OrderService;
  private wallet: WalletService;
  private payments: PaymentService;
  private now: Now;
  private failpoint: RefundFailpoint | null;

  constructor(deps: {
    ledger: Ledger;
    orders: OrderService;
    wallet: WalletService;
    payments: PaymentService;
    now?: Now;
    failpoint?: RefundFailpoint;
  }) {
    this.ledger = deps.ledger;
    this.orders = deps.orders;
    this.wallet = deps.wallet;
    this.payments = deps.payments;
    this.now = deps.now ?? (() => new Date());
    this.failpoint = deps.failpoint ?? null;
  }

  forOrder(orderId: string): Refund | null {
    return this.refunds.get(orderId) ?? null;
  }

  /**
   * Refund an order, or resume/return the existing refund. Calling this
   * twice (retry, sweep + manual, crash resume) yields ONE refund.
   */
  async refundOrder(order: Order, reason: string): Promise<Refund> {
    let refund = this.refunds.get(order.id);
    if (!refund) {
      if (!order.paid_at) throw badRequest("ORDER_NOT_PAID");
      if (order.status === "refunded") throw badRequest("ORDER_ALREADY_REFUNDED");
      // 1) INTENT FIRST: record exists before any money moves.
      const at = this.now().toISOString();
      refund = {
        id: crypto.randomUUID(),
        order_id: order.id,
        user_id: order.user_id,
        amount_kobo: order.price_kobo,
        destination: order.payment_method === "wallet"
          ? "wallet"
          : order.payment_method === "card" ? "source_card" : "source_transfer",
        status: "intent",
        reason,
        gateway_refund_reference: null,
        cashback_reversed_kobo: 0,
        attempts: 0,
        created_at: at,
        updated_at: at,
        completed_at: null,
      };
      this.refunds.set(order.id, refund);
      this.failpoint?.("after_intent", refund);
    }
    if (refund.status === "completed") return refund;
    return this.execute(order, refund);
  }

  /** Resume every incomplete refund (startup / sweep). Crash recovery. */
  async resumePending(): Promise<Refund[]> {
    const done: Refund[] = [];
    for (const refund of [...this.refunds.values()]) {
      if (refund.status === "completed") continue;
      try {
        const order = this.orders.get(refund.order_id);
        done.push(await this.execute(order, refund));
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("SIMULATED_CRASH")) throw err;
        refund.status = "needs_review"; // retryable next sweep; keep going
        refund.updated_at = this.now().toISOString();
      }
    }
    return done;
  }

  private async execute(order: Order, refund: Refund): Promise<Refund> {
    refund.attempts += 1;
    refund.updated_at = this.now().toISOString();
    try {
      // 2) Order -> refund_initiated (from needs_review too, on resume).
      if (order.status !== "refund_initiated" && order.status !== "refunded") {
        this.orders.transition(order, "refund_initiated", refund.reason, { refund_id: refund.id });
      }
      refund.status = "initiated";
      this.failpoint?.("after_order_transition", refund);

      // 3) Liability: revenue reversal -> refunds payable. Idempotent key.
      await this.ledger.post({
        idempotency_key: `refund:${order.id}:liability`,
        reference_type: "refund",
        reference_id: refund.id,
        memo: `refund liability for order (${refund.reason})`,
        lines: [
          { account_id: this.ledger.system("platform_revenue").id, direction: "debit", amount_minor: refund.amount_kobo },
          { account_id: this.ledger.system("refunds_payable").id, direction: "credit", amount_minor: refund.amount_kobo },
        ],
      });
      this.failpoint?.("after_liability", refund);

      // 4) Reverse cashback if it was ever posted (delivered orders).
      refund.cashback_reversed_kobo = await this.wallet.reverseCashback(order);
      this.failpoint?.("after_cashback_reversal", refund);

      // 5) Payout to source.
      if (refund.destination === "wallet") {
        await this.ledger.post({
          idempotency_key: `refund:${order.id}:payout`,
          reference_type: "refund",
          reference_id: refund.id,
          memo: "refund payout to wallet",
          lines: [
            { account_id: this.ledger.system("refunds_payable").id, direction: "debit", amount_minor: refund.amount_kobo },
            { account_id: this.ledger.userWallet(order.user_id).id, direction: "credit", amount_minor: refund.amount_kobo },
          ],
        });
      } else {
        // Gateway refund first (idempotent by reference), then ledger.
        // Payout is from platform float: the gateway fee on the original
        // charge is our cost, the customer gets the full price back.
        const gatewayRefund = this.payments.gatewayRefund({
          refund_reference: `refund_${order.id}`,
          amount_kobo: refund.amount_kobo,
        });
        refund.gateway_refund_reference = gatewayRefund.refund_reference;
        this.failpoint?.("after_gateway_refund", refund);
        await this.ledger.post({
          idempotency_key: `refund:${order.id}:payout`,
          reference_type: "refund",
          reference_id: refund.id,
          memo: `refund payout to source (${refund.destination}) via gateway`,
          lines: [
            { account_id: this.ledger.system("refunds_payable").id, direction: "debit", amount_minor: refund.amount_kobo },
            { account_id: this.ledger.system("platform_float").id, direction: "credit", amount_minor: refund.amount_kobo },
          ],
        });
      }
      this.failpoint?.("after_payout", refund);

      // 6) Complete.
      refund.status = "completed";
      refund.completed_at = this.now().toISOString();
      refund.updated_at = refund.completed_at;
      if (order.status !== "refunded") {
        this.orders.transition(order, "refunded", refund.reason, { refund_id: refund.id });
      }
      return refund;
    } catch (err) {
      // Simulated crash (failpoint) must propagate untouched: state on
      // disk (intent + idempotent steps) is what resume relies on.
      if (err instanceof Error && err.message.startsWith("SIMULATED_CRASH")) throw err;
      if (err instanceof ApiError && err.code === "GATEWAY_REFUND_FAILED") {
        refund.status = "needs_review";
        refund.updated_at = this.now().toISOString();
        if (order.status === "refund_initiated") {
          this.orders.transition(order, "needs_review", "gateway_refund_failed", { refund_id: refund.id });
        }
        return refund;
      }
      throw err;
    }
  }
}

export function publicRefund(refund: Refund): object {
  return { ...refund };
}
