// Piece 11: fraud controls — velocity limits, new-account limits,
// chargeback holds, and a human review queue.
//
// Velocity is evaluated BEFORE an order is created (checkout hook in
// src/checkout/service.ts): a review/block decision means no order, no
// payment, no wallet debit — there is nothing to unwind. Counts come
// from the orders store (attempts that never became orders do not
// inflate velocity; rejected-review cooldowns handle repeat abuse).
//
// Scopes, all configurable (defaults are starting points for Ahmed to
// tune, not settled product decisions):
//   * account:   orders/hour, orders/day, spend/day, single-order max
//   * recipient: orders/day to one number from this account, and from
//                all accounts (SIM-farm / reseller signal)
//   * device:    orders/day and distinct accounts/day per device_id
//                (client-sent fingerprint id; absent device_id skips
//                device checks — IP is not trusted behind proxies)
// New accounts (age < newAccountHours) get the lower limit set.
// Exceeding a soft limit -> "review" (queued for a human); exceeding
// hardMultiplier x the soft limit -> "block". Either way a review
// case is queued (deduplicated per open user+recipient+amount).
//
// Review queue actions (admin/owner, audited):
//   approve -> one-time bypass allowance for that user+recipient up to
//              the case amount, expiring in bypassTtlMinutes; the
//              customer retries checkout (same idempotency key is fine,
//              no order was created) and it goes through once.
//   reject  -> no bypass; same user+recipient is blocked for
//              rejectCooldownHours, then normal limits apply again.
//   hold    -> account hold: wallet spend, wallet top-up, check-in and
//              coin redemption freeze, and new orders block, until an
//              admin releases it. Refunds TO the wallet still land
//              (it is the customer's money); they just cannot spend it.
//
// Chargebacks: recording one (admin endpoint; real gateway chargeback
// webhooks are a later, live-keys piece) immediately places a
// chargeback hold with the same freeze. The hold is released manually
// after review — never automatically.
import { ApiError, badRequest, notFound } from "../errors.ts";
import type { Now } from "../ledger/ledger.ts";
import type { OrderService } from "../orders/orders.ts";
import type { AuditLog } from "../audit.ts";
import { normalizePhone } from "../phone.ts";

export interface FraudConfig {
  newAccountHours: number;
  accountOrdersPerHour: number;
  accountOrdersPerDay: number;
  accountSpendPerDayKobo: number;
  accountSingleOrderMaxKobo: number;
  newAccountOrdersPerHour: number;
  newAccountOrdersPerDay: number;
  newAccountSpendPerDayKobo: number;
  newAccountSingleOrderMaxKobo: number;
  recipientOrdersPerDayPerAccount: number;
  recipientOrdersPerDayAllAccounts: number;
  deviceOrdersPerDay: number;
  deviceAccountsPerDay: number;
  hardMultiplier: number;       // >= multiplier x soft limit -> block
  bypassTtlMinutes: number;
  rejectCooldownHours: number;
}
export const DEFAULT_FRAUD_CONFIG: FraudConfig = {
  newAccountHours: 72,
  accountOrdersPerHour: 20,
  accountOrdersPerDay: 50,
  accountSpendPerDayKobo: 200_000_00,
  accountSingleOrderMaxKobo: 50_000_00,
  newAccountOrdersPerHour: 5,
  newAccountOrdersPerDay: 10,
  newAccountSpendPerDayKobo: 50_000_00,
  newAccountSingleOrderMaxKobo: 20_000_00,
  recipientOrdersPerDayPerAccount: 5,
  recipientOrdersPerDayAllAccounts: 10,
  deviceOrdersPerDay: 30,
  deviceAccountsPerDay: 5,
  hardMultiplier: 2,
  bypassTtlMinutes: 60,
  rejectCooldownHours: 24,
};

export type FraudDecisionKind = "allow" | "review" | "block";
export interface FraudReason {
  code: string;
  scope: "account" | "recipient" | "device" | "hold" | "cooldown";
  limit: number;
  observed: number; // including the attempted order
  window: string;
  hard: boolean;
}
export interface FraudCheckInput {
  user_id: string;
  account_created_at?: string | null; // null/unknown = treat as established
  recipient_phone: string;
  amount_kobo: number;
  device_id?: string | null;
  payment_method?: string;
  plan_id?: string;
}
export interface FraudDecision {
  decision: FraudDecisionKind;
  reasons: FraudReason[];
  new_account: boolean;
  case_id: string | null;
  bypass_allowance_id: string | null;
}

