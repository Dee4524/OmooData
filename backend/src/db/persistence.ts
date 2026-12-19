// Stage 5 swap: snapshot/restore of every service's state through a
// StateRepository (Postgres app_state when DATABASE_URL is set, in-memory
// otherwise). Domain services stay synchronous (their locks/queues are
// the concurrency control); persistence is write-through: app.ts saves a
// snapshot after every successful mutating request, before responding,
// and server.ts hydrates on boot. Derived indexes (idempotency/dedupe/
// reversal maps) are rebuilt on restore, never stored.
import type { StateRepository } from "./state-store.ts";

export const STATE_KEY = "omoodata:app:v1";
export const SNAPSHOT_SCHEMA = 1;

type AnyService = Record<string, any>;
export interface PersistedServices {
  auth: AnyService; catalogue: AnyService; audit: AnyService; settings: AnyService;
  ledger: AnyService; orders: AnyService; payments: AnyService; refunds: AnyService;
  rewards: AnyService; fraud: AnyService; admin: AnyService; alerts: AnyService;
  family: AnyService; beneficiaries: AnyService; support: AnyService;
  notifications: AnyService;
}

// [service, field, kind] — every piece of mutable service state.
const SECTIONS: Array<[keyof PersistedServices, string, "map" | "array" | "value"]> = [
  ["auth", "users", "map"], ["auth", "refresh", "map"], ["auth", "otps", "map"],
  ["catalogue", "plans", "map"], ["catalogue", "prices", "array"],
  ["audit", "entries", "array"], ["settings", "values", "map"],
  ["ledger", "accounts", "map"], ["ledger", "transactions", "array"],
  ["orders", "orders", "map"], ["orders", "events", "array"],
  ["payments", "payments", "map"], ["payments", "gateway", "map"],
  ["payments", "gatewayRefunds", "map"], ["payments", "nextGatewayId", "value"],
  ["refunds", "refunds", "map"],
  ["rewards", "lots", "array"], ["rewards", "checkins", "array"],
  ["rewards", "redemptions", "array"],
  ["fraud", "cases", "array"], ["fraud", "holds", "array"],
  ["fraud", "chargebacks", "array"], ["fraud", "allowances", "array"],
  ["fraud", "cooldowns", "array"],
  ["admin", "reconciliationRuns", "array"], ["alerts", "alerts", "array"],
  ["family", "circles", "map"], ["family", "gifts", "map"],
  ["family", "schedules", "map"],
  ["beneficiaries", "items", "map"], ["support", "tickets", "map"],
  ["notifications", "items", "array"],
];

export function snapshotServices(services: PersistedServices): Record<string, unknown> {
  const sections: Record<string, Record<string, unknown>> = {};
  for (const [svc, field, kind] of SECTIONS) {
    const raw = services[svc][field];
    sections[svc] ??= {};
    sections[svc][field] = kind === "map" ? [...raw.entries()]
      : kind === "array" ? structuredClone(raw) : raw;
  }
  return { schema: SNAPSHOT_SCHEMA, saved_at: new Date().toISOString(), sections };
}

export function restoreServices(services: PersistedServices, snapshot: unknown): void {
  const snap = snapshot as { schema?: number; sections?: Record<string, Record<string, any>> };
  if (!snap || snap.schema !== SNAPSHOT_SCHEMA || !snap.sections) {
    throw new Error(`unsupported app state snapshot (schema ${snap?.schema})`);
  }
  for (const [svc, field, kind] of SECTIONS) {
    const raw = snap.sections[svc]?.[field];
    if (raw === undefined) continue; // section added later: keep defaults
    services[svc][field] = kind === "map" ? new Map(structuredClone(raw))
      : kind === "array" ? structuredClone(raw) : raw;
  }
  // Catalogue seed merge: persisted snapshots must not freeze the
  // catalogue at first-seed (new plans would never reach staging).
  services.catalogue.mergeSeedCatalogue?.();
  rebuildDerivedIndexes(services);
}

function rebuildDerivedIndexes(s: PersistedServices): void {
  s.ledger.byIdempotencyKey = new Map(
    s.ledger.transactions.map((t: any) => [t.idempotency_key, t]));
  s.ledger.reversedBy = new Map(s.ledger.transactions
    .filter((t: any) => t.reverses_transaction_id)
    .map((t: any) => [t.reverses_transaction_id, t.id]));
  s.orders.byIdempotency = new Map([...s.orders.orders.values()]
    .map((o: any) => [`${o.user_id}:${o.idempotency_key}`, o]));
  s.payments.byIdempotency = new Map([...s.payments.payments.values()]
    .map((p: any) => [p.idempotency_key, p]));
  s.family.byIdempotency = new Map([...s.family.gifts.values()]
    .map((g: any) => [`${g.owner_user_id}:${g.idempotency_key}`, g]));
  s.notifications.byDedupe = new Map(
    s.notifications.items.map((n: any) => [`${n.user_id}:${n.dedupe_key}`, n]));
}

/** Write-through saver with optimistic version tracking + flush. */
export class AppPersistence {
  readonly mode: "postgres" | "in_memory";
  private repo: StateRepository;
  private services: PersistedServices;
  private version: number;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(repo: StateRepository, services: PersistedServices, initialVersion = 0) {
    this.repo = repo; this.services = services;
    this.mode = repo.mode; this.version = initialVersion;
  }
  get currentVersion(): number { return this.version; }
  /** Serialized save; concurrent mutations cannot interleave versions. */
  save(): Promise<number> {
    const run = this.queue.then(async () => {
      this.version = await this.repo.save(
        STATE_KEY, snapshotServices(this.services), this.version);
      return this.version;
    });
    this.queue = run.catch(() => {});
    return run;
  }
  async flush(): Promise<void> { await this.queue; }
}

export async function loadInitialState(
  repo: StateRepository,
): Promise<{ snapshot: unknown; version: number } | null> {
  await repo.ensureSchema();
  const stored = await repo.load(STATE_KEY);
  return stored ? { snapshot: stored.value, version: stored.version } : null;
}
