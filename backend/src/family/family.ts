// Family percentage gifting (Ahmed's design): admin sets a total data
// amount OR a budget, shares it by percentage per member, we match the
// closest official data plans per member network (incl. Glo, whose share
// earns NO cashback), gift each member an individual subscription in one
// action, and any leftover budget is credited back to the admin wallet.
// Recurring schedules are records + a due-runner; no scheduler process
// runs yet (beta readiness doc).
import { ApiError, badRequest, notFound } from "../errors.ts";
import type { Catalogue, Plan } from "../catalogue/catalogue.ts";
import type { Ledger, Now } from "../ledger/ledger.ts";
import type { CheckoutService } from "../checkout/service.ts";
import { cashbackKobo, type NetworkCode } from "../money.ts";
import { detectNetwork, normalizePhone } from "../phone.ts";
import type { NotificationOutbox } from "../notifications/notifications.ts";
import type { AuditLog } from "../audit.ts";

export interface FamilyMember {
  id: string; name: string; phone: string; network: NetworkCode;
  detected_network: NetworkCode | null; percent: number;
}
export interface FamilyCircle {
  id: string; owner_user_id: string; name: string;
  members: FamilyMember[]; created_at: string; updated_at: string;
}
export interface FamilyQuoteLine {
  member_id: string; name: string; phone: string; network: NetworkCode;
  percent: number; target_mb: number | null; share_kobo: number | null;
  items: Array<{ plan_id: string; plan_name: string; quantity: number; size_mb: number; price_kobo: number }>;
  delivered_mb: number; cost_kobo: number; cashback_kobo: number; // wallet rate; 0 for Glo share
}
export interface FamilyQuote {
  mode: "total_mb" | "budget_kobo";
  total_mb: number | null; budget_kobo: number | null;
  lines: FamilyQuoteLine[];
  total_cost_kobo: number; total_delivered_mb: number;
  total_cashback_kobo: number; // non-Glo portion only
  leftover_kobo: number; // budget mode: budget - cost, credited to wallet on execute
}
export interface FamilyGift {
  id: string; circle_id: string; owner_user_id: string;
  quote: FamilyQuote; order_ids: string[];
  leftover_credited_kobo: number; status: "completed" | "partial";
  failure_codes?: string[]; // why items failed (e.g. FRAUD_REVIEW_REQUIRED)
  idempotency_key: string; created_at: string;
  request_fingerprint?: string; // idempotency payload check
}
export const FAMILY_MAX_TOTAL_MB = 102_400; // 100 GB
export const FAMILY_MAX_BUDGET_KOBO = 10_000_000; // ₦100,000
export interface FamilySchedule {
  id: string; circle_id: string; owner_user_id: string;
  mode: "total_mb" | "budget_kobo"; total_mb: number | null; budget_kobo: number | null;
  cadence: "weekly" | "monthly"; next_run_at: string;
  status: "active" | "paused" | "cancelled";
  last_run_at: string | null; last_gift_id: string | null;
  created_at: string;
}

interface PricedPlan { plan: Plan; price_kobo: number }

export class FamilyService {
  circles = new Map<string, FamilyCircle>();
  gifts = new Map<string, FamilyGift>();
  schedules = new Map<string, FamilySchedule>();
  private byIdempotency = new Map<string, FamilyGift>();
  private intents = new Map<string, string>(); // idem key -> fingerprint, set before reserve
  private queue: Promise<unknown> = Promise.resolve();
  private serialized<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.queue.then(fn, fn);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
  private catalogue: Catalogue;
  private ledger: Ledger;
  private checkout: CheckoutService;
  private now: Now;
  private notifications?: NotificationOutbox;
  private audit?: AuditLog;

  constructor(deps: {
    catalogue: Catalogue; ledger: Ledger; checkout: CheckoutService;
    now?: Now; notifications?: NotificationOutbox; audit?: AuditLog;
  }) {
    this.catalogue = deps.catalogue; this.ledger = deps.ledger;
    this.checkout = deps.checkout; this.now = deps.now ?? (() => new Date());
    this.notifications = deps.notifications; this.audit = deps.audit;
  }