export interface ReviewCase {
  id: string;
  user_id: string;
  recipient_phone: string;
  amount_kobo: number;
  plan_id: string | null;
  payment_method: string | null;
  device_id: string | null;
  decision: "review" | "block";
  reasons: FraudReason[];
  status: "pending" | "approved" | "rejected" | "held";
  created_at: string;
  decided_at: string | null;
  decided_by: string | null;
  decision_reason: string | null;
  history: Array<{ at: string; actor: string | null; action: string; detail: string }>;
}
export interface AccountHold {
  id: string;
  user_id: string;
  kind: "chargeback" | "manual" | "review";
  reason: string;
  status: "active" | "released";
  chargeback_id: string | null;
  created_at: string;
  created_by: string | null;
  released_at: string | null;
  released_by: string | null;
  release_reason: string | null;
}
export interface Chargeback {
  id: string;
  user_id: string;
  order_id: string | null;
  payment_reference: string | null;
  amount_kobo: number;
  reason: string;
  status: "open" | "resolved";
  hold_id: string;
  created_at: string;
  recorded_by: string | null;
}
interface BypassAllowance {
  id: string;
  user_id: string;
  recipient_phone: string;
  max_amount_kobo: number;
  expires_at: string;
  used_at: string | null;
  case_id: string;
}
interface RejectCooldown {
  user_id: string;
  recipient_phone: string;
  until: string;
  case_id: string;
}

export class FraudService {
  cases: ReviewCase[] = [];
  holds: AccountHold[] = [];
  chargebacks: Chargeback[] = [];
  readonly config: FraudConfig;
  private allowances: BypassAllowance[] = [];
  private cooldowns: RejectCooldown[] = [];
  private orders: OrderService;
  private now: Now;
  private audit: AuditLog | null;
  private getAccountCreatedAt: (userId: string) => string | null;
  private userExists: ((userId: string) => boolean) | null;

  constructor(deps: {
    orders: OrderService;
    now?: Now;
    audit?: AuditLog;
    config?: Partial<FraudConfig>;
    getAccountCreatedAt?: (userId: string) => string | null;
    userExists?: (userId: string) => boolean;
  }) {
    this.orders = deps.orders;
    this.now = deps.now ?? (() => new Date());
    this.audit = deps.audit ?? null;
    this.config = { ...DEFAULT_FRAUD_CONFIG, ...(deps.config ?? {}) };
    this.getAccountCreatedAt = deps.getAccountCreatedAt ?? (() => null);
    this.userExists = deps.userExists ?? null;
  }

  isNewAccount(userId: string, accountCreatedAt?: string | null): boolean {
    const created = accountCreatedAt ?? this.getAccountCreatedAt(userId);
    if (!created) return false; // unknown age (tests/fake users): established limits
    const ageMs = this.now().getTime() - new Date(created).getTime();
    return ageMs < this.config.newAccountHours * 60 * 60_000;
  }

  activeHold(userId: string): AccountHold | null {
    return this.holds.find((h) => h.user_id === userId && h.status === "active") ?? null;
  }
  activeHolds(userId: string): AccountHold[] {
    return this.holds.filter((h) => h.user_id === userId && h.status === "active");
  }
  /** Freeze check used by rewards + checkout (wallet/rewards freeze). */
  isFrozen(userId: string): boolean {
    return this.activeHold(userId) !== null;
  }

