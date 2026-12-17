// Piece 9: rewards — daily check-in coins.
//
// Settled / prototype values (all configurable, defaults below):
//   * Check-in unlocks after ₦10,000 cumulative DELIVERED purchases
//     (refunded orders do not count — no farming the unlock).
//   * 10 coins/day, +30 bonus on every 7-day streak milestone,
//     +100 on every 30-day milestone (30-day replaces, not stacks with,
//     the 7-day bonus; 30 is not a multiple of 7 anyway).
//   * 10 coins = ₦0.50, i.e. 1 coin = 5 kobo, 20 coins = ₦1.
//   * Redeem minimum 1,000 coins = ₦50 wallet credit, via the ledger:
//     COINS burn (Dr user_coins / Cr coins_issuance) + NGN credit
//     (Dr rewards_expense / Cr user_wallet). Two transactions because the
//     ledger never mixes currencies; both carry deterministic idempotency
//     keys from the redemption record, which is written intent-first.
//   * Coins expire 90 days after earning, in lots, consumed FIFO
//     (earliest expiry first) on redeem; expiry burns via the ledger.
//   * Cost cap guard: coin-issuance cost over a trailing window
//     (default 30 days) is capped at ~1% of delivered-order revenue in
//     the same window. When the cap is nearly hit the award is REDUCED
//     to the remaining allowance, then PAUSED at zero — but the check-in
//     still records and the streak still counts, so users are not
//     punished for our budget. Configurable percent/window.
//   * Anti-abuse: one check-in per user per WAT (Africa/Lagos) day,
//     enforced by the (user, checkin_date) unique key; an idempotent
//     retry with the same key replays, a second distinct attempt 409s.
//
// Cashback integration note: cashback (0.5% card/transfer, 1% wallet,
// NONE on Glo, posted only after delivery — piece 8) is a SEPARATE
// mechanism from coins and is already priced into the margin guard, so
// by default it does NOT count against the 1% coin cap (1% wallet
// cashback alone would permanently pause coins). The summary reports
// cashback cost alongside coin cost for full visibility, and
// `capIncludeCashback: true` flips the cap to cover both if Ahmed
// wants a single combined rewards budget. Glo orders earn no cashback
// but DO count toward the ₦10,000 check-in unlock and cap revenue —
// the unlock is about delivered spend, not cashback eligibility.
//
// Frozen accounts (piece 11 chargeback/manual holds) cannot check in
// or redeem; existing coins are not confiscated, they just wait.
import { ApiError, badRequest } from "../errors.ts";
import { Ledger, type Now } from "../ledger/ledger.ts";
import type { OrderService } from "../orders/orders.ts";
import type { AuditLog } from "../audit.ts";

export interface RewardsConfig {
  unlockCumulativeKobo: number;   // ₦10,000
  dailyCoins: number;             // 10
  streak7BonusCoins: number;      // +30
  streak30BonusCoins: number;     // +100
  coinsPerNaira: number;          // 20  (10 coins = ₦0.50)
  redeemMinCoins: number;         // 1,000 = ₦50
  expiryDays: number;             // 90
  capPercentRevenue: number;      // 1 (%)
  capWindowDays: number;          // 30
  capIncludeCashback: boolean;    // default false, see header note
}
export const DEFAULT_REWARDS_CONFIG: RewardsConfig = {
  unlockCumulativeKobo: 10000_00,
  dailyCoins: 10,
  streak7BonusCoins: 30,
  streak30BonusCoins: 100,
  coinsPerNaira: 20,
  redeemMinCoins: 1000,
  expiryDays: 90,
  capPercentRevenue: 1,
  capWindowDays: 30,
  capIncludeCashback: false,
};

