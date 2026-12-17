// Piece 10: admin board, float panel, daily 3-way reconciliation.
//
// Read-mostly over pieces 4-9 stores; the only writes are reconciliation
// run records and queued (stub) alerts. All endpoints are role-gated at
// the HTTP layer (admin/owner; support may read the order board).
//
// Reconciliation is "3-way": (1) orders, (2) payments, (3) provider /
// refunds / ledger effects. Scope is one WAT day: orders created that
// day, payments created that day, refunds created that day, ledger
// transactions posted that day. Every disagreement becomes a typed
// mismatch item — nothing is silently netted off. A clean day has
// mismatches: [] and balanced totals. Running it queues a Telegram
// stub alert when mismatches exist (dedupe per day+count).
import { badRequest, notFound } from "../errors.ts";
import { Ledger, type Now } from "../ledger/ledger.ts";
import { OrderService, type Order, type OrderStatus } from "../orders/orders.ts";
import type { PaymentService } from "../payments/payments.ts";
import type { RefundService } from "../refunds/refunds.ts";
import type { ProviderAdapter } from "../provider/provider.ts";
import type { RewardsService } from "../rewards/rewards.ts";
import { watDateString } from "../rewards/rewards.ts";
import type { FraudService } from "../fraud/fraud.ts";
import { AlertQueue } from "./alerts.ts";
import type { AuditLog } from "../audit.ts";

export interface AdminConfig {
  stuckAfterMinutes: number;  // processing/needs_review older than this = stuck
  floatLowHoursCover: number; // alert when estimated cover below this
}
export const DEFAULT_ADMIN_CONFIG: AdminConfig = {
  stuckAfterMinutes: 5,
  floatLowHoursCover: 24,
};

const ALL_STATUSES: OrderStatus[] = [
  "created", "awaiting_payment", "paid", "processing", "delivered",
  "failed", "refund_initiated", "refunded", "needs_review",
];

export type MismatchType =
  | "paid_order_without_paid_payment"
  | "payment_amount_mismatch"
  | "paid_payment_without_order_effect"
  | "paid_topup_without_wallet_credit"
  | "duplicate_paid_payments_for_order"
  | "delivered_without_provider_cost_ledger"
  | "provider_cost_ledger_without_delivery"
  | "delivered_without_cashback_ledger"
  | "cashback_ledger_without_delivery"
  | "refunded_order_without_completed_refund"
  | "completed_refund_without_ledger_payout"
  | "refund_amount_mismatch"
  | "ledger_unbalanced";

export interface MismatchItem {
  type: MismatchType;
  severity: "warning" | "critical";
  order_id: string | null;
  payment_reference: string | null;
  refund_id: string | null;
  expected_kobo: number | null;
  actual_kobo: number | null;
  detail: string;
}

export interface ReconciliationRun {
  id: string;
  date_wat: string;
  status: "clean" | "mismatches_found";
  totals: {
    orders_created: number;
    orders_delivered: number;
    delivered_gross_kobo: number;
    orders_paid_kobo: number;
    payments_paid_count: number;
    payments_paid_kobo: number;
    wallet_topups_paid_kobo: number;
    provider_cost_expected_kobo: number;
    provider_cost_ledger_kobo: number;
    refunds_completed_count: number;
    refunds_completed_kobo: number;
    cashback_ledger_kobo: number;
    gateway_fees_ledger_kobo: number;
    revenue_ledger_net_kobo: number;
    ledger_balanced: boolean;
  };
  mismatches: MismatchItem[];
  created_at: string;
  created_by: string | null;
}

export class AdminService {
  reconciliationRuns: ReconciliationRun[] = [];
  readonly config: AdminConfig;
  private ledger: Ledger;
  private orders: OrderService;
  private payments: PaymentService;
  private refunds: RefundService;
  private provider: ProviderAdapter;
  private rewards: RewardsService | null;
  private fraud: FraudService | null;
  private alerts: AlertQueue;
  private now: Now;
  private audit: AuditLog | null;

