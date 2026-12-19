import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildStack, topUpWallet } from "./helpers.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";

test("data catalogue: full range every network, anchors unchanged", () => {
  const c = new Catalogue();
  for (const network of ["MTN", "AIRTEL", "T2", "GLO"]) {
    const plans = c.listPlans(network, "data") as any[];
    assert.equal(plans.length, 14, network);
    assert.deepEqual([...new Set(plans.map((p) => p.validity_days))], [1, 7, 30]);
    assert.equal(Math.min(...plans.map((p) => p.size_mb)), 512);
    assert.equal(Math.max(...plans.map((p) => p.size_mb)), 20480);
    assert.ok(plans.every((p) => p.price_kobo > 0));
  }
  const mtn1 = (c.listPlans("MTN", "data") as any[]).find((p) => p.id === "mtn-1gb-30d");
  assert.equal(mtn1.price_kobo, 415_00);
});

test("custom airtime: any amount ₦50-₦10,000, server-priced, Glo no cashback", async () => {
  const c = new Catalogue();
  const q = c.quote({ plan_id: "mtn-airtime-custom-350", recipient_phone: "08031234567", payment_method: "wallet" }) as any;
  assert.equal(q.price_kobo, 350_00);
  assert.equal(q.plan_name, "₦350 airtime");
  assert.equal(q.cashback_kobo, 350); // 1% wallet
  const glo = c.quote({ plan_id: "glo-airtime-custom-75", recipient_phone: "08051234567", payment_method: "wallet" }) as any;
  assert.equal(glo.cashback_kobo, 0);
  for (const bad of ["mtn-airtime-custom-49", "mtn-airtime-custom-10001", "mtn-airtime-custom-abc"]) {
    assert.throws(() => c.quote({ plan_id: bad, payment_method: "wallet" }), undefined, bad);
  }
  const s = buildStack();
  await topUpWallet(s, "u1", 100_000);
  const { order } = await s.checkout.createOrder({
    user_id: "u1", plan_id: "airtel-airtime-custom-275", recipient_phone: "08021234567",
    payment_method: "wallet", idempotency_key: "custom-airtime-01",
  });
  assert.equal(order.status, "delivered");
  assert.equal(order.price_kobo, 275_00);
  assert.equal(order.plan_name, "₦275 airtime");
  // Same key + different amount is a conflict, not a silent second buy.
  await assert.rejects(() => s.checkout.createOrder({
    user_id: "u1", plan_id: "airtel-airtime-custom-300", recipient_phone: "08021234567",
    payment_method: "wallet", idempotency_key: "custom-airtime-01",
  }));
});

test("frontend: custom airtime input wired, amount validated client-side", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const app = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(html, /id="airtimeAmt"[^>]*min="50"[^>]*max="10000"/);
  assert.match(app, /airtime-custom-/);
  assert.match(app, /₦50–₦10,000/);
});

test("catalogue merge: persisted old snapshot gains full range, existing prices kept", () => {
  const c = new Catalogue();
  // Simulate pre-2026-12-19 persisted state: only anchor plans/prices.
  for (const id of [...c.plans.keys()]) {
    if (!["mtn-1gb-30d","mtn-5gb-30d","airtel-1gb-30d","airtel-10gb-30d","t2-2gb-30d","glo-1gb-30d","glo-5gb-30d"].includes(id)) c.plans.delete(id);
  }
  c.prices = c.prices.filter((x) => c.plans.has(x.plan_id));
  // Admin/Phase 0 override with later effective date must survive merge.
  c.addPriceVersion({ plan_id: "mtn-1gb-30d", price_kobo: 450_00, provider_cost_kobo: 400_00, effective_from: "2027-01-01T00:00:00.000Z" });
  c.mergeSeedCatalogue();
  for (const network of ["MTN", "AIRTEL", "T2", "GLO"]) {
    assert.equal((c.listPlans(network, "data") as any[]).length, 14, network);
  }
  assert.equal(c.currentPrice("mtn-1gb-30d", new Date("2027-06-01"))?.price_kobo, 450_00);
});
