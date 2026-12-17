// Piece 4: ledger core. Double-entry, append-only. Balances are DERIVED
// from entries, never stored as a mutable number. All posting is
// serialized through one queue, so the balance check and the append are
// atomic with respect to other posts: concurrent spends cannot overspend
// a protected account (user wallet / coins / refunds payable / gateway
// clearing). In Postgres this maps to: one transaction, SELECT ... FOR
// UPDATE on the account rows (or a serializable tx), insert-only tables
// (migrations/004_ledger.sql). In-memory store mirrors those tables.
import { ApiError, badRequest, notFound } from "../errors.ts";

export type Now = () => Date;
export type Currency = "NGN" | "COINS";
export type Direction = "debit" | "credit";
export type AccountKind =
  | "user_wallet"        // liability to user, credit-normal, never negative. NGN kobo.
  | "user_coins"         // liability to user, credit-normal, never negative. COINS units.
  | "user_receivable"    // what a user owes platform (e.g. spent cashback clawback), debit-normal
  | "platform_float"     // "big pocket" float, debit-normal asset
  | "gateway_clearing"   // money at gateway not yet settled, debit-normal, never negative
  | "cashback_expense"   // debit-normal expense
  | "gateway_fees"       // debit-normal expense
  | "provider_cost"      // debit-normal expense
  | "platform_revenue"   // credit-normal
  | "refunds_payable"    // credit-normal liability, never negative
  | "owner_funding"      // credit-normal (Ahmed funding the float)
  | "rewards_expense"    // debit-normal NGN expense: coin redemption wallet credit (piece 9)
  | "family_prepaid"     // credit-normal liability: family gift budget reserved, leftover returns to wallet
  | "coins_issuance";    // debit-normal COINS contra-liability: coins issued, not yet redeemed/expired

const NORMAL: Record<AccountKind, Direction> = {
  user_wallet: "credit",
  user_coins: "credit",
  user_receivable: "debit",
  platform_float: "debit",
  gateway_clearing: "debit",
  cashback_expense: "debit",
  gateway_fees: "debit",
  provider_cost: "debit",
  platform_revenue: "credit",
  refunds_payable: "credit",
  owner_funding: "credit",
  rewards_expense: "debit",
  coins_issuance: "debit",
  family_prepaid: "credit",
};
// Protected accounts may never go negative. Platform float/revenue/expense
// may (float is funded by owner; a negative float is a reconciliation
// alarm, not a reason to block a customer refund).
const PROTECTED: ReadonlySet<AccountKind> = new Set([
  "user_wallet", "user_coins", "refunds_payable", "gateway_clearing", "coins_issuance", "family_prepaid",
]);

export interface LedgerAccount {
  id: string;
  kind: AccountKind;
  user_id: string | null;
  currency: Currency;
  allow_negative: boolean;
  created_at: string;
}
export interface LedgerLineInput {
  account_id: string;
  direction: Direction;
  amount_minor: number; // kobo for NGN, whole coins for COINS. Always > 0.
}
export interface LedgerEntry extends LedgerLineInput {
  id: string;
  transaction_id: string;
  created_at: string;
}
export interface LedgerTransaction {
  id: string;
  idempotency_key: string;
  reference_type: string; // order | payment | refund | wallet_topup | cashback | manual ...
  reference_id: string;
  memo: string;
  currency: Currency;
  reverses_transaction_id: string | null;
  created_at: string;
  lines: LedgerEntry[];
}
export interface PostInput {
  idempotency_key: string;
  reference_type: string;
  reference_id: string;
  memo?: string;
  lines: LedgerLineInput[];
  reverses_transaction_id?: string | null;
}

const SYSTEM_ACCOUNTS: Array<[string, AccountKind, Currency]> = [
  ["platform:float", "platform_float", "NGN"],
  ["platform:gateway_clearing", "gateway_clearing", "NGN"],
  ["platform:cashback_expense", "cashback_expense", "NGN"],
  ["platform:gateway_fees", "gateway_fees", "NGN"],
  ["platform:provider_cost", "provider_cost", "NGN"],
  ["platform:revenue", "platform_revenue", "NGN"],
  ["platform:refunds_payable", "refunds_payable", "NGN"],
  ["platform:owner_funding", "owner_funding", "NGN"],
  ["platform:rewards_expense", "rewards_expense", "NGN"],
  ["platform:coins_issuance", "coins_issuance", "COINS"],
  ["platform:family_prepaid", "family_prepaid", "NGN"],
];

