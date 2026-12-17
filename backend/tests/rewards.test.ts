import test from "node:test";
import assert from "node:assert/strict";
import { buildStack, topUpWallet } from "./helpers.ts";

let seq = 0;
async function deliver(stack: ReturnType<typeof buildStack>, userId: string, planId: string, recipient = "08031234567") {
  seq += 1;
  const { order } = await stack.checkout.createOrder({
    user_id: userId, plan_id: planId, recipient_phone: recipient,
    payment_method: "wallet", idempotency_key: `reward-order-${seq}`,
  });
  assert.equal(order.status, "delivered");
  return order;
}
/** ₦11,970 delivered (3 x ₦3,990) — past the ₦10,000 check-in unlock. */
async function unlockUser(stack: ReturnType<typeof buildStack>, userId = "u1") {
  await topUpWallet(stack, userId, 20000_00, `unlock-topup-${userId}`);
  await deliver(stack, userId, "airtel-10gb-30d");
  await deliver(stack, userId, "airtel-10gb-30d", "08051234567");
  await deliver(stack, userId, "airtel-10gb-30d", "08021234567");
}

test("rewards: check-in locked until ₦10,000 cumulative delivered, then 10 coins/day", async () => {
  const stack = buildStack();
  await assert.rejects(stack.rewards.checkIn("u1"), (e: any) => e.code === "CHECKIN_LOCKED" && e.status === 403);
  await topUpWallet(stack, "u1", 20000_00);
  await deliver(stack, "u1", "airtel-10gb-30d");
  await deliver(stack, "u1", "airtel-10gb-30d", "08051234567"); // ₦7,980 < ₦10,000
  const locked = await stack.rewards.summary("u1") as any;
  assert.equal(locked.checkin.unlocked, false);
  assert.equal(locked.checkin.cumulative_delivered_kobo, 7980_00);
  assert.equal(locked.checkin.remaining_to_unlock_kobo, 2020_00);
  await assert.rejects(stack.rewards.checkIn("u1"), (e: any) => e.code === "CHECKIN_LOCKED");

  await deliver(stack, "u1", "airtel-10gb-30d", "08021234567"); // ₦11,970
  const { checkin } = await stack.rewards.checkIn("u1", "checkin-day-0001");
  assert.equal(checkin.coins_awarded, 10);
  assert.equal(checkin.streak_day, 1);
  assert.equal(checkin.cap_status, "full");
  assert.equal(stack.rewards.coinsBalance("u1"), 10);
  assert.equal(stack.ledger.trialBalance().COINS.balanced, true);
});

test("rewards: Glo delivered spend counts toward unlock (but earns no cashback)", async () => {
  const stack = buildStack();
  await topUpWallet(stack, "u1", 5000_00);
  const order = await deliver(stack, "u1", "glo-5gb-30d", "08051234567");
  assert.equal(order.cashback_kobo, 0);
  const summary = await stack.rewards.summary("u1") as any;
  assert.equal(summary.checkin.cumulative_delivered_kobo, 1995_00);
});

test("rewards: one check-in per WAT day; same key replays, second attempt 409s", async () => {
  const stack = buildStack();
  await unlockUser(stack);
  const first = await stack.rewards.checkIn("u1", "checkin-key-0001");
  const replay = await stack.rewards.checkIn("u1", "checkin-key-0001");
  assert.equal(replay.replayed, true);
  assert.equal(replay.checkin.id, first.checkin.id);
  await assert.rejects(
    stack.rewards.checkIn("u1", "checkin-key-0002"),
    (e: any) => e.code === "CHECKIN_ALREADY_TODAY" && e.status === 409,
  );
  await assert.rejects(stack.rewards.checkIn("u1"), (e: any) => e.code === "CHECKIN_ALREADY_TODAY");
  assert.equal(stack.rewards.coinsBalance("u1"), 10); // awarded exactly once
  stack.advanceDays(1);
  const day2 = await stack.rewards.checkIn("u1", "checkin-key-0003");
  assert.equal(day2.checkin.streak_day, 2);
  assert.equal(stack.rewards.coinsBalance("u1"), 20);
});

test("rewards: streak bonuses +30 at 7 days, +100 at 30 days; missed day resets streak", async () => {
  const stack = buildStack();
  await unlockUser(stack);
  let day7: any;
  let day30: any;
  for (let day = 1; day <= 30; day += 1) {
    const { checkin } = await stack.rewards.checkIn("u1", `streak-checkin-${day}`);
    if (day === 7) day7 = checkin;
    if (day === 30) day30 = checkin;
    stack.advanceDays(1);
  }
  assert.equal(day7.streak_day, 7);
  assert.equal(day7.bonus_coins, 30);
  assert.equal(day7.coins_awarded, 40);
  assert.equal(day30.streak_day, 30);
  assert.equal(day30.bonus_coins, 100);
  assert.equal(day30.coins_awarded, 110);
  // 30*10 base + 30 at days 7/14/21 + 100 at day 30 = 520
  assert.equal(stack.rewards.coinsBalance("u1"), 520);
  stack.advanceDays(1); // skip a day
  // Fresh delivered revenue so the trailing-30d cap window has allowance
  // again (the unlock orders have aged out of the cap window by now).
  await deliver(stack, "u1", "airtel-10gb-30d", "08061234567");
  const afterGap = await stack.rewards.checkIn("u1", "streak-checkin-gap");
  assert.equal(afterGap.checkin.streak_day, 1);
  assert.equal(afterGap.checkin.coins_awarded, 10);
});