  /**
   * Evaluate velocity for a would-be order. Pure apart from optionally
   * queueing a review case and consuming a bypass allowance; pass
   * { dryRun: true } for an admin pre-check with no side effects, and
   * { consumeBypass: false } from checkout (consume after the order
   * actually exists, so a failed order does not burn the approval).
   */
  check(
    input: FraudCheckInput,
    opts: { dryRun?: boolean; consumeBypass?: boolean } = {},
  ): FraudDecision {
    const recipient = normalizePhone(input.recipient_phone) ?? input.recipient_phone;
    const newAccount = this.isNewAccount(input.user_id, input.account_created_at);
    const cfg = this.config;
    const limits = newAccount
      ? {
          perHour: cfg.newAccountOrdersPerHour,
          perDay: cfg.newAccountOrdersPerDay,
          spendPerDay: cfg.newAccountSpendPerDayKobo,
          singleMax: cfg.newAccountSingleOrderMaxKobo,
        }
      : {
          perHour: cfg.accountOrdersPerHour,
          perDay: cfg.accountOrdersPerDay,
          spendPerDay: cfg.accountSpendPerDayKobo,
          singleMax: cfg.accountSingleOrderMaxKobo,
        };

    // Approved bypass: one order, this user+recipient, up to the amount.
    const allowance = this.allowances.find((a) =>
      a.user_id === input.user_id
      && a.recipient_phone === recipient
      && !a.used_at
      && new Date(a.expires_at).getTime() > this.now().getTime()
      && input.amount_kobo <= a.max_amount_kobo);
    const hold = this.activeHold(input.user_id);
    if (allowance && !hold) {
      if (!opts.dryRun && opts.consumeBypass !== false) {
        allowance.used_at = this.now().toISOString();
      }
      return {
        decision: "allow", reasons: [], new_account: newAccount,
        case_id: allowance.case_id, bypass_allowance_id: allowance.id,
      };
    }

    const reasons: FraudReason[] = [];
    const add = (
      code: string, scope: FraudReason["scope"], limit: number,
      observed: number, window: string,
    ) => {
      if (observed > limit) {
        reasons.push({
          code, scope, limit, observed, window,
          hard: observed >= limit * cfg.hardMultiplier,
        });
      }
    };

    if (hold) {
      reasons.push({
        code: hold.kind === "chargeback" ? "CHARGEBACK_HOLD" : "ACCOUNT_ON_HOLD",
        scope: "hold", limit: 0, observed: 1, window: "until_released", hard: true,
      });
    }
    const cooldown = this.cooldowns.find((c) =>
      c.user_id === input.user_id && c.recipient_phone === recipient
      && new Date(c.until).getTime() > this.now().getTime());
    if (cooldown) {
      reasons.push({
        code: "REVIEW_REJECTED_COOLDOWN", scope: "cooldown",
        limit: 0, observed: 1, window: `${cfg.rejectCooldownHours}h`, hard: true,
      });
    }

    const nowMs = this.now().getTime();
    const hourAgo = nowMs - 60 * 60_000;
    const dayAgo = nowMs - 24 * 60 * 60_000;
    let acctHour = 0;
    let acctDay = 0;
    let acctSpendDay = 0;
    let recipAcctDay = 0;
    let recipAllDay = 0;
    let deviceDay = 0;
    const deviceAccounts = new Set<string>();
    for (const o of this.orders.orders.values()) {
      const createdMs = new Date(o.created_at).getTime();
      if (createdMs < dayAgo) continue;
      if (o.user_id === input.user_id) {
        acctDay += 1;
        acctSpendDay += o.price_kobo;
        if (createdMs >= hourAgo) acctHour += 1;
        if (o.recipient_phone === recipient) recipAcctDay += 1;
      }
      if (o.recipient_phone === recipient) recipAllDay += 1;
      if (input.device_id && o.device_id === input.device_id) {
        deviceDay += 1;
        deviceAccounts.add(o.user_id);
      }
    }
    add("ACCOUNT_ORDERS_PER_HOUR", "account", limits.perHour, acctHour + 1, "1h");
    add("ACCOUNT_ORDERS_PER_DAY", "account", limits.perDay, acctDay + 1, "24h");
    add("ACCOUNT_SPEND_PER_DAY", "account", limits.spendPerDay, acctSpendDay + input.amount_kobo, "24h");
    add("SINGLE_ORDER_MAX", "account", limits.singleMax, input.amount_kobo, "single");
    add("RECIPIENT_ORDERS_PER_DAY_ACCOUNT", "recipient",
      cfg.recipientOrdersPerDayPerAccount, recipAcctDay + 1, "24h");
    add("RECIPIENT_ORDERS_PER_DAY_ALL", "recipient",
      cfg.recipientOrdersPerDayAllAccounts, recipAllDay + 1, "24h");
    if (input.device_id) {
      add("DEVICE_ORDERS_PER_DAY", "device", cfg.deviceOrdersPerDay, deviceDay + 1, "24h");
      const accountsWithThis = deviceAccounts.has(input.user_id)
        ? deviceAccounts.size
        : deviceAccounts.size + 1;
      add("DEVICE_ACCOUNTS_PER_DAY", "device", cfg.deviceAccountsPerDay, accountsWithThis, "24h");
    }

    if (reasons.length === 0) {
      return {
        decision: "allow", reasons, new_account: newAccount,
        case_id: null, bypass_allowance_id: null,
      };
    }
    const decision: "review" | "block" = reasons.some((r) => r.hard) ? "block" : "review";
    let caseId: string | null = null;
    if (!opts.dryRun) {
      caseId = this.queueCase(input, recipient, decision, reasons).id;
    }
    return {
      decision, reasons, new_account: newAccount,
      case_id: caseId, bypass_allowance_id: null,
    };
  }