/** WAT = Africa/Lagos = UTC+1 year-round (no DST). Check-in day key. */
export function watDateString(at: Date): string {
  return new Date(at.getTime() + 60 * 60_000).toISOString().slice(0, 10);
}
function addDaysToDateString(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export interface CoinLot {
  id: string;
  user_id: string;
  source: "checkin" | "streak_bonus" | "manual";
  coins_original: number;
  coins_remaining: number;
  earned_at: string;
  expires_at: string;
  checkin_id: string | null;
}
export interface Checkin {
  id: string;
  user_id: string;
  checkin_date: string; // WAT YYYY-MM-DD, unique per user
  streak_day: number;
  base_coins: number;    // desired before cap
  bonus_coins: number;   // desired streak bonus before cap
  coins_awarded: number; // after cap reduce/pause (may be 0)
  cap_status: "full" | "reduced" | "paused";
  idempotency_key: string | null;
  created_at: string;
}
export interface Redemption {
  id: string;
  user_id: string;
  coins: number;
  amount_kobo: number; // wallet credit
  status: "intent" | "completed";
  idempotency_key: string;
  lot_allocations: Array<{ lot_id: string; coins: number }>;
  created_at: string;
  completed_at: string | null;
}

export class RewardsService {
  lots: CoinLot[] = [];
  checkins: Checkin[] = [];
  redemptions: Redemption[] = [];
  readonly config: RewardsConfig;
  private ledger: Ledger;
  private orders: OrderService;
  private now: Now;
  private audit: AuditLog | null;
  private isFrozen: (userId: string) => boolean;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: {
    ledger: Ledger;
    orders: OrderService;
    now?: Now;
    audit?: AuditLog;
    config?: Partial<RewardsConfig>;
    /** Piece 11 hook: chargeback/manual hold freezes earning + redeeming. */
    isFrozen?: (userId: string) => boolean;
  }) {
    this.ledger = deps.ledger;
    this.orders = deps.orders;
    this.now = deps.now ?? (() => new Date());
    this.audit = deps.audit ?? null;
    this.config = { ...DEFAULT_REWARDS_CONFIG, ...(deps.config ?? {}) };
    if (100 % this.config.coinsPerNaira !== 0) {
      throw new Error("coinsPerNaira must divide 100 so 1 coin is whole kobo");
    }
    this.isFrozen = deps.isFrozen ?? (() => false);
  }

  /** Kobo value of one coin: 20 coins/₦1 -> 5 kobo. */
  coinValueKobo(): number {
    return 100 / this.config.coinsPerNaira;
  }
  coinsToKobo(coins: number): number {
    return coins * this.coinValueKobo();
  }

  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(fn, fn);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Cumulative delivered spend (refunded orders excluded). */
  cumulativeDeliveredKobo(userId: string): number {
    let total = 0;
    for (const o of this.orders.orders.values()) {
      if (o.user_id === userId && o.status === "delivered") total += o.price_kobo;
    }
    return total;
  }
  isUnlocked(userId: string): boolean {
    return this.cumulativeDeliveredKobo(userId) >= this.config.unlockCumulativeKobo;
  }

  coinsBalance(userId: string): number {
    return this.ledger.balance(this.ledger.userCoins(userId).id);
  }

  /**
   * Cap guard snapshot over the trailing window: delivered revenue vs
   * rewards cost. Coin cost = value of coins ISSUED in the window
   * (lots earned, whether later redeemed/expired — issuance is when we
   * commit the cost). Cashback cost = net cashback ledger postings in
   * the window, reported always, counted only if configured.
   */
  capStatus(at: Date = this.now()): {
    window_days: number;
    revenue_kobo: number;
    coin_cost_kobo: number;
    cashback_cost_kobo: number;
    counted_cost_kobo: number;
    cap_percent_revenue: number;
    cap_kobo: number;
    remaining_kobo: number;
    remaining_coins: number;
    cap_include_cashback: boolean;
    paused: boolean;
  } {
    const since = at.getTime() - this.config.capWindowDays * 24 * 60 * 60_000;
    let revenue = 0;
    for (const o of this.orders.orders.values()) {
      if (o.status === "delivered" && o.delivered_at && new Date(o.delivered_at).getTime() >= since) {
        revenue += o.price_kobo;
      }
    }
    let coinCost = 0;
    for (const lot of this.lots) {
      if (new Date(lot.earned_at).getTime() >= since) coinCost += this.coinsToKobo(lot.coins_original);
    }
    let cashbackCost = 0;
    for (const tx of this.ledger.transactions) {
      if (tx.reference_type !== "cashback") continue;
      if (new Date(tx.created_at).getTime() < since) continue;
      for (const line of tx.lines) {
        if (line.account_id !== this.ledger.system("cashback_expense").id) continue;
        cashbackCost += line.direction === "debit" ? line.amount_minor : -line.amount_minor;
      }
    }
    const counted = coinCost + (this.config.capIncludeCashback ? Math.max(0, cashbackCost) : 0);
    const capKobo = Math.floor((revenue * this.config.capPercentRevenue) / 100);
    const remainingKobo = Math.max(0, capKobo - counted);
    return {
      window_days: this.config.capWindowDays,
      revenue_kobo: revenue,
      coin_cost_kobo: coinCost,
      cashback_cost_kobo: cashbackCost,
      counted_cost_kobo: counted,
      cap_percent_revenue: this.config.capPercentRevenue,
      cap_kobo: capKobo,
      remaining_kobo: remainingKobo,
      remaining_coins: Math.floor(remainingKobo / this.coinValueKobo()),
      cap_include_cashback: this.config.capIncludeCashback,
      paused: remainingKobo < this.coinValueKobo(),
    };
  }

  private assertNotFrozen(userId: string): void {
    if (this.isFrozen(userId)) {
      throw new ApiError(403, "ACCOUNT_ON_HOLD", "fraud.account_on_hold");
    }
  }

  /**
   * Expire lots whose 90 days are up: burn the remaining coins via the
   * ledger. Lazy (called at the start of summary/check-in/redeem) plus
   * callable by a scheduler/admin sweep. Idempotent per lot.
   */
  async expireLots(at: Date = this.now()): Promise<{ lots_expired: number; coins_expired: number }> {
    return this.serialized(async () => this.expireLotsLocked(at));
  }
  private async expireLotsLocked(at: Date): Promise<{ lots_expired: number; coins_expired: number }> {
    let lotsExpired = 0;
    let coinsExpired = 0;
    for (const lot of this.lots) {
      if (lot.coins_remaining <= 0) continue;
      if (new Date(lot.expires_at).getTime() > at.getTime()) continue;
      const coins = lot.coins_remaining;
      await this.ledger.post({
        idempotency_key: `coins:lot:${lot.id}:expiry`,
        reference_type: "rewards_expiry",
        reference_id: lot.id,
        memo: `coins expired after ${this.config.expiryDays} days`,
        lines: [
          { account_id: this.ledger.userCoins(lot.user_id).id, direction: "debit", amount_minor: coins },
          { account_id: this.ledger.system("coins_issuance").id, direction: "credit", amount_minor: coins },
        ],
      });
      lot.coins_remaining = 0;
      lotsExpired += 1;
      coinsExpired += coins;
      this.audit?.log(lot.user_id, "rewards.coins_expired", { lot_id: lot.id, coins });
    }
    return { lots_expired: lotsExpired, coins_expired: coinsExpired };
  }

  private streakFor(userId: string, todayWat: string): number {
    // Consecutive WAT days ending today (today not yet recorded counts
    // as the next day of yesterday's streak, else a fresh streak of 1).
    const dates = new Set(
      this.checkins.filter((c) => c.user_id === userId).map((c) => c.checkin_date),
    );
    if (dates.has(todayWat)) {
      let streak = 0;
      let cursor = todayWat;
      while (dates.has(cursor)) { streak += 1; cursor = addDaysToDateString(cursor, -1); }
      return streak;
    }
    let streak = 1;
    let cursor = addDaysToDateString(todayWat, -1);
    while (dates.has(cursor)) { streak += 1; cursor = addDaysToDateString(cursor, -1); }
    return streak;
  }

  /**
   * Daily check-in. Locked until ₦10,000 cumulative delivered.
   * One per WAT day: same idempotency key replays the original,
   * a different second attempt is a 409. Cap may reduce/pause the
   * award; the check-in and streak are recorded either way.
   */
  async checkIn(userId: string, idempotencyKey?: string): Promise<{ checkin: Checkin; replayed: boolean }> {
    return this.serialized(async () => {
      this.assertNotFrozen(userId);
      await this.expireLotsLocked(this.now());
      const today = watDateString(this.now());
      const existing = this.checkins.find((c) => c.user_id === userId && c.checkin_date === today);
      if (existing) {
        if (idempotencyKey && existing.idempotency_key === idempotencyKey) {
          return { checkin: existing, replayed: true };
        }
        throw new ApiError(409, "CHECKIN_ALREADY_TODAY", "rewards.already_checked_in");
      }
      if (!this.isUnlocked(userId)) {
        throw new ApiError(403, "CHECKIN_LOCKED", "rewards.locked");
      }
      const streak = this.streakFor(userId, today);
      const base = this.config.dailyCoins;
      const bonus = streak % 30 === 0
        ? this.config.streak30BonusCoins
        : streak % 7 === 0
          ? this.config.streak7BonusCoins
          : 0;
      const desired = base + bonus;
      const cap = this.capStatus();
      const awarded = Math.min(desired, cap.remaining_coins);
      const capStatus: Checkin["cap_status"] =
        awarded === desired ? "full" : awarded > 0 ? "reduced" : "paused";
      const at = this.now();
      const checkin: Checkin = {
        id: crypto.randomUUID(),
        user_id: userId,
        checkin_date: today,
        streak_day: streak,
        base_coins: base,
        bonus_coins: bonus,
        coins_awarded: awarded,
        cap_status: capStatus,
        idempotency_key: idempotencyKey ?? null,
        created_at: at.toISOString(),
      };
      // Record first (the unique day claim), then issue coins. If the
      // ledger post somehow failed, the day is still claimed and no
      // double-award is possible; award 0 lots are not created.
      this.checkins.push(checkin);
      if (awarded > 0) {
        await this.issueCoinsLocked({
          user_id: userId,
          coins: awarded,
          source: bonus > 0 && awarded > base ? "streak_bonus" : "checkin",
          checkin_id: checkin.id,
          idempotency_key: `coins:checkin:${checkin.id}`,
          memo: `daily check-in day ${streak} (${base} + ${bonus} bonus, cap ${capStatus})`,
        });
      }
      this.audit?.log(userId, "rewards.checkin", {
        checkin_id: checkin.id, date: today, streak_day: streak,
        coins_awarded: awarded, cap_status: capStatus,
      });
      return { checkin, replayed: false };
    });
  }

  private async issueCoinsLocked(input: {
    user_id: string;
    coins: number;
    source: CoinLot["source"];
    checkin_id: string | null;
    idempotency_key: string;
    memo: string;
  }): Promise<CoinLot> {
    const at = this.now();
    const lot: CoinLot = {
      id: crypto.randomUUID(),
      user_id: input.user_id,
      source: input.source,
      coins_original: input.coins,
      coins_remaining: input.coins,
      earned_at: at.toISOString(),
      expires_at: new Date(at.getTime() + this.config.expiryDays * 24 * 60 * 60_000).toISOString(),
      checkin_id: input.checkin_id,
    };
    await this.ledger.post({
      idempotency_key: input.idempotency_key,
      reference_type: "rewards_checkin",
      reference_id: input.checkin_id ?? lot.id,
      memo: input.memo,
      lines: [
        { account_id: this.ledger.system("coins_issuance").id, direction: "debit", amount_minor: input.coins },
        { account_id: this.ledger.userCoins(input.user_id).id, direction: "credit", amount_minor: input.coins },
      ],
    });
    this.lots.push(lot);
    return lot;
  }

  /**
   * Manual/admin coin grant (support goodwill, tests). Still a lot with
   * expiry, still ledger-backed. Caller (HTTP) must role-gate this.
   */
  async grantCoins(userId: string, coins: number, reason: string): Promise<CoinLot> {
    if (!Number.isInteger(coins) || coins <= 0) throw badRequest("COINS_INVALID");
    return this.serialized(async () => {
      const lot = await this.issueCoinsLocked({
        user_id: userId, coins, source: "manual", checkin_id: null,
        idempotency_key: `coins:manual:${crypto.randomUUID()}`,
        memo: `manual coin grant: ${reason}`,
      });
      this.audit?.log(userId, "rewards.coins_granted", { lot_id: lot.id, coins, reason });
      return lot;
    });
  }

  /**
   * Redeem coins for wallet credit. Minimum 1,000 coins (= ₦50);
   * any whole number at/above the minimum (1 coin = 5 kobo exactly).
   * FIFO lot consumption. Intent-first redemption record + deterministic
   * ledger keys, so a retry with the same idempotency key replays /
   * resumes and can never double-credit the wallet.
   */
  async redeem(userId: string, input: {
    coins?: number;
    idempotency_key?: string;
  }): Promise<{ redemption: Redemption; replayed: boolean }> {
    return this.serialized(async () => {
      this.assertNotFrozen(userId);
      if (!input.idempotency_key || input.idempotency_key.length < 8) {
        throw badRequest("IDEMPOTENCY_KEY_REQUIRED");
      }
      const existing = this.redemptions.find(
        (r) => r.user_id === userId && r.idempotency_key === input.idempotency_key,
      );
      if (existing) {
        if (input.coins !== undefined && input.coins !== existing.coins) {
          throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "error.idempotency_conflict");
        }
        if (existing.status !== "completed") await this.executeRedemptionLocked(existing);
        return { redemption: existing, replayed: true };
      }
      await this.expireLotsLocked(this.now());
      const coins = input.coins ?? this.config.redeemMinCoins;
      if (!Number.isInteger(coins) || coins <= 0) throw badRequest("COINS_INVALID");
      if (coins < this.config.redeemMinCoins) {
        throw new ApiError(422, "REDEEM_BELOW_MIN", "rewards.redeem_below_min");
      }
      if (coins > this.coinsBalance(userId)) {
        throw new ApiError(422, "INSUFFICIENT_COINS", "rewards.insufficient_coins");
      }
      // FIFO: earliest expiry first.
      const allocations: Array<{ lot_id: string; coins: number }> = [];
      let need = coins;
      const fifo = this.lots
        .filter((l) => l.user_id === userId && l.coins_remaining > 0)
        .sort((a, b) => a.expires_at.localeCompare(b.expires_at) || a.earned_at.localeCompare(b.earned_at));
      for (const lot of fifo) {
        if (need <= 0) break;
        const take = Math.min(lot.coins_remaining, need);
        allocations.push({ lot_id: lot.id, coins: take });
        need -= take;
      }
      if (need > 0) {
        // Ledger balance and lots disagree — should be impossible; fail
        // closed rather than crediting wallet against phantom coins.
        throw new ApiError(422, "INSUFFICIENT_COINS", "rewards.insufficient_coins");
      }
      const redemption: Redemption = {
        id: crypto.randomUUID(),
        user_id: userId,
        coins,
        amount_kobo: this.coinsToKobo(coins),
        status: "intent",
        idempotency_key: input.idempotency_key,
        lot_allocations: allocations,
        created_at: this.now().toISOString(),
        completed_at: null,
      };
      this.redemptions.push(redemption); // intent first
      await this.executeRedemptionLocked(redemption);
      return { redemption, replayed: false };
    });
  }

  private async executeRedemptionLocked(redemption: Redemption): Promise<void> {
    if (redemption.status === "completed") return;
    // 1) Burn coins (COINS currency).
    await this.ledger.post({
      idempotency_key: `coins:redeem:${redemption.id}:burn`,
      reference_type: "rewards_redemption",
      reference_id: redemption.id,
      memo: `redeem ${redemption.coins} coins`,
      lines: [
        { account_id: this.ledger.userCoins(redemption.user_id).id, direction: "debit", amount_minor: redemption.coins },
        { account_id: this.ledger.system("coins_issuance").id, direction: "credit", amount_minor: redemption.coins },
      ],
    });
    // 2) Credit wallet (NGN). Rewards expense carries the cost.
    await this.ledger.post({
      idempotency_key: `coins:redeem:${redemption.id}:wallet_credit`,
      reference_type: "rewards_redemption",
      reference_id: redemption.id,
      memo: `coin redemption wallet credit (${redemption.coins} coins)`,
      lines: [
        { account_id: this.ledger.system("rewards_expense").id, direction: "debit", amount_minor: redemption.amount_kobo },
        { account_id: this.ledger.userWallet(redemption.user_id).id, direction: "credit", amount_minor: redemption.amount_kobo },
      ],
    });
    // 3) Consume lots (only after both posts; replay-safe because a
    // completed redemption never re-enters, and allocations are fixed).
    for (const alloc of redemption.lot_allocations) {
      const lot = this.lots.find((l) => l.id === alloc.lot_id);
      if (lot) lot.coins_remaining = Math.max(0, lot.coins_remaining - alloc.coins);
    }
    redemption.status = "completed";
    redemption.completed_at = this.now().toISOString();
    this.audit?.log(redemption.user_id, "rewards.redeemed", {
      redemption_id: redemption.id, coins: redemption.coins, amount_kobo: redemption.amount_kobo,
    });
  }

  /** Customer-facing rewards summary (GET /v1/rewards). Expires lots first. */
  async summary(userId: string): Promise<object> {
    await this.expireLots();
    const cumulative = this.cumulativeDeliveredKobo(userId);
    const today = watDateString(this.now());
    const checkedInToday = this.checkins.some(
      (c) => c.user_id === userId && c.checkin_date === today,
    );
    const balance = this.coinsBalance(userId);
    const nextExpiry = this.lots
      .filter((l) => l.user_id === userId && l.coins_remaining > 0)
      .sort((a, b) => a.expires_at.localeCompare(b.expires_at))[0] ?? null;
    return {
      coins_balance: balance,
      coins_value_kobo: this.coinsToKobo(balance),
      coin_value_kobo: this.coinValueKobo(),
      coins_per_naira: this.config.coinsPerNaira,
      redeem_min_coins: this.config.redeemMinCoins,
      redeem_min_kobo: this.coinsToKobo(this.config.redeemMinCoins),
      can_redeem: balance >= this.config.redeemMinCoins && !this.isFrozen(userId),
      frozen: this.isFrozen(userId),
      checkin: {
        unlocked: cumulative >= this.config.unlockCumulativeKobo,
        unlock_cumulative_kobo: this.config.unlockCumulativeKobo,
        cumulative_delivered_kobo: cumulative,
        remaining_to_unlock_kobo: Math.max(0, this.config.unlockCumulativeKobo - cumulative),
        checked_in_today: checkedInToday,
        today_wat: today,
        current_streak: this.streakFor(userId, today) - (checkedInToday ? 0 : 1),
        daily_coins: this.config.dailyCoins,
        streak_7_bonus_coins: this.config.streak7BonusCoins,
        streak_30_bonus_coins: this.config.streak30BonusCoins,
        expiry_days: this.config.expiryDays,
      },
      next_expiry: nextExpiry
        ? { coins: nextExpiry.coins_remaining, expires_at: nextExpiry.expires_at }
        : null,
      lots: this.lots
        .filter((l) => l.user_id === userId && l.coins_remaining > 0)
        .map((l) => ({ ...l })),
      // Cap state is operational, but showing paused/full is honest UX;
      // revenue figures stay admin-side (see admin float/recon panels).
      rewards_paused_by_cap: this.capStatus().paused,
      cashback_note_key: "catalogue.glo_no_cashback",
    };
  }
}

export function publicCheckin(c: Checkin): object {
  return { ...c };
}
export function publicRedemption(r: Redemption): object {
  return { ...r };
}