export class Ledger {
  accounts = new Map<string, LedgerAccount>();
  transactions: LedgerTransaction[] = [];
  private byIdempotencyKey = new Map<string, LedgerTransaction>();
  private reversedBy = new Map<string, string>(); // original tx id -> reversal tx id
  private queue: Promise<unknown> = Promise.resolve();
  private now: Now;

  constructor(now: Now = () => new Date()) {
    this.now = now;
    for (const [id, kind, currency] of SYSTEM_ACCOUNTS) this.ensureAccount(id, kind, null, currency);
  }

  ensureAccount(id: string, kind: AccountKind, userId: string | null, currency: Currency): LedgerAccount {
    const existing = this.accounts.get(id);
    if (existing) {
      if (existing.kind !== kind || existing.currency !== currency) {
        throw new ApiError(409, "LEDGER_ACCOUNT_CONFLICT", "error.validation");
      }
      return existing;
    }
    const account: LedgerAccount = {
      id, kind, user_id: userId, currency,
      allow_negative: !PROTECTED.has(kind),
      created_at: this.now().toISOString(),
    };
    this.accounts.set(id, account);
    return account;
  }
  userWallet(userId: string): LedgerAccount {
    return this.ensureAccount(`user:${userId}:wallet`, "user_wallet", userId, "NGN");
  }
  userCoins(userId: string): LedgerAccount {
    return this.ensureAccount(`user:${userId}:coins`, "user_coins", userId, "COINS");
  }
  userReceivable(userId: string): LedgerAccount {
    return this.ensureAccount(`user:${userId}:receivable`, "user_receivable", userId, "NGN");
  }
  system(kind: AccountKind): LedgerAccount {
    const found = SYSTEM_ACCOUNTS.find(([, k]) => k === kind);
    if (!found) throw new Error(`no system account for ${kind}`);
    return this.accounts.get(found[0]) as LedgerAccount;
  }

  /** Derived balance in the account's normal direction. Never stored. */
  balance(accountId: string): number {
    const account = this.accounts.get(accountId);
    if (!account) throw notFound();
    let total = 0;
    for (const tx of this.transactions) {
      for (const line of tx.lines) {
        if (line.account_id !== accountId) continue;
        total += line.direction === NORMAL[account.kind] ? line.amount_minor : -line.amount_minor;
      }
    }
    return total;
  }
  entriesForAccount(accountId: string): LedgerEntry[] {
    const out: LedgerEntry[] = [];
    for (const tx of this.transactions) {
      for (const line of tx.lines) if (line.account_id === accountId) out.push({ ...line });
    }
    return out;
  }
  findByIdempotencyKey(key: string): LedgerTransaction | null {
    return this.byIdempotencyKey.get(key) ?? null;
  }
  isReversed(transactionId: string): boolean {
    return this.reversedBy.has(transactionId);
  }
  /** Sum of all debits must equal sum of all credits, per currency. */
  trialBalance(): Record<Currency, { debits: number; credits: number; balanced: boolean }> {
    const out: Record<Currency, { debits: number; credits: number; balanced: boolean }> = {
      NGN: { debits: 0, credits: 0, balanced: true },
      COINS: { debits: 0, credits: 0, balanced: true },
    };
    for (const tx of this.transactions) {
      for (const line of tx.lines) {
        if (line.direction === "debit") out[tx.currency].debits += line.amount_minor;
        else out[tx.currency].credits += line.amount_minor;
      }
    }
    for (const c of ["NGN", "COINS"] as Currency[]) out[c].balanced = out[c].debits === out[c].credits;
    return out;
  }

  private fingerprint(input: PostInput): string {
    const lines = input.lines
      .map((l) => `${l.account_id}|${l.direction}|${l.amount_minor}`)
      .sort()
      .join(";");
    return `${input.reference_type}|${input.reference_id}|${lines}`;
  }

