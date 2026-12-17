import test from "node:test";
import assert from "node:assert/strict";
import { Catalogue } from "../src/catalogue/catalogue.ts";

test("catalogue lists all four networks incl Glo", () => {
  const c = new Catalogue();
  const plans = c.listPlans() as any[];
  const networks = new Set(plans.map((p) => p.network));
  assert.deepEqual([...networks].sort(), ["AIRTEL", "GLO", "MTN", "T2"]);
  const glo = plans.find((p) => p.id === "glo-1gb-30d");
  assert.equal(glo.cashback_note_key, "catalogue.glo_no_cashback");
});
test("versioned prices: new version wins, old remains", () => {
  const c = new Catalogue();
  const before = c.currentPrice("mtn-1gb-30d", new Date("2026-12-20T00:00:00Z"));
  assert.equal(before?.price_kobo, 41500);
  c.addPriceVersion({ plan_id: "mtn-1gb-30d", price_kobo: 45000, provider_cost_kobo: 40000, effective_from: "2027-01-01T00:00:00Z" });
  assert.equal(c.currentPrice("mtn-1gb-30d", new Date("2026-12-20T00:00:00Z"))?.price_kobo, 41500);
  assert.equal(c.currentPrice("mtn-1gb-30d", new Date("2027-01-02T00:00:00Z"))?.price_kobo, 45000);
});
test("quote: Glo zero cashback, mismatch warns not blocks", () => {
  const c = new Catalogue();
  const quote = c.quote({ plan_id: "glo-1gb-30d", recipient_phone: "08051234567", payment_method: "wallet" }) as any;
  assert.equal(quote.cashback_kobo, 0);
  assert.equal(quote.detected_network, "GLO");
  assert.equal(quote.warning_key, null);
  const mismatch = c.quote({ plan_id: "mtn-1gb-30d", recipient_phone: "08051234567", payment_method: "transfer" }) as any;
  assert.equal(mismatch.detected_network, "GLO");
  assert.equal(mismatch.warning_key, "catalogue.network_mismatch");
});