  // ---- Circles ----
  createCircle(ownerId: string, input: {
    name?: string;
    members?: Array<{ name?: string; phone?: string; network?: string; percent?: number }>;
  }): FamilyCircle {
    if (input.name !== undefined && typeof input.name !== "string") throw badRequest("NAME_INVALID");
    const name = (input.name ?? "Family").trim().slice(0, 60) || "Family";
    const members = this.validateMembers(input.members);
    const at = this.now().toISOString();
    const circle: FamilyCircle = {
      id: crypto.randomUUID(), owner_user_id: ownerId, name, members,
      created_at: at, updated_at: at,
    };
    this.circles.set(circle.id, circle);
    return circle;
  }
  private validateMembers(raw: Array<{ name?: string; phone?: string; network?: string; percent?: number }> | undefined): FamilyMember[] {
    if (!Array.isArray(raw) || raw.length === 0) throw badRequest("MEMBERS_REQUIRED");
    if (raw.length > 20) throw badRequest("TOO_MANY_MEMBERS");
    const members: FamilyMember[] = raw.map((m) => {
      if (!m || typeof m !== "object" || Array.isArray(m)) throw badRequest("MEMBER_INVALID");
      if (m.name !== undefined && typeof m.name !== "string") throw badRequest("MEMBER_INVALID");
      if (m.phone !== undefined && typeof m.phone !== "string") throw badRequest("PHONE_INVALID");
      if (m.network !== undefined && typeof m.network !== "string") throw badRequest("NETWORK_INVALID");
      if (m.percent !== undefined && typeof m.percent !== "number") throw badRequest("PERCENT_INVALID");
      const phone = m.phone ? normalizePhone(m.phone) : null;
      if (!phone) throw badRequest("PHONE_INVALID");
      const detected = detectNetwork(phone);
      let network = detected;
      if (m.network) {
        const n = m.network.toUpperCase();
        if (!["MTN", "AIRTEL", "T2", "GLO"].includes(n)) throw badRequest("NETWORK_INVALID");
        network = n as NetworkCode; // ported override allowed, warn-not-block
      }
      if (!network) throw badRequest("NETWORK_REQUIRED");
      const percent = m.percent ?? 0;
      if (!Number.isFinite(percent) || percent <= 0 || percent > 100) throw badRequest("PERCENT_INVALID");
      return {
        id: crypto.randomUUID(), name: (m.name ?? "").trim().slice(0, 60) || "Member",
        phone, network, detected_network: detected, percent,
      };
    });
    const total = members.reduce((s, m) => s + m.percent, 0);
    if (Math.abs(total - 100) > 0.01) throw badRequest("PERCENTS_MUST_TOTAL_100");
    const phones = new Set(members.map((m) => m.phone));
    if (phones.size !== members.length) throw badRequest("DUPLICATE_MEMBER_PHONE");
    return members;
  }
  getCircle(ownerId: string, id: string): FamilyCircle {
    const c = this.circles.get(id);
    if (!c || c.owner_user_id !== ownerId) throw notFound();
    return c;
  }
  listCircles(ownerId: string): FamilyCircle[] {
    return [...this.circles.values()].filter((c) => c.owner_user_id === ownerId);
  }
  updateCircle(ownerId: string, id: string, input: {
    name?: string;
    members?: Array<{ name?: string; phone?: string; network?: string; percent?: number }>;
  }): FamilyCircle {
    const circle = this.getCircle(ownerId, id);
    if (input.name !== undefined && typeof input.name !== "string") throw badRequest("NAME_INVALID");
    if (input.name !== undefined) circle.name = input.name.trim().slice(0, 60) || circle.name;
    if (input.members !== undefined) circle.members = this.validateMembers(input.members);
    circle.updated_at = this.now().toISOString();
    return circle;
  }