  constructor(deps: {
    ledger: Ledger;
    orders: OrderService;
    payments: PaymentService;
    refunds: RefundService;
    provider: ProviderAdapter;
    rewards?: RewardsService;
    fraud?: FraudService;
    alerts: AlertQueue;
    now?: Now;
    audit?: AuditLog;
    config?: Partial<AdminConfig>;
  }) {
    this.ledger = deps.ledger;
    this.orders = deps.orders;
    this.payments = deps.payments;
    this.refunds = deps.refunds;
    this.provider = deps.provider;
    this.rewards = deps.rewards ?? null;
    this.fraud = deps.fraud ?? null;
    this.alerts = deps.alerts;
    this.now = deps.now ?? (() => new Date());
    this.audit = deps.audit ?? null;
    this.config = { ...DEFAULT_ADMIN_CONFIG, ...(deps.config ?? {}) };
  }

  private stuckOrders(at: Date): Order[] {
    const cutoff = at.getTime() - this.config.stuckAfterMinutes * 60_000;
    return [...this.orders.orders.values()]
      .filter((o) =>
        (o.status === "processing" || o.status === "needs_review")
        && new Date(o.updated_at).getTime() <= cutoff)
      .sort((a, b) => a.updated_at.localeCompare(b.updated_at));
  }

  /** Order board: counts by state, stuck list, today's headline numbers. */
  orderBoard(): object {
    const at = this.now();
    const today = watDateString(at);
    const counts = Object.fromEntries(ALL_STATUSES.map((s) => [s, 0])) as Record<OrderStatus, number>;
    let todayDelivered = 0;
    let todayDeliveredGrossKobo = 0;
    let todayCreated = 0;
    for (const o of this.orders.orders.values()) {
      counts[o.status] += 1;
      if (watDateString(new Date(o.created_at)) === today) todayCreated += 1;
      if (o.delivered_at && watDateString(new Date(o.delivered_at)) === today
        && o.status === "delivered") {
        todayDelivered += 1;
        todayDeliveredGrossKobo += o.price_kobo;
      }
    }
    const stuck = this.stuckOrders(at);
    return {
      generated_at: at.toISOString(),
      date_wat: today,
      counts_by_status: counts,
      total_orders: this.orders.orders.size,
      today: {
        created: todayCreated,
        delivered: todayDelivered,
        delivered_gross_kobo: todayDeliveredGrossKobo,
      },
      stuck_after_minutes: this.config.stuckAfterMinutes,
      stuck: stuck.map((o) => ({
        order_id: o.id,
        user_id: o.user_id,
        status: o.status,
        plan_id: o.plan_id,
        network: o.network,
        recipient_phone: o.recipient_phone,
        price_kobo: o.price_kobo,
        payment_method: o.payment_method,
        needs_review_reason: o.needs_review_reason,
        ambiguous_since: o.ambiguous_since,
        auto_refund_flag: o.auto_refund_flag,
        updated_at: o.updated_at,
        stuck_for_minutes: Math.floor((at.getTime() - new Date(o.updated_at).getTime()) / 60_000),
      })),
      needs_review_count: counts.needs_review,
      fraud: this.fraud
        ? {
            pending_review_cases: this.fraud.listCases("pending").length,
            active_holds: this.fraud.holds.filter((h) => h.status === "active").length,
            open_chargebacks: this.fraud.chargebacks.filter((c) => c.status === "open").length,
          }
        : null,
    };
  }

  /** Ledger debit total for a system account since a timestamp. */
  private ledgerDebitsSince(accountId: string, sinceMs: number): number {
    let total = 0;
    for (const tx of this.ledger.transactions) {
      if (new Date(tx.created_at).getTime() < sinceMs) continue;
      for (const line of tx.lines) {
        if (line.account_id !== accountId) continue;
        total += line.direction === "debit" ? line.amount_minor : -line.amount_minor;
      }
    }
    return total;
  }

