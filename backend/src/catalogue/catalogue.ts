import { ApiError, badRequest, notFound } from "../errors.ts";
import { marginGuard, type MarginResult, type NetworkCode, type PaymentMethod } from "../money.ts";
import { detectNetwork, normalizePhone } from "../phone.ts";

export interface Network { code: NetworkCode; name: string; balance_code: string }
export type PlanKind = "data" | "airtime";
export interface Plan {
  id: string; network: NetworkCode; name: string;
  kind: PlanKind;
  size_mb: number; // 0 for airtime
  face_value_kobo: number | null; // airtime denomination; null for data
  validity_days: number; plan_type: "SME" | "CG" | "DIRECT";
  provider_product_code: string; active: boolean;
}
export interface PlanPrice {
  plan_id: string; price_kobo: number; provider_cost_kobo: number;
  effective_from: string; // ISO; insert-only versioning, never update a price row
}

export const NETWORKS: Network[] = [
  { code: "MTN", name: "MTN", balance_code: "*323*4#" },
  { code: "AIRTEL", name: "Airtel", balance_code: "*323#" },
  { code: "T2", name: "T2", balance_code: "*228#" },
  { code: "GLO", name: "Glo", balance_code: "*323#" },
];

// PLACEHOLDER seed prices/costs pending Phase 0 provider test (real Gsubz
// prices/speed/refund). Retail anchors from competitor research Dec 2026;
// provider costs are illustrative so margin guard can be exercised.
export const SEED_PLANS: Plan[] = [
  { id: "mtn-1gb-30d", network: "MTN", name: "1GB · 30 days", kind: "data", face_value_kobo: null, size_mb: 1024, validity_days: 30, plan_type: "SME", provider_product_code: "PLACEHOLDER-MTN-1GB", active: true },
  { id: "mtn-5gb-30d", network: "MTN", name: "5GB · 30 days", kind: "data", face_value_kobo: null, size_mb: 5120, validity_days: 30, plan_type: "SME", provider_product_code: "PLACEHOLDER-MTN-5GB", active: true },
  { id: "airtel-1gb-30d", network: "AIRTEL", name: "1GB · 30 days", kind: "data", face_value_kobo: null, size_mb: 1024, validity_days: 30, plan_type: "CG", provider_product_code: "PLACEHOLDER-AIRTEL-1GB", active: true },
  { id: "airtel-10gb-30d", network: "AIRTEL", name: "10GB · 30 days", kind: "data", face_value_kobo: null, size_mb: 10240, validity_days: 30, plan_type: "CG", provider_product_code: "PLACEHOLDER-AIRTEL-10GB", active: true },
  { id: "t2-2gb-30d", network: "T2", name: "2GB · 30 days", kind: "data", face_value_kobo: null, size_mb: 2048, validity_days: 30, plan_type: "DIRECT", provider_product_code: "PLACEHOLDER-T2-2GB", active: true },
  { id: "glo-1gb-30d", network: "GLO", name: "1GB · 30 days", kind: "data", face_value_kobo: null, size_mb: 1024, validity_days: 30, plan_type: "CG", provider_product_code: "PLACEHOLDER-GLO-1GB", active: true },
  { id: "glo-5gb-30d", network: "GLO", name: "5GB · 30 days", kind: "data", face_value_kobo: null, size_mb: 5120, validity_days: 30, plan_type: "CG", provider_product_code: "PLACEHOLDER-GLO-5GB", active: true },
];
export const SEED_PRICES: PlanPrice[] = [
  { plan_id: "mtn-1gb-30d", price_kobo: 415_00, provider_cost_kobo: 380_00, effective_from: "2026-12-17T00:00:00.000Z" },
  { plan_id: "mtn-5gb-30d", price_kobo: 1799_00, provider_cost_kobo: 1690_00, effective_from: "2026-12-17T00:00:00.000Z" },
  { plan_id: "airtel-1gb-30d", price_kobo: 399_00, provider_cost_kobo: 365_00, effective_from: "2026-12-17T00:00:00.000Z" },
  { plan_id: "airtel-10gb-30d", price_kobo: 3990_00, provider_cost_kobo: 3750_00, effective_from: "2026-12-17T00:00:00.000Z" },
  { plan_id: "t2-2gb-30d", price_kobo: 1000_00, provider_cost_kobo: 920_00, effective_from: "2026-12-17T00:00:00.000Z" },
  { plan_id: "glo-1gb-30d", price_kobo: 399_00, provider_cost_kobo: 385_00, effective_from: "2026-12-17T00:00:00.000Z" },
  { plan_id: "glo-5gb-30d", price_kobo: 1995_00, provider_cost_kobo: 1930_00, effective_from: "2026-12-17T00:00:00.000Z" },
];


