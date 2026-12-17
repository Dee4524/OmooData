// DB wiring layer: repository interfaces the services will swap to,
// Postgres implementations as STUBS (no live DB, no driver dependency,
// no DATABASE_URL in this codebase). In-memory stores remain the runtime
// until hosting/Postgres exists (beta readiness doc). The stub fails
// loudly instead of silently pretending to persist.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export class DbNotWiredError extends Error {
  constructor(what: string) {
    super(`${what}: Postgres not wired yet (no live DB/driver; see docs/BETA-READINESS.md)`);
    this.name = "DbNotWiredError";
  }
}

/** Minimal query executor a real pg Pool adapter will implement. */
export interface QueryExecutor {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  transaction<T>(fn: (tx: QueryExecutor) => Promise<T>): Promise<T>;
}

export interface UserRepository {
  findById(id: string): Promise<Record<string, unknown> | null>;
  findByIdentifier(identifier: string): Promise<Record<string, unknown> | null>;
  insert(user: Record<string, unknown>): Promise<void>;
}
export interface OrderRepository {
  findById(id: string): Promise<Record<string, unknown> | null>;
  findByIdempotency(userId: string, key: string): Promise<Record<string, unknown> | null>;
  listForUser(userId: string): Promise<Record<string, unknown>[]>;
  insert(order: Record<string, unknown>): Promise<void>;
  updateStatus(id: string, status: string, reason: string): Promise<void>;
}
export interface LedgerRepository {
  /** Must run in one transaction with SELECT ... FOR UPDATE on accounts. */
  postTransaction(tx: Record<string, unknown>): Promise<void>;
  balance(accountId: string): Promise<number>;
}
export interface Repositories {
  users: UserRepository;
  orders: OrderRepository;
  ledger: LedgerRepository;
}

const stub = (name: string): never => { throw new DbNotWiredError(name); };

export class PostgresRepositories implements Repositories {
  private executor: QueryExecutor | null;
  constructor(executor: QueryExecutor | null = null) { this.executor = executor; }
  private ready(name: string): QueryExecutor {
    if (!this.executor) stub(name);
    return this.executor as QueryExecutor;
  }
  users: UserRepository = {
    findById: async (id) => (await this.ready("users.findById")
      .query("SELECT * FROM users WHERE id = $1", [id]))[0] ?? null,
    findByIdentifier: async () => stub("users.findByIdentifier"),
    insert: async () => stub("users.insert"),
  };
  orders: OrderRepository = {
    findById: async (id) => (await this.ready("orders.findById")
      .query("SELECT * FROM orders WHERE id = $1", [id]))[0] ?? null,
    findByIdempotency: async () => stub("orders.findByIdempotency"),
    listForUser: async () => stub("orders.listForUser"),
    insert: async () => stub("orders.insert"),
    updateStatus: async () => stub("orders.updateStatus"),
  };
  ledger: LedgerRepository = {
    postTransaction: async () => stub("ledger.postTransaction"),
    balance: async () => stub("ledger.balance"),
  };
}

// ---- Migration runner (plan + checksum; apply needs a real executor) ----
export interface MigrationFile { name: string; path: string; checksum: string; sql: string }

export function listMigrations(dir: string): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => /^\d+_.*\.sql$/.test(f))
    .sort()
    .map((name) => {
      const path = join(dir, name);
      const sql = readFileSync(path, "utf8");
      return { name, path, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    });
}
export const SCHEMA_MIGRATIONS_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  name TEXT PRIMARY KEY, checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);`;
/** Pending = on disk but not applied; checksum drift on an applied file is an error. */
export function planMigrations(
  files: MigrationFile[], applied: Array<{ name: string; checksum: string }>,
): { pending: MigrationFile[]; drift: string[] } {
  const appliedMap = new Map(applied.map((a) => [a.name, a.checksum]));
  const drift = files
    .filter((f) => appliedMap.has(f.name) && appliedMap.get(f.name) !== f.checksum)
    .map((f) => f.name);
  return { pending: files.filter((f) => !appliedMap.has(f.name)), drift };
}
export async function applyMigrations(
  executor: QueryExecutor | null, files: MigrationFile[],
): Promise<{ applied: string[] }> {
  if (!executor) throw new DbNotWiredError("applyMigrations");
  await executor.query(SCHEMA_MIGRATIONS_SQL);
  const applied = await executor.query<{ name: string; checksum: string }>(
    "SELECT name, checksum FROM schema_migrations",
  );
  const { pending, drift } = planMigrations(files, applied);
  if (drift.length) throw new Error(`migration checksum drift: ${drift.join(", ")}`);
  const done: string[] = [];
  for (const file of pending) {
    await executor.transaction(async (tx) => {
      await tx.query(file.sql);
      await tx.query(
        "INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)",
        [file.name, file.checksum],
      );
    });
    done.push(file.name);
  }
  return { applied: done };
}