  /**
   * Float panel ("big pocket"): provider balance is the spendable
   * float; ledger float/clearing/refunds-payable are the accounting
   * view. Hours-of-cover estimate = provider balance / average hourly
   * provider spend over the trailing 24h; null when there is no recent
   * spend to estimate from (never a fake infinity).
   */
  async floatPanel(): Promise<object> {
    const at = this.now();
    const providerBalance = await this.provider.balance();
    const startOfTodayWatMs = (() => {
      const wat = new Date(at.getTime() + 60 * 60_000);
      wat.setUTCHours(0, 0, 0, 0);
      return wat.getTime() - 60 * 60_000;
    })();
    const providerCostAccount = this.ledger.system("provider_cost").id;
    const todaySpendKobo = this.ledgerDebitsSince(providerCostAccount, startOfTodayWatMs);
    const trailing24hSpendKobo = this.ledgerDebitsSince(
      providerCostAccount, at.getTime() - 24 * 60 * 60_000,
    );
    const hourlySpendKobo = trailing24hSpendKobo / 24;
    const hoursCover = hourlySpendKobo > 0
      ? Math.floor((providerBalance.balance_kobo / hourlySpendKobo) * 10) / 10
      : null;
    return {
      generated_at: at.toISOString(),
      provider_balance_kobo: providerBalance.balance_kobo,
      provider_currency: providerBalance.currency,
      ledger_platform_float_kobo: this.ledger.balance(this.ledger.system("platform_float").id),
      gateway_clearing_kobo: this.ledger.balance(this.ledger.system("gateway_clearing").id),
      refunds_payable_kobo: this.ledger.balance(this.ledger.system("refunds_payable").id),
      owner_funding_kobo: this.ledger.balance(this.ledger.system("owner_funding").id),
      today_provider_spend_kobo: todaySpendKobo,
      trailing_24h_provider_spend_kobo: trailing24hSpendKobo,
      estimated_hours_cover: hoursCover,
      low_float: hoursCover !== null && hoursCover < this.config.floatLowHoursCover,
      float_low_hours_threshold: this.config.floatLowHoursCover,
      rewards_cap: this.rewards ? this.rewards.capStatus(at) : null,
      note: "Provider balance is spendable float (mock in test mode). Ledger float may be negative until owner funding is posted; that is a reconciliation alarm, not a customer blocker.",
    };
  }

  /**
   * Evaluate alert conditions and queue Telegram STUB alerts:
   * stuck orders, needs_review pile-up, low float, pending fraud
   * reviews / active holds. Deduped so repeated runs do not spam.
   */
  async evaluateAlerts(): Promise<{ queued: number; deduplicated: number; alerts: object[] }> {
    const at = this.now();
    const results: Array<{ alert: object; deduplicated: boolean }> = [];
    const push = (r: { alert: object; deduplicated: boolean }) => results.push(r);
    const stuck = this.stuckOrders(at);
    if (stuck.length > 0) {
      push(this.alerts.enqueue({
        kind: "stuck_orders", severity: "critical",
        message: `${stuck.length} order(s) stuck in processing/needs_review for over ${this.config.stuckAfterMinutes} minutes.`,
        payload: { order_ids: stuck.map((o) => o.id) },
        dedupe_key: `stuck:${stuck.map((o) => o.id).sort().join(",")}`,
      }));
    }
    const panel = await this.floatPanel() as { low_float: boolean; estimated_hours_cover: number | null; provider_balance_kobo: number };
    if (panel.low_float) {
      push(this.alerts.enqueue({
        kind: "low_float", severity: "critical",
        message: `Provider float low: ~${panel.estimated_hours_cover} hours of cover left. Top up the big pocket.`,
        payload: { provider_balance_kobo: panel.provider_balance_kobo, estimated_hours_cover: panel.estimated_hours_cover },
        dedupe_key: `low_float:${watDateString(at)}`,
      }));
    }
    if (this.fraud) {
      const pending = this.fraud.listCases("pending");
      if (pending.length > 0) {
        push(this.alerts.enqueue({
          kind: "fraud_review_pending", severity: "warning",
          message: `${pending.length} fraud review case(s) waiting for a decision.`,
          payload: { case_ids: pending.map((c) => c.id) },
          dedupe_key: `fraud_pending:${pending.map((c) => c.id).sort().join(",")}`,
        }));
      }
    }
    return {
      queued: results.filter((r) => !r.deduplicated).length,
      deduplicated: results.filter((r) => r.deduplicated).length,
      alerts: results.map((r) => r.alert),
    };
  }