  /**
   * Post a balanced transaction. Serialized: validation, protected-balance
   * check and append happen as one critical section, so N concurrent
   * spends against one wallet admit exactly those that fit the balance.
   * Idempotent on idempotency_key: same key + same payload returns the
   * original; same key + different payload is a 409 conflict.
   */
  post(input: PostInput): Promise<LedgerTransaction> {
    const run = () => this.postLocked(input);
    const result = this.queue.then(run, run);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  private postLocked(input: PostInput): LedgerTransaction {
    if (!input.idempotency_key) throw badRequest("IDEMPOTENCY_KEY_REQUIRED");
    const existing = this.byIdempotencyKey.get(input.idempotency_key);
    if (existing) {
      const same = this.fingerprint({
        ...input,
        lines: existing.lines.map((l) => ({ account_id: l.account_id, direction: l.direction, amount_minor: l.amount_minor })),
        reference_type: existing.reference_type,
        reference_id: existing.reference_id,
      }) === this.fingerprint(input);
      if (!same) throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "error.idempotency_conflict");
      return existing;
    }
    if (input.reverses_transaction_id && this.reversedBy.has(input.reverses_transaction_id)) {
      throw new ApiError(409, "LEDGER_ALREADY_REVERSED", "error.idempotency_conflict");
    }
    if (!Array.isArray(input.lines) || input.lines.length < 2) {
      throw badRequest("LEDGER_NEEDS_TWO_LINES");
    }
    let debits = 0;
    let credits = 0;
    let currency: Currency | null = null;
    const deltas = new Map<string, number>();
    for (const line of input.lines) {
      const account = this.accounts.get(line.account_id);
      if (!account) throw badRequest("LEDGER_ACCOUNT_UNKNOWN");
      if (line.direction !== "debit" && line.direction !== "credit") throw badRequest("LEDGER_DIRECTION_INVALID");
      if (!Number.isInteger(line.amount_minor) || line.amount_minor <= 0) {
        throw badRequest("LEDGER_AMOUNT_MUST_BE_POSITIVE_INTEGER");
      }
      if (currency === null) currency = account.currency;
      else if (currency !== account.currency) throw badRequest("LEDGER_CURRENCY_MIX");
      if (line.direction === "debit") debits += line.amount_minor;
      else credits += line.amount_minor;
      const delta = line.direction === NORMAL[account.kind] ? line.amount_minor : -line.amount_minor;
      deltas.set(account.id, (deltas.get(account.id) ?? 0) + delta);
    }
    if (debits !== credits) throw badRequest("LEDGER_UNBALANCED");
    // Protected accounts: projected balance must stay >= 0.
    for (const [accountId, delta] of deltas) {
      const account = this.accounts.get(accountId) as LedgerAccount;
      if (!account.allow_negative && this.balance(accountId) + delta < 0) {
        throw new ApiError(422, "INSUFFICIENT_FUNDS", "error.insufficient_funds");
      }
    }
    const createdAt = this.now().toISOString();
    const tx: LedgerTransaction = {
      id: crypto.randomUUID(),
      idempotency_key: input.idempotency_key,
      reference_type: input.reference_type,
      reference_id: input.reference_id,
      memo: input.memo ?? "",
      currency: currency as Currency,
      reverses_transaction_id: input.reverses_transaction_id ?? null,
      created_at: createdAt,
      lines: input.lines.map((l) => ({
        ...l,
        id: crypto.randomUUID(),
        transaction_id: "", // filled below, then frozen
        created_at: createdAt,
      })),
    };
    for (const line of tx.lines) {
      line.transaction_id = tx.id;
      Object.freeze(line);
    }
    Object.freeze(tx.lines);
    Object.freeze(tx);
    this.transactions.push(tx);
    this.byIdempotencyKey.set(tx.idempotency_key, tx);
    if (tx.reverses_transaction_id) this.reversedBy.set(tx.reverses_transaction_id, tx.id);
    return tx;
  }

  /** Append-only correction: post the mirror image. Original never changes. */
  async reverse(transactionId: string, idempotencyKey: string, memo = "reversal"): Promise<LedgerTransaction> {
    const original = this.transactions.find((t) => t.id === transactionId);
    if (!original) throw notFound();
    if (original.reverses_transaction_id) throw badRequest("LEDGER_CANNOT_REVERSE_REVERSAL");
    const already = this.reversedBy.get(transactionId);
    if (already) {
      const reversal = this.transactions.find((t) => t.id === already) as LedgerTransaction;
      if (reversal.idempotency_key === idempotencyKey) return reversal;
      throw new ApiError(409, "LEDGER_ALREADY_REVERSED", "error.idempotency_conflict");
    }
    return this.post({
      idempotency_key: idempotencyKey,
      reference_type: original.reference_type,
      reference_id: original.reference_id,
      memo,
      reverses_transaction_id: original.id,
      lines: original.lines.map((l) => ({
        account_id: l.account_id,
        direction: l.direction === "debit" ? "credit" as Direction : "debit" as Direction,
        amount_minor: l.amount_minor,
      })),
    });
  }
}