  /** Mark a bypass allowance used (checkout, after the order exists). */
  consumeAllowance(allowanceId: string): void {
    const allowance = this.allowances.find((a) => a.id === allowanceId);
    if (allowance && !allowance.used_at) allowance.used_at = this.now().toISOString();
  }

  private queueCase(
    input: FraudCheckInput, recipient: string,
    decision: "review" | "block", reasons: FraudReason[],
  ): ReviewCase {
    // Dedupe: one open case per user+recipient+amount, refreshed reasons.
    const open = this.cases.find((c) =>
      c.status === "pending" && c.user_id === input.user_id
      && c.recipient_phone === recipient && c.amount_kobo === input.amount_kobo);
    if (open) {
      open.reasons = reasons;
      open.decision = decision;
      open.history.push({
        at: this.now().toISOString(), actor: null,
        action: "attempt_blocked_again", detail: reasons.map((r) => r.code).join(","),
      });
      return open;
    }
    const reviewCase: ReviewCase = {
      id: crypto.randomUUID(),
      user_id: input.user_id,
      recipient_phone: recipient,
      amount_kobo: input.amount_kobo,
      plan_id: input.plan_id ?? null,
      payment_method: input.payment_method ?? null,
      device_id: input.device_id ?? null,
      decision,
      reasons,
      status: "pending",
      created_at: this.now().toISOString(),
      decided_at: null,
      decided_by: null,
      decision_reason: null,
      history: [{
        at: this.now().toISOString(), actor: null,
        action: "queued", detail: reasons.map((r) => r.code).join(","),
      }],
    };
    this.cases.push(reviewCase);
    this.audit?.log(input.user_id, "fraud.case_queued", {
      case_id: reviewCase.id, decision, reasons: reasons.map((r) => r.code),
    });
    return reviewCase;
  }

