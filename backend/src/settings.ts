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
};

export class Settings {
  private values = new Map(Object.entries(defaultSettings));
  get(key: string): unknown {
    return this.values.get(key);
  }
  all(): Record<string, unknown> {
    return Object.fromEntries(this.values);
  }
  set(key: string, value: unknown): void {
    this.values.set(key, value);
  }
}
