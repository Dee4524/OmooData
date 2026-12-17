import test from "node:test";
import assert from "node:assert/strict";
import { cashbackKobo, formatNaira, gatewayFeeKobo, marginGuard } from "../src/money.ts";
import { detectNetwork, normalizePhone } from "../src/phone.ts";

test("money formats kobo as naira", () => {
  assert.equal(formatNaira(179900), "₦1,799.00");
  assert.equal(formatNaira(50), "₦0.50");
});
test("cashback 0.5% card/transfer, 1% wallet, none on Glo", () => {
  assert.equal(cashbackKobo("MTN", "card", 100000), 500);
  assert.equal(cashbackKobo("MTN", "transfer", 100000), 500);
  assert.equal(cashbackKobo("MTN", "wallet", 100000), 1000);
  assert.equal(cashbackKobo("GLO", "wallet", 100000), 0);
  assert.equal(cashbackKobo("GLO", "card", 100000), 0);
});
test("gateway fees Paystack rules", () => {
  assert.equal(gatewayFeeKobo("wallet", 100000), 0);
  assert.equal(gatewayFeeKobo("transfer", 100000), 1000); // 1%
  assert.equal(gatewayFeeKobo("transfer", 10000000), 30000); // cap ₦300
  assert.equal(gatewayFeeKobo("card", 100000), 1500); // 1.5%, ₦100 waived under ₦2,500
  assert.equal(gatewayFeeKobo("card", 300000), 14500); // 1.5% + ₦100
});
test("margin guard warn <₦10, block <₦0, override with reason", () => {
  const ok = marginGuard({ network: "MTN", method: "wallet", priceKobo: 179900, providerCostKobo: 169000 });
  assert.equal(ok.status, "ok");
  const warn = marginGuard({ network: "GLO", method: "transfer", priceKobo: 39900, providerCostKobo: 38600 });
  assert.equal(warn.cashback_kobo, 0);
  assert.equal(warn.net_kobo, 901);
  assert.equal(warn.status, "warn");
});
test("margin guard blocks loss", () => {
  const blocked = marginGuard({ network: "MTN", method: "card", priceKobo: 10000, providerCostKobo: 9900 });
  assert.equal(blocked.status, "blocked");
  const overridden = marginGuard({ network: "MTN", method: "card", priceKobo: 10000, providerCostKobo: 9900, overrideReason: "promo approved by Ahmed" });
  assert.equal(overridden.status, "warn");
});
test("phone normalization and network detection", () => {
  assert.equal(normalizePhone("0803 123 4567"), "+2348031234567");
  assert.equal(normalizePhone("+2348051234567"), "+2348051234567");
  assert.equal(normalizePhone("123"), null);
  assert.equal(detectNetwork("+2348031234567"), "MTN");
  assert.equal(detectNetwork("+2348051234567"), "GLO");
  assert.equal(detectNetwork("+2348021234567"), "AIRTEL");
  assert.equal(detectNetwork("+2348091234567"), "T2");
});
