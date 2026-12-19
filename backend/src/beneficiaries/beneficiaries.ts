// Saved beneficiaries + recent recipients. Ported-number override is
// remembered per saved number (warn, never block — settled decision).
import { badRequest, notFound } from "../errors.ts";
import { detectNetwork, normalizePhone } from "../phone.ts";
import type { NetworkCode } from "../money.ts";
import type { OrderService } from "../orders/orders.ts";
import type { Now } from "../ledger/ledger.ts";

export interface Beneficiary {
  id: string; user_id: string; label: string; phone: string;
  network: NetworkCode | null; // admin-chosen / override network
  detected_network: NetworkCode | null;
  network_override: boolean;
  created_at: string; updated_at: string;
}

export class BeneficiaryService {
  items = new Map<string, Beneficiary>();
  private orders: OrderService;
  private now: Now;
  constructor(orders: OrderService, now: Now = () => new Date()) {
    this.orders = orders; this.now = now;
  }
  create(userId: string, input: { label?: string; phone?: string; network?: string }): Beneficiary {
    const phone = input.phone ? normalizePhone(input.phone) : null;
    if (!phone) throw badRequest("PHONE_INVALID");
    const label = (input.label ?? "").trim().slice(0, 60);
    if (!label) throw badRequest("LABEL_REQUIRED");
    const detected = detectNetwork(phone);
    let network = detected;
    let override = false;
    if (input.network) {
      const n = input.network.toUpperCase();
      if (!["MTN", "AIRTEL", "T2", "GLO"].includes(n)) throw badRequest("NETWORK_INVALID");
      network = n as NetworkCode;
      override = network !== detected;
    }
    const dupe = [...this.items.values()].find((b) => b.user_id === userId && b.phone === phone);
    if (dupe) throw badRequest("BENEFICIARY_EXISTS");
    const at = this.now().toISOString();
    const b: Beneficiary = {
      id: crypto.randomUUID(), user_id: userId, label, phone,
      network, detected_network: detected, network_override: override,
      created_at: at, updated_at: at,
    };
    this.items.set(b.id, b);
    return b;
  }
  list(userId: string): Beneficiary[] {
    return [...this.items.values()].filter((b) => b.user_id === userId)
      .sort((a, b) => a.label.localeCompare(b.label));
  }
  getForUser(userId: string, id: string): Beneficiary {
    const b = this.items.get(id);
    if (!b || b.user_id !== userId) throw notFound();
    return b;
  }
  update(userId: string, id: string, input: { label?: string; network?: string }): Beneficiary {
    const b = this.getForUser(userId, id);
    if (input.label !== undefined) {
      const label = input.label.trim().slice(0, 60);
      if (!label) throw badRequest("LABEL_REQUIRED");
      b.label = label;
    }
    if (input.network !== undefined) {
      const n = input.network.toUpperCase();
      if (!["MTN", "AIRTEL", "T2", "GLO"].includes(n)) throw badRequest("NETWORK_INVALID");
      b.network = n as NetworkCode;
      b.network_override = b.network !== b.detected_network;
    }
    b.updated_at = this.now().toISOString();
    return b;
  }
  remove(userId: string, id: string): void {
    this.getForUser(userId, id);
    this.items.delete(id);
  }
  /** Recent distinct recipients from the user's own orders, newest first. */
  recent(userId: string, limit = 10): object[] {
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), 50) : 10;
    const seen = new Map<string, object>();
    for (const o of this.orders.listForUser(userId)) {
      if (seen.has(o.recipient_phone)) continue;
      const saved = [...this.items.values()]
        .find((b) => b.user_id === userId && b.phone === o.recipient_phone);
      seen.set(o.recipient_phone, {
        phone: o.recipient_phone, network: o.network,
        detected_network: o.detected_network,
        label: saved?.label ?? null, beneficiary_id: saved?.id ?? null,
        last_plan_id: o.plan_id, last_order_at: o.created_at,
      });
      if (seen.size >= safeLimit) break;
    }
    return [...seen.values()];
  }
}
export const publicBeneficiary = (b: Beneficiary): object => ({ ...b });