  // ---- Quoting: closest official plans per member ----
  private pricedDataPlans(network: NetworkCode): PricedPlan[] {
    return [...this.catalogue.plans.values()]
      // Monthly plans only: daily/weekly are cheaper per GB, so an
      // MB-optimising matcher would stack 1-day plans that expire
      // before family members can use them.
      .filter((p) => p.active && p.kind === "data" && p.network === network && p.validity_days >= 30)
      .map((plan) => ({ plan, price_kobo: this.catalogue.currentPrice(plan.id)?.price_kobo ?? 0 }))
      .filter((p) => p.price_kobo > 0)
      .sort((a, b) => a.plan.size_mb - b.plan.size_mb);
  }
  /** Best combination (repeats allowed) for a target MB: closest delivered,
   *  then cheapest. Small DP over MB units of the smallest plan. */
  private matchForTargetMb(network: NetworkCode, targetMb: number): FamilyQuoteLine["items"] {
    const plans = this.pricedDataPlans(network);
    if (!plans.length || targetMb <= 0) return [];
    const maxPlan = Math.max(...plans.map((p) => p.plan.size_mb));
    const cap = Math.ceil(targetMb + maxPlan);
    // dp[mb] = cheapest cost to reach exactly mb, with predecessor.
    const INF = Number.POSITIVE_INFINITY;
    const cost = new Array<number>(cap + 1).fill(INF);
    const prev = new Array<{ from: number; plan: PricedPlan } | null>(cap + 1).fill(null);
    cost[0] = 0;
    for (let mb = 0; mb <= cap; mb++) {
      if (cost[mb] === INF) continue;
      for (const p of plans) {
        const next = mb + p.plan.size_mb;
        if (next > cap) continue;
        if (cost[mb] + p.price_kobo < cost[next]) {
          cost[next] = cost[mb] + p.price_kobo;
          prev[next] = { from: mb, plan: p };
        }
      }
    }
    let best = -1;
    for (let mb = 0; mb <= cap; mb++) {
      if (cost[mb] === INF || mb === 0) continue;
      if (best === -1
        || Math.abs(mb - targetMb) < Math.abs(best - targetMb)
        || (Math.abs(mb - targetMb) === Math.abs(best - targetMb) && cost[mb] < cost[best])) best = mb;
    }
    return this.itemsFromPrev(prev, best);
  }
  /** Best combination within a kobo share: most MB, then cheapest. */
  private matchForBudget(network: NetworkCode, shareKobo: number): FamilyQuoteLine["items"] {
    const plans = this.pricedDataPlans(network);
    if (!plans.length || shareKobo <= 0) return [];
    const minPrice = Math.min(...plans.map((p) => p.price_kobo));
    const maxItems = Math.floor(shareKobo / minPrice);
    if (maxItems === 0) return [];
    // DP over item count is wasteful; DP over MB with cost cap check.
    const maxPlan = Math.max(...plans.map((p) => p.plan.size_mb));
    const capMb = maxItems * maxPlan;
    const INF = Number.POSITIVE_INFINITY;
    const cost = new Array<number>(capMb + 1).fill(INF);
    const prev = new Array<{ from: number; plan: PricedPlan } | null>(capMb + 1).fill(null);
    cost[0] = 0;
    for (let mb = 0; mb <= capMb; mb++) {
      if (cost[mb] === INF) continue;
      for (const p of plans) {
        const next = mb + p.plan.size_mb;
        const nextCost = cost[mb] + p.price_kobo;
        if (next > capMb || nextCost > shareKobo) continue;
        if (nextCost < cost[next]) { cost[next] = nextCost; prev[next] = { from: mb, plan: p }; }
      }
    }
    let best = 0;
    for (let mb = 1; mb <= capMb; mb++) {
      if (cost[mb] === INF) continue;
      if (mb > best || (mb === best && cost[mb] < cost[best])) best = mb;
    }
    return this.itemsFromPrev(prev, best);
  }
  private itemsFromPrev(
    prev: Array<{ from: number; plan: PricedPlan } | null>, best: number,
  ): FamilyQuoteLine["items"] {
    const counts = new Map<string, FamilyQuoteLine["items"][number]>();
    let mb = best;
    while (mb > 0 && prev[mb]) {
      const step = prev[mb] as { from: number; plan: PricedPlan };
      const existing = counts.get(step.plan.plan.id);
      if (existing) { existing.quantity += 1; existing.size_mb += step.plan.plan.size_mb; existing.price_kobo += step.plan.price_kobo; }
      else counts.set(step.plan.plan.id, {
        plan_id: step.plan.plan.id, plan_name: step.plan.plan.name,
        quantity: 1, size_mb: step.plan.plan.size_mb, price_kobo: step.plan.price_kobo,
      });
      mb = step.from;
    }
    return [...counts.values()];
  }

