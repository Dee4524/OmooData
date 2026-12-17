import test from "node:test";
import assert from "node:assert/strict";
import { buildStack, topUpWallet } from "./helpers.ts";
import { FamilyService } from "../src/family/family.ts";
import { NotificationOutbox } from "../src/notifications/notifications.ts";

function familyStack() {
  const s = buildStack();
  const notifications = new NotificationOutbox(s.now);
  const family = new FamilyService({
    catalogue: s.catalogue, ledger: s.ledger, checkout: s.checkout,
    now: s.now, notifications, audit: s.audit,
  });
  return { ...s, family, notifications };
}
const members = [
  { name: "Mum", phone: "08031234567", percent: 50 },   // MTN
  { name: "Bro", phone: "08051234567", percent: 30 },   // Glo
  { name: "Sis", phone: "08021234567", percent: 20 },   // Airtel
];

test("family: percents must total 100, duplicates rejected", () => {
  const { family } = familyStack();
  assert.throws(() => family.createCircle("u1", { members: [{ name: "A", phone: "08031234567", percent: 50 }] }),
    /PERCENTS|Check/);
  assert.throws(() => family.createCircle("u1", { members: [
    { name: "A", phone: "08031234567", percent: 50 },
    { name: "B", phone: "08031234567", percent: 50 },
  ] }));
});

test("family budget quote: closest plans, Glo cashback 0, leftover computed", () => {
  const { family } = familyStack();
  const circle = family.createCircle("u1", { name: "Home", members });
  const quote = family.quote(circle, { budget_kobo: 1_000_000 }); // ₦10,000
  assert.equal(quote.mode, "budget_kobo");
  assert.ok(quote.total_cost_kobo <= 1_000_000);
  assert.equal(quote.leftover_kobo, 1_000_000 - quote.total_cost_kobo);
  const glo = quote.lines.find((l) => l.network === "GLO");
  assert.equal(glo?.cashback_kobo, 0);
  // cashback total = non-Glo wallet 1% only
  const expected = quote.lines.filter((l) => l.network !== "GLO")
    .reduce((sum, l) => sum + Math.floor(l.cost_kobo * 0.01), 0);
  assert.equal(quote.total_cashback_kobo, expected);
  for (const line of quote.lines) assert.ok(line.cost_kobo <= (line.share_kobo ?? 0));
});

test("family total_mb quote: shares by percent, closest delivered", () => {
  const { family } = familyStack();
  const circle = family.createCircle("u1", { members });
  const quote = family.quote(circle, { total_mb: 10240 }); // 10GB
  assert.equal(quote.lines[0].target_mb, 5120);
  assert.equal(quote.lines[0].delivered_mb, 5120); // MTN 5GB exact
  assert.ok(quote.total_delivered_mb > 0);
  assert.equal(quote.leftover_kobo, 0);
});

test("family execute: orders delivered, leftover credited to wallet, idempotent", async () => {
  const s = familyStack();
  await topUpWallet(s, "u1", 2_000_000); // ₦20,000
  const before = s.wallet.balanceKobo("u1");
  const circle = s.family.createCircle("u1", { members });
  const { gift, replayed } = await s.family.execute("u1", circle.id, {
    budget_kobo: 1_000_000, idempotency_key: "family-gift-0001",
  });
  assert.equal(replayed, false);
  assert.ok(gift.order_ids.length >= 3);
  assert.equal(gift.status, "completed");
  assert.equal(gift.leftover_credited_kobo, gift.quote.leftover_kobo);
  // Wallet: -budget +leftover +cashback(non-Glo delivered)
  const after = s.wallet.balanceKobo("u1");
  assert.equal(after, before - gift.quote.total_cost_kobo + gift.quote.total_cashback_kobo);
  // family_prepaid fully drained
  assert.equal(s.ledger.balance(s.ledger.system("family_prepaid").id), 0);
  const again = await s.family.execute("u1", circle.id, {
    budget_kobo: 1_000_000, idempotency_key: "family-gift-0001",
  });
  assert.equal(again.replayed, true);
  assert.equal(s.wallet.balanceKobo("u1"), after);
});

test("family execute: insufficient wallet fails before any order", async () => {
  const s = familyStack();
  const circle = s.family.createCircle("u1", { members });
  await assert.rejects(() => s.family.execute("u1", circle.id, {
    budget_kobo: 1_000_000, idempotency_key: "family-gift-0002",
  }));
  assert.equal(s.orders.listForUser("u1").length, 0);
});

test("family recurring schedule: due runner gifts once, advances next run", async () => {
  const s = familyStack();
  await topUpWallet(s, "u1", 2_000_000);
  const circle = s.family.createCircle("u1", { members });
  const schedule = s.family.createSchedule("u1", circle.id, {
    budget_kobo: 500_000, cadence: "monthly",
    next_run_at: "2026-12-17T11:00:00.000Z", // past vs stack clock 12:00
  });
  const run = await s.family.runDueSchedules();
  assert.equal(run.ran, 1);
  assert.ok(schedule.last_gift_id);
  assert.ok(new Date(schedule.next_run_at) > new Date("2026-12-17T12:00:00Z"));
  const again = await s.family.runDueSchedules();
  assert.equal(again.ran, 0);
  s.family.setScheduleStatus("u1", schedule.id, "paused");
  assert.equal(schedule.status, "paused");
});