test("rewards: redeem min 1,000 coins = ₦50 wallet credit via ledger, idempotent", async () => {
  const stack = buildStack();
  await stack.rewards.grantCoins("u1", 1500, "test grant");
  await assert.rejects(
    stack.rewards.redeem("u1", { coins: 999, idempotency_key: "redeem-key-0001" }),
    (e: any) => e.code === "REDEEM_BELOW_MIN",
  );
  await assert.rejects(
    stack.rewards.redeem("u1", { coins: 2000, idempotency_key: "redeem-key-0002" }),
    (e: any) => e.code === "INSUFFICIENT_COINS",
  );
  const walletBefore = stack.wallet.balanceKobo("u1");
  const { redemption } = await stack.rewards.redeem("u1", { coins: 1000, idempotency_key: "redeem-key-0003" });
  assert.equal(redemption.amount_kobo, 50_00); // 1000 coins x 5 kobo
  assert.equal(redemption.status, "completed");
  assert.equal(stack.wallet.balanceKobo("u1"), walletBefore + 50_00);
  assert.equal(stack.rewards.coinsBalance("u1"), 500);
  assert.equal(stack.ledger.balance(stack.ledger.system("rewards_expense").id), 50_00);
  const replay = await stack.rewards.redeem("u1", { coins: 1000, idempotency_key: "redeem-key-0003" });
  assert.equal(replay.replayed, true);
  assert.equal(stack.wallet.balanceKobo("u1"), walletBefore + 50_00); // not double-credited
  assert.equal(stack.ledger.trialBalance().NGN.balanced, true);
  assert.equal(stack.ledger.trialBalance().COINS.balanced, true);
});

test("rewards: lots expire after 90 days and redeem consumes FIFO", async () => {
  const stack = buildStack();
  const lotA = await stack.rewards.grantCoins("u1", 600, "lot A");
  stack.advanceDays(10);
  const lotB = await stack.rewards.grantCoins("u1", 600, "lot B");
  const { redemption } = await stack.rewards.redeem("u1", { coins: 1000, idempotency_key: "redeem-fifo-001" });
  assert.deepEqual(redemption.lot_allocations, [
    { lot_id: lotA.id, coins: 600 },
    { lot_id: lotB.id, coins: 400 },
  ]);
  assert.equal(lotA.coins_remaining, 0);
  assert.equal(lotB.coins_remaining, 200);

  await stack.rewards.grantCoins("u2", 100, "will expire");
  stack.advanceDays(91);
  const summary = await stack.rewards.summary("u2") as any;
  assert.equal(summary.coins_balance, 0); // expired + burned via ledger
  assert.equal(stack.ledger.trialBalance().COINS.balanced, true);
  // The lazy expiry sweep is global: u1's remaining 200 (lot B, earned
  // day 10) expired in the same sweep by day 101.
  assert.equal(stack.rewards.coinsBalance("u1"), 0);
  const expiry = await stack.rewards.expireLots();
  assert.equal(expiry.coins_expired, 0); // idempotent second sweep
});

test("rewards: 1% revenue cap reduces then pauses awards, streak still records", async () => {
  // Revenue ₦11,970; cap 0.001% = 11 kobo = 2 coins of allowance.
  const reduced = buildStack({ rewardsConfig: { capPercentRevenue: 0.001 } });
  await unlockUser(reduced);
  const cap = reduced.rewards.capStatus();
  assert.equal(cap.revenue_kobo, 11970_00);
  assert.equal(cap.cap_kobo, 11);
  assert.equal(cap.remaining_coins, 2);
  assert.ok(cap.cashback_cost_kobo > 0); // reported...
  assert.equal(cap.counted_cost_kobo, 0); // ...but not counted by default
  const { checkin } = await reduced.rewards.checkIn("u1", "cap-checkin-0001");
  assert.equal(checkin.coins_awarded, 2);
  assert.equal(checkin.cap_status, "reduced");

  // Cap 0.0001% = 1 kobo < 1 coin: paused, 0 awarded, streak counts.
  const paused = buildStack({ rewardsConfig: { capPercentRevenue: 0.0001 } });
  await unlockUser(paused);
  const day1 = await paused.rewards.checkIn("u1", "cap-checkin-0002");
  assert.equal(day1.checkin.coins_awarded, 0);
  assert.equal(day1.checkin.cap_status, "paused");
  paused.advanceDays(1);
  const day2 = await paused.rewards.checkIn("u1", "cap-checkin-0003");
  assert.equal(day2.checkin.streak_day, 2);
  const summary = await paused.rewards.summary("u1") as any;
  assert.equal(summary.rewards_paused_by_cap, true);

  // Opt-in: counting cashback against the cap pauses coins immediately
  // (wallet cashback on ₦11,970 is ~₦119 > 1% cap of ₦119.70 minus coins).
  const combined = buildStack({ rewardsConfig: { capIncludeCashback: true, capPercentRevenue: 0.5 } });
  await unlockUser(combined);
  assert.equal(combined.rewards.capStatus().paused, true);
});