  quote(circle: FamilyCircle, input: { total_mb?: number; budget_kobo?: number }): FamilyQuote {
    if (!input || typeof input !== "object") throw badRequest("TOTAL_OR_BUDGET_REQUIRED");
    const hasTotal = input.total_mb !== undefined && input.total_mb !== null;
    const hasBudget = input.budget_kobo !== undefined && input.budget_kobo !== null;
    if (hasTotal === hasBudget) throw badRequest("TOTAL_OR_BUDGET_REQUIRED");
    if (hasTotal && (!Number.isInteger(input.total_mb)
      || (input.total_mb as number) <= 0 || (input.total_mb as number) > FAMILY_MAX_TOTAL_MB)) {
      throw badRequest("TOTAL_MB_OUT_OF_RANGE");
    }
    if (hasBudget && (!Number.isInteger(input.budget_kobo)
      || (input.budget_kobo as number) <= 0 || (input.budget_kobo as number) > FAMILY_MAX_BUDGET_KOBO)) {
      throw badRequest("BUDGET_OUT_OF_RANGE");
    }
    const lines: FamilyQuoteLine[] = circle.members.map((member) => {
      const targetMb = hasTotal ? Math.round((input.total_mb as number) * member.percent) / 100 : null;
      const shareKobo = hasBudget ? Math.floor((input.budget_kobo as number) * member.percent) / 100 : null;
      const items = hasTotal
        ? this.matchForTargetMb(member.network, targetMb as number)
        : this.matchForBudget(member.network, Math.floor(shareKobo as number));
      const cost = items.reduce((s, i) => s + i.price_kobo, 0);
      return {
        member_id: member.id, name: member.name, phone: member.phone,
        network: member.network, percent: member.percent,
        target_mb: targetMb, share_kobo: shareKobo === null ? null : Math.floor(shareKobo),
        items, delivered_mb: items.reduce((s, i) => s + i.size_mb, 0),
        cost_kobo: cost,
        cashback_kobo: cashbackKobo(member.network, "wallet", cost), // 0 on Glo
      };
    });
    const totalCost = lines.reduce((s, l) => s + l.cost_kobo, 0);
    return {
      mode: hasTotal ? "total_mb" : "budget_kobo",
      total_mb: hasTotal ? (input.total_mb as number) : null,
      budget_kobo: hasBudget ? (input.budget_kobo as number) : null,
      lines, total_cost_kobo: totalCost,
      total_delivered_mb: lines.reduce((s, l) => s + l.delivered_mb, 0),
      total_cashback_kobo: lines.reduce((s, l) => s + l.cashback_kobo, 0),
      leftover_kobo: hasBudget ? Math.max(0, (input.budget_kobo as number) - totalCost) : 0,
    };
  }