// Airtime denominations (placeholder provider cost = 98% of face value,
// pending Phase 0). Price = face value; cashback rules unchanged
// (0.5% card/transfer, 1% wallet, NONE on Glo), margin guard still applies
// (small card airtime may block: gateway fee eats the discount).
const AIRTIME_DENOMINATIONS_KOBO = [100_00, 200_00, 500_00, 1000_00];
const AIRTIME_NETWORKS: Array<[NetworkCode, string]> = [
  ["MTN", "mtn"], ["AIRTEL", "airtel"], ["T2", "t2"], ["GLO", "glo"],
];
export const SEED_AIRTIME_PLANS: Plan[] = AIRTIME_NETWORKS.flatMap(([network, slug]) =>
  AIRTIME_DENOMINATIONS_KOBO.map((face) => ({
    id: `${slug}-airtime-${face / 100}`,
    network,
    name: `₦${face / 100} airtime`,
    kind: "airtime" as PlanKind,
    size_mb: 0,
    face_value_kobo: face,
    validity_days: 0,
    plan_type: "DIRECT" as const,
    provider_product_code: `PLACEHOLDER-${network}-AIRTIME-${face / 100}`,
    active: true,
  })),
);
export const SEED_AIRTIME_PRICES: PlanPrice[] = SEED_AIRTIME_PLANS.map((plan) => ({
  plan_id: plan.id,
  price_kobo: plan.face_value_kobo as number,
  provider_cost_kobo: Math.round((plan.face_value_kobo as number) * 0.98),
  effective_from: "2026-12-17T00:00:00.000Z",
}));

export class Catalogue {
  plans = new Map([...SEED_PLANS, ...SEED_AIRTIME_PLANS].map((p) => [p.id, { ...p }]));
  prices: PlanPrice[] = [...SEED_PRICES, ...SEED_AIRTIME_PRICES].map((p) => ({ ...p }));

  /** Insert-only: a price change is a new version, old rows stay for audit/orders. */
  addPriceVersion(price: PlanPrice): void {
    if (!this.plans.has(price.plan_id)) throw notFound();
    if (!Number.isInteger(price.price_kobo) || !Number.isInteger(price.provider_cost_kobo)) {
      throw badRequest("PRICE_MUST_BE_KOBO");
    }
    this.prices.push({ ...price });
  }
  currentPrice(planId: string, at = new Date()): PlanPrice | null {
    const eligible = this.prices
      .filter((p) => p.plan_id === planId && new Date(p.effective_from) <= at)
      .sort((a, b) => a.effective_from.localeCompare(b.effective_from));
    return eligible.at(-1) ?? null;
  }
  listPlans(network?: string, kind?: string): object[] {
    return [...this.plans.values()]
      .filter((p) => p.active && (!network || p.network === network.toUpperCase())
        && (!kind || p.kind === kind.toLowerCase()))
      .map((p) => {
        const price = this.currentPrice(p.id);
        const { provider_product_code: _ppc, ...plan } = p;
        return {
          ...plan,
          price_kobo: price?.price_kobo ?? null,
          price_per_gb_kobo: price && p.size_mb > 0 ? Math.round((price.price_kobo * 1024) / p.size_mb) : null,
          cashback_note_key: p.network === "GLO" ? "catalogue.glo_no_cashback" : null,
        };
      });
  }
  quote(input: { plan_id?: string; recipient_phone?: string; payment_method?: string; override_reason?: string }): object {
    const plan = input.plan_id ? this.plans.get(input.plan_id) : undefined;
    if (!plan || !plan.active) throw notFound();
    const method = (input.payment_method ?? "transfer") as PaymentMethod;
    if (!["card", "transfer", "wallet"].includes(method)) throw badRequest("PAYMENT_METHOD_INVALID");
    const price = this.currentPrice(plan.id);
    if (!price) throw notFound();
    // Server prices from catalogue, never client amount.
    const margin: MarginResult = marginGuard({
      network: plan.network, method,
      priceKobo: price.price_kobo, providerCostKobo: price.provider_cost_kobo,
      overrideReason: input.override_reason,
    });
    if (margin.status === "blocked") throw new ApiError(422, "MARGIN_BLOCKED", "error.margin_blocked");
    let recipient: string | null = null;
    let detected: NetworkCode | null = null;
    let warningKey: string | null = null;
    if (input.recipient_phone) {
      recipient = normalizePhone(input.recipient_phone);
      if (!recipient) throw badRequest("PHONE_INVALID");
      detected = detectNetwork(recipient);
      // Ported numbers: warn, never block. Override remembered per saved number (later piece).
      if (detected && detected !== plan.network) warningKey = "catalogue.network_mismatch";
    }
    return {
      plan_id: plan.id, plan_name: plan.name, kind: plan.kind, network: plan.network, recipient_phone: recipient,
      detected_network: detected, warning_key: warningKey,
      payment_method: method, ...margin,
    };
  }
  /** Customer-safe quote: internal margin fields stripped. Internal
   *  callers (orders/checkout) keep using quote() for cost snapshots. */
  publicQuote(input: { plan_id?: string; recipient_phone?: string; payment_method?: string; override_reason?: string }): object {
    const q = this.quote(input) as Record<string, unknown>;
    const {
      provider_cost_kobo: _pc, gateway_fee_kobo: _gf, net_kobo: _net,
      status: _status, ...rest
    } = q;
    return rest;
  }
}