  listCases(status?: string): ReviewCase[] {
    return this.cases
      .filter((c) => !status || c.status === status)
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
  getCase(caseId: string): ReviewCase {
    const found = this.cases.find((c) => c.id === caseId);
    if (!found) throw notFound();
    return found;
  }

  /** Approve / reject / hold a pending case. Admin-gated at HTTP layer. */
  decideCase(
    caseId: string,
    action: "approve" | "reject" | "hold",
    actorUserId: string,
    reason = "",
  ): ReviewCase {
    const reviewCase = this.getCase(caseId);
    if (reviewCase.status !== "pending") {
      throw new ApiError(409, "CASE_ALREADY_DECIDED", "error.invalid_transition");
    }
    const at = this.now().toISOString();
    reviewCase.decided_at = at;
    reviewCase.decided_by = actorUserId;
    reviewCase.decision_reason = reason || null;
    if (action === "approve") {
      reviewCase.status = "approved";
      this.allowances.push({
        id: crypto.randomUUID(),
        user_id: reviewCase.user_id,
        recipient_phone: reviewCase.recipient_phone,
        max_amount_kobo: reviewCase.amount_kobo,
        expires_at: new Date(
          this.now().getTime() + this.config.bypassTtlMinutes * 60_000,
        ).toISOString(),
        used_at: null,
        case_id: reviewCase.id,
      });
    } else if (action === "reject") {
      reviewCase.status = "rejected";
      this.cooldowns.push({
        user_id: reviewCase.user_id,
        recipient_phone: reviewCase.recipient_phone,
        until: new Date(
          this.now().getTime() + this.config.rejectCooldownHours * 60 * 60_000,
        ).toISOString(),
        case_id: reviewCase.id,
      });
    } else {
      reviewCase.status = "held";
      this.placeHold({
        user_id: reviewCase.user_id, kind: "review",
        reason: reason || `fraud review case ${reviewCase.id}`,
        actor_user_id: actorUserId,
      });
    }
    reviewCase.history.push({ at, actor: actorUserId, action, detail: reason });
    this.audit?.log(actorUserId, `fraud.case_${action}`, {
      case_id: reviewCase.id, user_id: reviewCase.user_id, reason,
    });
    return reviewCase;
  }

  placeHold(input: {
    user_id: string;
    kind: AccountHold["kind"];
    reason: string;
    actor_user_id?: string | null;
    chargeback_id?: string | null;
  }): AccountHold {
    if (!input.user_id) throw badRequest("USER_REQUIRED");
    if (this.userExists && !this.userExists(input.user_id)) throw badRequest("USER_NOT_FOUND");
    // Kind separation: a manual/review hold never satisfies a chargeback
    // hold (releasing one must not unfreeze/unresolve the other).
    const existing = this.holds.find((h) =>
      h.user_id === input.user_id && h.status === "active" && h.kind === input.kind
      && (input.kind !== "chargeback" || h.chargeback_id === (input.chargeback_id ?? null)));
    if (existing) return existing;
    const hold: AccountHold = {
      id: crypto.randomUUID(),
      user_id: input.user_id,
      kind: input.kind,
      reason: input.reason,
      status: "active",
      chargeback_id: input.chargeback_id ?? null,
      created_at: this.now().toISOString(),
      created_by: input.actor_user_id ?? null,
      released_at: null,
      released_by: null,
      release_reason: null,
    };
    this.holds.push(hold);
    this.audit?.log(input.actor_user_id ?? null, "fraud.hold_placed", {
      hold_id: hold.id, user_id: hold.user_id, kind: hold.kind, reason: hold.reason,
    });
    return hold;
  }

  releaseHold(holdId: string, actorUserId: string, reason = ""): AccountHold {
    const hold = this.holds.find((h) => h.id === holdId);
    if (!hold) throw notFound();
    if (hold.status !== "active") {
      throw new ApiError(409, "HOLD_ALREADY_RELEASED", "error.invalid_transition");
    }
    hold.status = "released";
    hold.released_at = this.now().toISOString();
    hold.released_by = actorUserId;
    hold.release_reason = reason || null;
    if (hold.kind === "chargeback" && hold.chargeback_id) {
      const cb = this.chargebacks.find((c) => c.id === hold.chargeback_id);
      // Resolve only when no other active chargeback hold remains for it.
      if (cb && !this.holds.some((h) => h.kind === "chargeback"
        && h.chargeback_id === cb.id && h.status === "active")) cb.status = "resolved";
    }
    this.audit?.log(actorUserId, "fraud.hold_released", {
      hold_id: hold.id, user_id: hold.user_id, reason,
    });
    return hold;
  }

  /**
   * Record a chargeback (admin-entered for now; gateway chargeback
   * webhooks arrive with live keys). Freezes wallet/rewards/orders
   * immediately via a chargeback hold.
   */
  recordChargeback(input: {
    user_id: string;
    order_id?: string | null;
    payment_reference?: string | null;
    amount_kobo?: number;
    reason?: string;
    actor_user_id?: string | null;
  }): Chargeback {
    if (!input.user_id) throw badRequest("USER_REQUIRED");
    if (this.userExists && !this.userExists(input.user_id)) throw badRequest("USER_NOT_FOUND");
    if (!Number.isInteger(input.amount_kobo) || (input.amount_kobo as number) <= 0) {
      throw badRequest("AMOUNT_INVALID");
    }
    if (input.order_id) {
      const order = this.orders.orders.get(input.order_id);
      if (!order) throw badRequest("ORDER_NOT_FOUND");
      if (order.user_id !== input.user_id) throw badRequest("ORDER_USER_MISMATCH");
    }
    // Dedupe: same open chargeback (by payment ref, else order, else
    // amount+reason) returns the existing record, no second hold.
    const dupe = this.chargebacks.find((c) => c.status === "open"
      && c.user_id === input.user_id
      && (input.payment_reference
        ? c.payment_reference === input.payment_reference
        : input.order_id
          ? c.order_id === input.order_id
          : !c.order_id && !c.payment_reference
            && c.amount_kobo === input.amount_kobo
            && c.reason === (input.reason ?? "chargeback")));
    if (dupe) return dupe;
    const chargeback: Chargeback = {
      id: crypto.randomUUID(),
      user_id: input.user_id,
      order_id: input.order_id ?? null,
      payment_reference: input.payment_reference ?? null,
      amount_kobo: input.amount_kobo as number,
      reason: input.reason ?? "chargeback",
      status: "open",
      hold_id: "", // filled below
      created_at: this.now().toISOString(),
      recorded_by: input.actor_user_id ?? null,
    };
    const hold = this.placeHold({
      user_id: input.user_id, kind: "chargeback",
      reason: `chargeback ${chargeback.id}: ${chargeback.reason}`,
      actor_user_id: input.actor_user_id ?? null,
      chargeback_id: chargeback.id,
    });
    chargeback.hold_id = hold.id;
    this.chargebacks.push(chargeback);
    this.audit?.log(input.actor_user_id ?? null, "fraud.chargeback_recorded", {
      chargeback_id: chargeback.id, user_id: chargeback.user_id,
      amount_kobo: chargeback.amount_kobo, hold_id: hold.id,
    });
    return chargeback;
  }
}

export function publicCase(c: ReviewCase): object {
  return { ...c };
}
export function publicHold(h: AccountHold): object {
  return { ...h };
}
export function publicChargeback(c: Chargeback): object {
  return { ...c };
}