  // ---- Execute: reserve budget, gift each member, credit leftover back ----
  async execute(ownerId: string, circleId: string, input: {
    total_mb?: number; budget_kobo?: number; idempotency_key?: string; device_id?: string | null;
  }): Promise<{ gift: FamilyGift; replayed: boolean }> {
    return this.serialized(() => this.executeLocked(ownerId, circleId, input));
  }
  private fingerprint(circleId: string, input: { total_mb?: number; budget_kobo?: number }): string {
    return JSON.stringify({ circle_id: circleId, total_mb: input.total_mb ?? null, budget_kobo: input.budget_kobo ?? null });
  }
  private async executeLocked(ownerId: string, circleId: string, input: {
    total_mb?: number; budget_kobo?: number; idempotency_key?: string; device_id?: string | null;
  }): Promise<{ gift: FamilyGift; replayed: boolean }> {
    if (!input.idempotency_key || typeof input.idempotency_key !== "string" || input.idempotency_key.length < 8) {
      throw badRequest("IDEMPOTENCY_KEY_REQUIRED");
    }
    const idemKey = `${ownerId}:${input.idempotency_key}`;
    const fingerprint = this.fingerprint(circleId, input);
    const existing = this.byIdempotency.get(idemKey);
    if (existing) {
      const prior = existing.request_fingerprint
        ?? this.fingerprint(existing.circle_id, {
          total_mb: existing.quote.total_mb ?? undefined,
          budget_kobo: existing.quote.budget_kobo ?? undefined,
        });
      if (prior !== fingerprint) {
        throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "error.idempotency_conflict");
      }
      return { gift: existing, replayed: true };
    }
    const priorIntent = this.intents.get(idemKey);
    if (priorIntent && priorIntent !== fingerprint) {
      throw new ApiError(409, "IDEMPOTENCY_CONFLICT", "error.idempotency_conflict");
    }
    const circle = this.getCircle(ownerId, circleId);
    const quote = this.quote(circle, input);
    if (quote.total_cost_kobo <= 0) throw badRequest("NOTHING_TO_GIFT");
    // Intent recorded BEFORE money moves; cleared only if the reserve
    // itself fails (nothing moved, caller may retry/fix the payload).
    this.intents.set(idemKey, fingerprint);
    const giftId = crypto.randomUUID();
    const reserveKobo = quote.mode === "budget_kobo" ? (quote.budget_kobo as number) : quote.total_cost_kobo;
    try {
      await this.ledger.post({
        idempotency_key: `family:${giftId}:reserve`,
        reference_type: "family_gift", reference_id: giftId,
        memo: "family gift budget reserved",
        lines: [
          { account_id: this.ledger.userWallet(ownerId).id, direction: "debit", amount_minor: reserveKobo },
          { account_id: this.ledger.system("family_prepaid").id, direction: "credit", amount_minor: reserveKobo },
        ],
      });
    } catch (err) {
      this.intents.delete(idemKey);
      throw err;
    }
    const orderIds: string[] = [];
    const failureCodes: string[] = [];
    let releasedKobo = 0; // actually moved prepaid -> wallet for items
    let partial = false;
    for (const line of quote.lines) {
      for (const item of line.items) {
        for (let q = 0; q < item.quantity; q++) {
          const unitKobo = item.price_kobo / item.quantity;
          const orderKey = `family:${giftId}:${line.member_id}:${item.plan_id}:${q}`;
          try {
            await this.ledger.post({
              idempotency_key: `family:${giftId}:release:${line.member_id}:${item.plan_id}:${q}`,
              reference_type: "family_gift", reference_id: giftId,
              memo: "family gift item released to wallet for checkout",
              lines: [
                { account_id: this.ledger.system("family_prepaid").id, direction: "debit", amount_minor: unitKobo },
                { account_id: this.ledger.userWallet(ownerId).id, direction: "credit", amount_minor: unitKobo },
              ],
            });
            releasedKobo += unitKobo;
            const result = await this.checkout.createOrder({
              user_id: ownerId, plan_id: item.plan_id, recipient_phone: line.phone,
              payment_method: "wallet",
              idempotency_key: orderKey,
              device_id: input.device_id ?? null,
            });
            orderIds.push(result.order.id);
            if (result.order.status !== "delivered") partial = true;
          } catch (err) {
            partial = true; // released amount stays in wallet; gift is partial
            const code = (err as { code?: string })?.code ?? "CHECKOUT_FAILED";
            if (!failureCodes.includes(code)) failureCodes.push(code);
            const orphan = this.checkout.orderByIdempotency?.(ownerId, orderKey);
            if (orphan && !orderIds.includes(orphan.id)) orderIds.push(orphan.id);
          }
        }
      }
    }
    // Leftover is the ACTUAL prepaid remaining for this gift (reserve
    // minus what was released), never reserve-minus-spent: a failed
    // checkout already left its released amount in the wallet, so
    // crediting it again would overdraw prepaid and strand the rest.
    const leftover = Math.max(0, reserveKobo - releasedKobo);
    let leftoverCredited = 0;
    if (leftover > 0) {
      try {
        await this.ledger.post({
          idempotency_key: `family:${giftId}:leftover_credit`,
          reference_type: "family_gift", reference_id: giftId,
          memo: "family gift leftover credited back to wallet",
          lines: [
            { account_id: this.ledger.system("family_prepaid").id, direction: "debit", amount_minor: leftover },
            { account_id: this.ledger.userWallet(ownerId).id, direction: "credit", amount_minor: leftover },
          ],
        });
        leftoverCredited = leftover;
      } catch {
        partial = true; // gift still recorded below; never throw/stranding silently
      }
    }
    const gift: FamilyGift = {
      id: giftId, circle_id: circle.id, owner_user_id: ownerId, quote,
      order_ids: orderIds, leftover_credited_kobo: leftoverCredited,
      status: partial ? "partial" : "completed", failure_codes: failureCodes,
      idempotency_key: input.idempotency_key, created_at: this.now().toISOString(),
      request_fingerprint: fingerprint,
    };
    this.gifts.set(gift.id, gift);
    this.byIdempotency.set(idemKey, gift);
    this.audit?.log(ownerId, "family.gift", { gift_id: gift.id, orders: orderIds.length, leftover: leftoverCredited });
    this.notifications?.enqueue({
      user_id: ownerId, kind: "family_gift_delivered",
      message_key: "family.gift_done",
      payload: { gift_id: gift.id, order_ids: orderIds, leftover_credited_kobo: leftoverCredited },
      dedupe_key: `family_gift:${gift.id}`,
    });
    return { gift, replayed: false };
  }

  // ---- Recurring schedules (record + due runner; no scheduler process) ----
  createSchedule(ownerId: string, circleId: string, input: {
    total_mb?: number; budget_kobo?: number; cadence?: string; next_run_at?: string;
  }): FamilySchedule {
    const circle = this.getCircle(ownerId, circleId);
    this.quote(circle, input); // validates total/budget
    const cadence = input.cadence === "weekly" ? "weekly" : "monthly";
    const next = input.next_run_at ? new Date(input.next_run_at) : this.advance(this.now(), cadence);
    if (Number.isNaN(next.getTime())) throw badRequest("NEXT_RUN_INVALID");
    const schedule: FamilySchedule = {
      id: crypto.randomUUID(), circle_id: circle.id, owner_user_id: ownerId,
      mode: input.total_mb ? "total_mb" : "budget_kobo",
      total_mb: input.total_mb ?? null, budget_kobo: input.budget_kobo ?? null,
      cadence, next_run_at: next.toISOString(), status: "active",
      last_run_at: null, last_gift_id: null, created_at: this.now().toISOString(),
    };
    this.schedules.set(schedule.id, schedule);
    return schedule;
  }
  private advance(from: Date, cadence: "weekly" | "monthly"): Date {
    const d = new Date(from);
    if (cadence === "weekly") d.setUTCDate(d.getUTCDate() + 7);
    else d.setUTCMonth(d.getUTCMonth() + 1);
    return d;
  }
  listSchedules(ownerId: string): FamilySchedule[] {
    return [...this.schedules.values()].filter((s) => s.owner_user_id === ownerId);
  }
  setScheduleStatus(ownerId: string, id: string, status: string): FamilySchedule {
    const s = this.schedules.get(id);
    if (!s || s.owner_user_id !== ownerId) throw notFound();
    if (!["active", "paused", "cancelled"].includes(status)) throw badRequest("STATUS_INVALID");
    s.status = status as FamilySchedule["status"];
    return s;
  }
  /** Run all due active schedules once. Idempotent per schedule+due date. */
  async runDueSchedules(): Promise<{ ran: number; failed: number }> {
    let ran = 0; let failed = 0;
    for (const s of this.schedules.values()) {
      if (s.status !== "active" || new Date(s.next_run_at) > this.now()) continue;
      try {
        const { gift } = await this.execute(s.owner_user_id, s.circle_id, {
          total_mb: s.total_mb ?? undefined, budget_kobo: s.budget_kobo ?? undefined,
          idempotency_key: `schedule:${s.id}:${s.next_run_at}`,
        });
        s.last_run_at = this.now().toISOString();
        s.last_gift_id = gift.id;
        s.next_run_at = this.advance(new Date(s.next_run_at), s.cadence).toISOString();
        ran += 1;
      } catch {
        failed += 1; // one bad schedule never blocks the rest
      }
    }
    return { ran, failed };
  }
}
export const publicCircle = (c: FamilyCircle): object => ({ ...c, members: [...c.members] });
export const publicGift = (g: FamilyGift): object => {
  const { idempotency_key: _k, request_fingerprint: _f, ...rest } = g;
  return { ...rest };
};
export const publicSchedule = (s: FamilySchedule): object => ({ ...s });
