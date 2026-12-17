// Money is ALWAYS integer kobo (100 kobo = ₦1). Never float, never decimal string.
export type Kobo = number;

export function assertKobo(value: number, field = "amount_kobo"): Kobo {
  if (!Number.isInteger(value)) throw new Error(`${field} must be integer kobo`);
  return value;
}
export function nairaToKobo(naira: number): Kobo {
  // For seed/test convenience only; API input is kobo integers.
  return Math.round(naira * 100);
}
export function formatNaira(kobo: Kobo): string {
  assertKobo(kobo);
  const sign = kobo < 0 ? "-" : "";
  const abs = Math.abs(kobo);
  return `${sign}₦${Math.floor(abs / 100).toLocaleString("en-NG")}.${String(abs % 100).padStart(2, "0")}`;
}
/** Percentage of a kobo amount, rounded DOWN to whole kobo (never overpay rewards). */
export function percentOfKobo(amountKobo: Kobo, percent: number): Kobo {
  assertKobo(amountKobo);
  return Math.floor((amountKobo * percent) / 100);
}

export type PaymentMethod = "card" | "transfer" | "wallet";
export type NetworkCode = "MTN" | "AIRTEL" | "T2" | "GLO";

/** Cashback: 0.5% card/transfer, 1% wallet, NONE on Glo. Credited only after delivery (later piece). */
export function cashbackRatePercent(network: NetworkCode, method: PaymentMethod): number {
  if (network === "GLO") return 0;
  return method === "wallet" ? 1 : 0.5;
}
export function cashbackKobo(network: NetworkCode, method: PaymentMethod, priceKobo: Kobo): Kobo {
  return percentOfKobo(priceKobo, cashbackRatePercent(network, method));
}

/**
 * Gateway fee estimate (Paystack Nigeria, confirmed Dec 2026):
 * card 1.5% + ₦100, ₦100 waived under ₦2,500, capped ₦2,000.
 * transfer (DVA) 1%, capped ₦300. wallet: no gateway fee.
 */
export function gatewayFeeKobo(method: PaymentMethod, priceKobo: Kobo): Kobo {
  assertKobo(priceKobo);
  if (method === "wallet") return 0;
  if (method === "transfer") return Math.min(percentOfKobo(priceKobo, 1), 300_00);
  const fee = percentOfKobo(priceKobo, 1.5) + (priceKobo < 2500_00 ? 0 : 100_00);
  return Math.min(fee, 2000_00);
}

export interface MarginResult {
  price_kobo: Kobo;
  provider_cost_kobo: Kobo;
  gateway_fee_kobo: Kobo;
  cashback_kobo: Kobo;
  cashback_rate_percent: number;
  net_kobo: Kobo;
  status: "ok" | "warn" | "blocked";
  message_key: string | null;
}

/**
 * Margin guard: warn when net < ₦10, block when net < ₦0
 * unless Ahmed overrides in admin with a reason (overrideReason non-empty).
 */
export function marginGuard(input: {
  network: NetworkCode;
  method: PaymentMethod;
  priceKobo: Kobo;
  providerCostKobo: Kobo;
  overrideReason?: string;
}): MarginResult {
  const fee = gatewayFeeKobo(input.method, input.priceKobo);
  const cashback = cashbackKobo(input.network, input.method, input.priceKobo);
  const net = input.priceKobo - input.providerCostKobo - fee - cashback;
  let status: MarginResult["status"] = "ok";
  if (net < 0 && !(input.overrideReason && input.overrideReason.trim())) status = "blocked";
  else if (net < 10_00) status = "warn";
  return {
    price_kobo: input.priceKobo,
    provider_cost_kobo: input.providerCostKobo,
    gateway_fee_kobo: fee,
    cashback_kobo: cashback,
    cashback_rate_percent: cashbackRatePercent(input.network, input.method),
    net_kobo: net,
    status,
    message_key: input.network === "GLO" ? "catalogue.glo_no_cashback" : null,
  };
}