  /**
   * Daily 3-way reconciliation for one WAT date (default today).
   * Stores the run, queues a stub alert on mismatches, returns it.
   */
  runReconciliation(dateWat?: string, actorUserId: string | null = null): ReconciliationRun {
    const date = dateWat ?? watDateString(this.now());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw badRequest("DATE_INVALID");
    const onDate = (iso: string | null) =>
      iso !== null && watDateString(new Date(iso)) === date;

    const dayOrders = [...this.orders.orders.values()].filter((o) => onDate(o.created_at));
    const dayPayments = [...this.payments.payments.values()].filter((p) => onDate(p.created_at));
    const dayRefunds = [...this.refunds.refunds.values()].filter((r) => onDate(r.created_at));
    const dayLedger = this.ledger.transactions.filter((tx) => onDate(tx.created_at));
    const ledgerKeys = new Set(this.ledger.transactions.map((tx) => tx.idempotency_key));

    const mismatches: MismatchItem[] = [];
    const add = (item: MismatchItem) => mismatches.push(item);

    // (1) orders vs (2) payments
    for (const order of dayOrders) {
      const orderPayments = [...this.payments.payments.values()]
        .filter((p) => p.order_id === order.id);
      const paidPayments = orderPayments.filter((p) => p.status === "paid");
      if (paidPayments.length > 1) {
        add({
          type: "duplicate_paid_payments_for_order", severity: "critical",
          order_id: order.id, payment_reference: paidPayments[1].reference,
          refund_id: null, expected_kobo: order.price_kobo,
          actual_kobo: paidPayments.reduce((s, p) => s + p.amount_kobo, 0),
          detail: `${paidPayments.length} paid payments for one order`,
        });
      }
      const wasPaid = order.paid_at !== null;
      if (wasPaid && order.payment_method !== "wallet") {
        if (paidPayments.length === 0) {
          add({
            type: "paid_order_without_paid_payment", severity: "critical",
            order_id: order.id, payment_reference: order.payment_reference,
            refund_id: null, expected_kobo: order.price_kobo, actual_kobo: 0,
            detail: `order paid via ${order.payment_method} but no paid payment record`,
          });
        } else if (paidPayments[0].amount_kobo !== order.price_kobo) {
          add({
            type: "payment_amount_mismatch", severity: "critical",
            order_id: order.id, payment_reference: paidPayments[0].reference,
            refund_id: null, expected_kobo: order.price_kobo,
            actual_kobo: paidPayments[0].amount_kobo,
            detail: "paid payment amount differs from order price snapshot",
          });
        }
      }
      // (1) orders vs (3) provider/ledger effects
      const delivered = order.delivered_at !== null;
      const hasProviderCost = ledgerKeys.has(`order:${order.id}:provider_cost`);
      if (delivered && !hasProviderCost) {
        add({
          type: "delivered_without_provider_cost_ledger", severity: "critical",
          order_id: order.id, payment_reference: null, refund_id: null,
          expected_kobo: order.provider_cost_kobo, actual_kobo: 0,
          detail: "delivered order has no provider-cost ledger posting",
        });
      }
      if (!delivered && hasProviderCost) {
        add({
          type: "provider_cost_ledger_without_delivery", severity: "critical",
          order_id: order.id, payment_reference: null, refund_id: null,
          expected_kobo: 0, actual_kobo: order.provider_cost_kobo,
          detail: "provider cost posted for an order that never delivered",
        });
      }
      const hasCashback = ledgerKeys.has(`cashback:${order.id}`);
      if (delivered && order.cashback_kobo > 0 && order.status === "delivered" && !hasCashback) {
        add({
          type: "delivered_without_cashback_ledger", severity: "warning",
          order_id: order.id, payment_reference: null, refund_id: null,
          expected_kobo: order.cashback_kobo, actual_kobo: 0,
          detail: "delivered order missing its cashback posting (Glo is 0 by design)",
        });
      }
      if (!delivered && hasCashback) {
        add({
          type: "cashback_ledger_without_delivery", severity: "critical",
          order_id: order.id, payment_reference: null, refund_id: null,
          expected_kobo: 0, actual_kobo: order.cashback_kobo,
          detail: "cashback posted before/without delivery",
        });
      }
      if (order.status === "refunded") {
        const refund = this.refunds.forOrder(order.id);
        if (!refund || refund.status !== "completed") {
          add({
            type: "refunded_order_without_completed_refund", severity: "critical",
            order_id: order.id, payment_reference: null,
            refund_id: refund?.id ?? null,
            expected_kobo: order.price_kobo, actual_kobo: refund?.amount_kobo ?? 0,
            detail: "order is refunded but no completed refund record",
          });
        }
      }
    }

    // (2) payments vs (1)/(3): paid money must have landed somewhere
    for (const payment of dayPayments) {
      if (payment.status !== "paid") continue;
      if (payment.purpose === "order") {
        const order = payment.order_id ? this.orders.orders.get(payment.order_id) : undefined;
        if (!order || !order.paid_at || !payment.effects_applied) {
          add({
            type: "paid_payment_without_order_effect", severity: "critical",
            order_id: payment.order_id, payment_reference: payment.reference,
            refund_id: null, expected_kobo: payment.amount_kobo, actual_kobo: 0,
            detail: "gateway payment paid but order/ledger effects not applied",
          });
        }
      } else if (!ledgerKeys.has(`wallet_topup:${payment.reference}`)) {
        add({
          type: "paid_topup_without_wallet_credit", severity: "critical",
          order_id: null, payment_reference: payment.reference, refund_id: null,
          expected_kobo: payment.amount_kobo, actual_kobo: 0,
          detail: "wallet top-up paid but no wallet credit in ledger",
        });
      }
    }

    // (3) refunds vs ledger
    for (const refund of dayRefunds) {
      const order = this.orders.orders.get(refund.order_id);
      if (order && refund.amount_kobo !== order.price_kobo) {
        add({
          type: "refund_amount_mismatch", severity: "critical",
          order_id: refund.order_id, payment_reference: null, refund_id: refund.id,
          expected_kobo: order.price_kobo, actual_kobo: refund.amount_kobo,
          detail: "refund amount differs from full order price",
        });
      }
      if (refund.status === "completed" && !ledgerKeys.has(`refund:${refund.order_id}:payout`)) {
        add({
          type: "completed_refund_without_ledger_payout", severity: "critical",
          order_id: refund.order_id, payment_reference: null, refund_id: refund.id,
          expected_kobo: refund.amount_kobo, actual_kobo: 0,
          detail: "refund marked completed with no payout ledger posting",
        });
      }
    }

    // Ledger integrity (global trial balance, both currencies)
    const trial = this.ledger.trialBalance();
    if (!trial.NGN.balanced || !trial.COINS.balanced) {
      add({
        type: "ledger_unbalanced", severity: "critical",
        order_id: null, payment_reference: null, refund_id: null,
        expected_kobo: trial.NGN.credits, actual_kobo: trial.NGN.debits,
        detail: `trial balance unbalanced: NGN ${trial.NGN.debits}/${trial.NGN.credits}, COINS ${trial.COINS.debits}/${trial.COINS.credits}`,
      });
    }

    const sumLedgerDay = (accountKind: "provider_cost" | "cashback_expense" | "gateway_fees" | "platform_revenue") => {
      const accountId = this.ledger.system(accountKind).id;
      let total = 0;
      for (const tx of dayLedger) {
        for (const line of tx.lines) {
          if (line.account_id !== accountId) continue;
          // Revenue is credit-normal; expenses debit-normal. Report the
          // normal-direction net for both.
          const normal = accountKind === "platform_revenue" ? "credit" : "debit";
          total += line.direction === normal ? line.amount_minor : -line.amount_minor;
        }
      }
      return total;
    };

    const run: ReconciliationRun = {
      id: crypto.randomUUID(),
      date_wat: date,
      status: mismatches.length === 0 ? "clean" : "mismatches_found",
      totals: {
        orders_created: dayOrders.length,
        orders_delivered: dayOrders.filter((o) => o.status === "delivered").length,
        delivered_gross_kobo: dayOrders
          .filter((o) => o.status === "delivered")
          .reduce((s, o) => s + o.price_kobo, 0),
        orders_paid_kobo: dayOrders
          .filter((o) => o.paid_at !== null)
          .reduce((s, o) => s + o.price_kobo, 0),
        payments_paid_count: dayPayments.filter((p) => p.status === "paid").length,
        payments_paid_kobo: dayPayments
          .filter((p) => p.status === "paid")
          .reduce((s, p) => s + p.amount_kobo, 0),
        wallet_topups_paid_kobo: dayPayments
          .filter((p) => p.status === "paid" && p.purpose === "wallet_topup")
          .reduce((s, p) => s + p.amount_kobo, 0),
        provider_cost_expected_kobo: dayOrders
          .filter((o) => o.delivered_at !== null)
          .reduce((s, o) => s + o.provider_cost_kobo, 0),
        provider_cost_ledger_kobo: sumLedgerDay("provider_cost"),
        refunds_completed_count: dayRefunds.filter((r) => r.status === "completed").length,
        refunds_completed_kobo: dayRefunds
          .filter((r) => r.status === "completed")
          .reduce((s, r) => s + r.amount_kobo, 0),
        cashback_ledger_kobo: sumLedgerDay("cashback_expense"),
        gateway_fees_ledger_kobo: sumLedgerDay("gateway_fees"),
        revenue_ledger_net_kobo: sumLedgerDay("platform_revenue"),
        ledger_balanced: trial.NGN.balanced && trial.COINS.balanced,
      },
      mismatches,
      created_at: this.now().toISOString(),
      created_by: actorUserId,
    };
    this.reconciliationRuns.push(run);
    this.audit?.log(actorUserId, "admin.reconciliation_run", {
      run_id: run.id, date_wat: date, mismatches: mismatches.length,
    });
    if (mismatches.length > 0) {
      this.alerts.enqueue({
        kind: "reconciliation_mismatch", severity: "critical",
        message: `Reconciliation for ${date} found ${mismatches.length} mismatch(es): ${[...new Set(mismatches.map((m) => m.type))].join(", ")}.`,
        payload: { run_id: run.id, date_wat: date, mismatch_types: mismatches.map((m) => m.type) },
        dedupe_key: `recon:${date}:${mismatches.length}:${mismatches.map((m) => m.type).join(",")}`,
      });
    }
    return run;
  }

  latestReconciliation(): ReconciliationRun | null {
    return this.reconciliationRuns.at(-1) ?? null;
  }
  getReconciliation(runId: string): ReconciliationRun {
    const run = this.reconciliationRuns.find((r) => r.id === runId);
    if (!run) throw notFound();
    return run;
  }
}

export function publicReconciliation(run: ReconciliationRun): object {
  return { ...run };
}
