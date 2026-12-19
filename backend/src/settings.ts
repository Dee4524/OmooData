// Runtime settings (DB table `settings` in migrations/001). Defaults here mirror seed.
export const defaultSettings: Record<string, unknown> = {
  // Refund timing: checks 2/5/10 min, initiate at 15 (30 in closed beta).
  "refund.check_minutes": [2, 5, 10],
  "refund.initiate_after_minutes": 15,
  "refund.initiate_after_minutes_closed_beta": 30,
  "support.hours_wat": "07:00-22:00",
  "rewards.cap_percent_revenue": 1,
  "checkin.unlock_cumulative_kobo": 10000_00,
  "coins.per_naira": 20, // 10 coins = ₦0.50
  "coins.redeem_min": 1000, // = ₦50 wallet credit
  "margin.warn_below_kobo": 10_00,
  "margin.block_below_kobo": 0,
  // Piece 9 rewards (prototype values). 10 coins = ₦0.50, so 1 coin = 5 kobo.
  "rewards.daily_coins": 10,
  "rewards.streak_7_bonus_coins": 30,
  "rewards.streak_30_bonus_coins": 100,
  "rewards.expiry_days": 90,
  "rewards.cap_window_days": 30,
  "rewards.cap_include_cashback": false, // cashback is margin-priced separately; see rewards service
  "checkin.timezone": "Africa/Lagos",
  // Piece 10 admin.
  "admin.stuck_after_minutes": 5,
  "admin.float_low_hours_cover": 24,
  "alerts.telegram_mode": "stub", // queue/log only, never sends; no bot token in codebase
  // Piece 11 fraud velocity (see src/fraud/fraud.ts DEFAULT_FRAUD_CONFIG).
  "fraud.new_account_hours": 72,
  "fraud.account_orders_per_hour": 20,
  "fraud.account_orders_per_day": 50,
  "fraud.new_account_orders_per_hour": 5,
  "fraud.new_account_orders_per_day": 10,
  "fraud.recipient_orders_per_day_per_account": 5,
  "fraud.recipient_orders_per_day_all_accounts": 10,
  "fraud.device_orders_per_day": 30,
  "fraud.device_accounts_per_day": 5,
};

export class Settings {
  private values = new Map(Object.entries(defaultSettings));
  get(key: string): unknown {
    return this.values.get(key);
  }
  all(): Record<string, unknown> {
    return Object.fromEntries(this.values);
  }
  /** Customer-safe subset: no margin/fraud/admin/alert internals. */
  customerSafe(): Record<string, unknown> {
    const keys = [
      "refund.check_minutes", "refund.initiate_after_minutes",
      "support.hours_wat", "checkin.unlock_cumulative_kobo",
      "coins.per_naira", "coins.redeem_min", "rewards.daily_coins",
      "rewards.streak_7_bonus_coins", "rewards.streak_30_bonus_coins",
      "rewards.expiry_days", "checkin.timezone",
    ];
    return Object.fromEntries(keys.filter((k) => this.values.has(k)).map((k) => [k, this.values.get(k)]));
  }
  set(key: string, value: unknown): void {
    this.values.set(key, value);
  }
}
