// Piece 7: provider adapter. Interface first; the only implementation is
// a MOCK (Phase 0 Gsubz test still comes before any real provider wiring,
// and no provider keys exist in this codebase). The mock models the
// outcomes that matter for money safety:
//   success           -> delivered
//   clear_failure     -> definitely NOT delivered; safe to retry after a
//                        status check confirms failure
//   timeout_ambiguous -> outcome UNKNOWN; NEVER retry the buy (that is how
//                        customers get double data / we pay twice). Poll
//                        status instead; unconfirmable after the refund
//                        window -> needs_review + auto-refund (checkout).
//   late_success      -> ambiguous at buy time, status later says delivered
//   timeout_then_failed -> ambiguous at buy time, status later says failed

export interface BuyRequest {
  client_reference: string; // our idempotency reference for this attempt
  plan_id: string;
  provider_product_code: string;
  network: string;
  recipient_phone: string;
  provider_cost_kobo: number;
  face_value_kobo?: number | null; // airtime amount to deliver (custom amounts incl.)
}
export type BuyResult =
  | { outcome: "success"; provider_reference: string }
  | { outcome: "clear_failure"; provider_reference: string | null; reason: string }
  | { outcome: "ambiguous"; provider_reference: string | null; reason: string };

export type ProviderStatus = "delivered" | "failed" | "pending" | "unknown";
export interface StatusResult {
  status: ProviderStatus;
  provider_reference: string | null;
  reason: string | null;
}

export interface ProviderAdapter {
  buy(request: BuyRequest): Promise<BuyResult>;
  status(clientReference: string): Promise<StatusResult>;
  balance(): Promise<{ balance_kobo: number; currency: "NGN" }>;
}

export type MockScenario =
  | "success" | "clear_failure" | "timeout_ambiguous"
  | "late_success" | "timeout_then_failed";

interface MockPurchase {
  client_reference: string;
  provider_reference: string;
  scenario: MockScenario;
  cost_kobo: number;
  status_checks: number;
}

export class MockProvider implements ProviderAdapter {
  buyCalls = 0;
  statusCalls = 0;
  private purchases = new Map<string, MockPurchase>();
  private scenarioQueue: MockScenario[] = [];
  private scenarioByRecipient = new Map<string, MockScenario>();
  private defaultScenario: MockScenario = "success";
  balanceKobo: number;

  constructor(balanceKobo = 1_000_000_00) {
    this.balanceKobo = balanceKobo;
  }
  /** Next buy(s) use these scenarios, in order. */
  queueScenarios(...scenarios: MockScenario[]): void {
    this.scenarioQueue.push(...scenarios);
  }
  setScenarioForRecipient(phone: string, scenario: MockScenario): void {
    this.scenarioByRecipient.set(phone, scenario);
  }
  setDefaultScenario(scenario: MockScenario): void {
    this.defaultScenario = scenario;
  }

  async buy(request: BuyRequest): Promise<BuyResult> {
    // Provider-side idempotency: same client_reference never buys twice.
    const existing = this.purchases.get(request.client_reference);
    if (existing) return this.resultFor(existing);
    this.buyCalls += 1;
    if (this.balanceKobo < request.provider_cost_kobo) {
      return { outcome: "clear_failure", provider_reference: null, reason: "insufficient_provider_float" };
    }
    const scenario = this.scenarioByRecipient.get(request.recipient_phone)
      ?? this.scenarioQueue.shift()
      ?? this.defaultScenario;
    const purchase: MockPurchase = {
      client_reference: request.client_reference,
      provider_reference: `mockprov_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
      scenario,
      cost_kobo: request.provider_cost_kobo,
      status_checks: 0,
    };
    this.purchases.set(request.client_reference, purchase);
    if (scenario === "success" || scenario === "late_success") {
      this.balanceKobo -= request.provider_cost_kobo;
    }
    return this.resultFor(purchase);
  }

  private resultFor(purchase: MockPurchase): BuyResult {
    switch (purchase.scenario) {
      case "success":
        return { outcome: "success", provider_reference: purchase.provider_reference };
      case "clear_failure":
        return { outcome: "clear_failure", provider_reference: purchase.provider_reference, reason: "provider_rejected" };
      default:
        return { outcome: "ambiguous", provider_reference: purchase.provider_reference, reason: "provider_timeout" };
    }
  }

  async status(clientReference: string): Promise<StatusResult> {
    this.statusCalls += 1;
    const purchase = this.purchases.get(clientReference);
    if (!purchase) return { status: "unknown", provider_reference: null, reason: "not_found_at_provider" };
    purchase.status_checks += 1;
    switch (purchase.scenario) {
      case "success":
        return { status: "delivered", provider_reference: purchase.provider_reference, reason: null };
      case "clear_failure":
      case "timeout_then_failed":
        return { status: "failed", provider_reference: purchase.provider_reference, reason: "provider_rejected" };
      case "late_success":
        return { status: "delivered", provider_reference: purchase.provider_reference, reason: null };
      case "timeout_ambiguous":
        return { status: "pending", provider_reference: purchase.provider_reference, reason: "still_processing" };
    }
  }

  async balance(): Promise<{ balance_kobo: number; currency: "NGN" }> {
    return { balance_kobo: this.balanceKobo, currency: "NGN" };
  }
}
