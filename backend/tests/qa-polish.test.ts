import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const pub = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");

test("polish: money 2dp when fractional, 1 day singular, no default airtime chip, no cashback below minimum", () => {
  const app = pub("app.js"), api = pub("api.js");
  // ₦153.5 -> ₦153.50 ; whole naira stays ₦350
  assert.match(app, /minimumFractionDigits:Number\.isInteger\(v\)\?0:2/);
  const fmt = (n: number) => { const v = Number(n || 0); return "₦" + v.toLocaleString(undefined, { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 }); };
  assert.equal(fmt(153.5), "₦153.50"); assert.equal(fmt(350), "₦350"); assert.equal(fmt(3.5), "₦3.50");
  assert.match(api, /validity_days===1\?' day':' days'/);
  assert.doesNotMatch(api, /validity_days \+ ' days/);
  // airtime: no plan pre-selected; invalid custom clears plan + cashback shows range, not ₦0.50
  assert.match(app, /kind==='data'\?ps\[0\]:null/);
  assert.match(app, /ca&&ca\.invalid\)\{\$\('#cashback'\)\.textContent='Airtime amount must be/);
});

test("family partial: failure codes recorded + honest zero-gift UI message", async () => {
  const app = pub("app.js");
  assert.match(app, /could not go through right now — no money was spent/);
  const { buildStack, topUpWallet } = await import("./helpers.ts");
  const { FamilyService } = await import("../src/family/family.ts");
  const s = buildStack();
  const family = new FamilyService({ catalogue: s.catalogue, ledger: s.ledger, checkout: s.checkout, now: s.now });
  await topUpWallet(s, "u1", 2_000_000);
  const circle = family.createCircle("u1", { members: [
    { name: "A", phone: "08031234567", percent: 50 }, { name: "B", phone: "08051234567", percent: 50 }] });
  const before = s.wallet.balanceKobo("u1");
  s.checkout.createOrder = async () => { const e: any = new Error("review"); e.code = "FRAUD_REVIEW_REQUIRED"; throw e; };
  const { gift } = await family.execute("u1", circle.id, { total_mb: 2048, idempotency_key: "fam-zero-0001" });
  assert.equal(gift.status, "partial"); assert.equal(gift.order_ids.length, 0);
  assert.deepEqual(gift.failure_codes, ["FRAUD_REVIEW_REQUIRED"]);
  assert.equal(s.wallet.balanceKobo("u1"), before); // nothing spent
});
