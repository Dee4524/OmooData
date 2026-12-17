// Stage 5: repository interfaces + real Postgres implementations for core
// tables (users, orders, ledger, wallet) over a QueryExecutor (src/db/pg.ts
// wraps the pg Pool). Services still run on in-memory stores until the
// service-by-service swap; these repos are tested against a fake executor
// locally and against Railway Postgres once DATABASE_URL exists. Without
// an executor every call fails loudly (DbNotWiredError), never silently.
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
export interface WalletRepository {
  /** Derived from ledger (wallet_balances view); never a stored column. */
  balanceKobo(userId: string): Promise<number>;
  coinsBalance(userId: string): Promise<number>;
  ensureAccounts(userId: string): Promise<void>;
}
export interface Repositories {
  users: UserRepository;
  orders: OrderRepository;
  ledger: LedgerRepository;
  wallet: WalletRepository;
}

const stub = (name: string): never => { throw new DbNotWiredError(name); };

const USER_COLS = ["id","name","phone","email","password_hash","role","status","phone_verified_at","failed_logins","locked_until"];
const ORDER_COLS = ["id","user_id","plan_id","network","recipient_phone","detected_network","warning_key","payment_method","price_kobo","provider_cost_kobo","gateway_fee_kobo","cashback_kobo","cashback_rate_percent","currency","status","idempotency_key","payment_reference","provider_reference","provider_attempts","failure_reason","needs_review_reason","auto_refund_flag","ambiguous_since","paid_at","delivered_at"];

function insertSql(table: string, cols: string[], row: Record<string, unknown>) {
  const present = cols.filter((c) => row[c] !== undefined);
  if (!present.length) throw new Error(`${table}.insert: no known columns`);
  const sql = `INSERT INTO ${table} (${present.join(", ")}) VALUES (${present.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING *`;
  return { sql, params: present.map((c) => row[c]) };
}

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
    findByIdentifier: async (identifier) => (await this.ready("users.findByIdentifier")
      .query("SELECT * FROM users WHERE phone = $1 OR email = $1 LIMIT 1", [identifier]))[0] ?? null,
    insert: async (user) => {
      const { sql, params } = insertSql("users", USER_COLS, user);
      await this.ready("users.insert").query(sql, params);
    },
  };
  orders: OrderRepository = {
    findById: async (id) => (await this.ready("orders.findById")
      .query("SELECT * FROM orders WHERE id = $1", [id]))[0] ?? null,
    findByIdempotency: async (userId, key) => (await this.ready("orders.findByIdempotency")
      .query("SELECT * FROM orders WHERE user_id = $1 AND idempotency_key = $2", [userId, key]))[0] ?? null,
    listForUser: async (userId) => this.ready("orders.listForUser")
      .query("SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100", [userId]),
    insert: async (order) => {
      const { sql, params } = insertSql("orders", ORDER_COLS, order);
      await this.ready("orders.insert").query(sql, params);
    },
    updateStatus: async (id, status, reason) => {
      await this.ready("orders.updateStatus").transaction(async (tx) => {
        const rows = await tx.query<{ status: string }>(
          "SELECT status FROM orders WHERE id = $1 FOR UPDATE", [id]);
        if (!rows.length) throw new Error(`order ${id} not found`);
        await tx.query(
          "UPDATE orders SET status = $2, updated_at = now() WHERE id = $1", [id, status]);
        await tx.query(
          "INSERT INTO order_events (order_id, from_status, to_status, reason) VALUES ($1,$2,$3,$4)",
          [id, rows[0].status, status, reason]);
      });
    },
  };
  ledger: LedgerRepository = {
    // tx: {idempotency_key, reference_type, reference_id, memo, currency,
    //      reverses_transaction_id?, entries:[{account_id,direction,amount_minor}]}
    // Balanced + append-only enforced by DB triggers (004); protected
    // balances checked here under FOR UPDATE on the account rows.
    postTransaction: async (tx) => {
      const entries = (tx.entries ?? []) as Array<Record<string, unknown>>;
      if (entries.length < 2) throw new Error("ledger.postTransaction: need >=2 entries");
      await this.ready("ledger.postTransaction").transaction(async (db) => {
        const existing = await db.query(
          "SELECT id FROM ledger_transactions WHERE idempotency_key = $1", [tx.idempotency_key]);
        if (existing.length) return; // idempotent replay
        const accountIds = [...new Set(entries.map((e) => String(e.account_id)))].sort();
        const accounts = await db.query<{ id: string; allow_negative: boolean }>(
          "SELECT id, allow_negative FROM ledger_accounts WHERE id = ANY($1) ORDER BY id FOR UPDATE",
          [accountIds]);
        if (accounts.length !== accountIds.length) {
          throw new Error(`ledger.postTransaction: unknown account(s) ${accountIds.join(",")}`);
        }
        const inserted = await db.query<{ id: string }>(
          `INSERT INTO ledger_transactions
             (idempotency_key, reference_type, reference_id, memo, currency, reverses_transaction_id)
           VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [tx.idempotency_key, tx.reference_type, tx.reference_id, tx.memo ?? "",
           tx.currency ?? "NGN", tx.reverses_transaction_id ?? null]);
        for (const e of entries) {
          await db.query(
            "INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_minor) VALUES ($1,$2,$3,$4)",
            [inserted[0].id, e.account_id, e.direction, e.amount_minor]);
        }
        // Protected accounts must not go negative (checked in-tx, pre-commit).
        for (const a of accounts.filter((x) => !x.allow_negative)) {
          const bal = await db.query<{ balance_minor: string }>(
            "SELECT balance_minor FROM ledger_balances WHERE account_id = $1", [a.id]);
          if (Number(bal[0]?.balance_minor ?? 0) < 0) {
            throw new Error(`ledger.postTransaction: ${a.id} would go negative`);
          }
        }
      });
    },
    balance: async (accountId) => {
      const rows = await this.ready("ledger.balance").query<{ balance_minor: string }>(
        "SELECT balance_minor FROM ledger_balances WHERE account_id = $1", [accountId]);
      return Number(rows[0]?.balance_minor ?? 0);
    },
  };
  wallet: WalletRepository = {
    balanceKobo: async (userId) => {
      const rows = await this.ready("wallet.balanceKobo").query<{ wallet_balance_kobo: string | null }>(
        "SELECT wallet_balance_kobo FROM wallet_balances WHERE user_id = $1", [userId]);
      return Number(rows[0]?.wallet_balance_kobo ?? 0);
    },
    coinsBalance: async (userId) => {
      const rows = await this.ready("wallet.coinsBalance").query<{ coins_balance: string | null }>(
        "SELECT coins_balance FROM wallet_balances WHERE user_id = $1", [userId]);
      return Number(rows[0]?.coins_balance ?? 0);
    },
    ensureAccounts: async (userId) => {
      const db = this.ready("wallet.ensureAccounts");
      await db.query(
        `INSERT INTO ledger_accounts (id, kind, user_id, currency, allow_negative) VALUES
           ($1,'user_wallet',$3,'NGN',FALSE), ($2,'user_coins',$3,'COINS',FALSE)
         ON CONFLICT (id) DO NOTHING`,
        [`user:${userId}:wallet`, `user:${userId}:coins`, userId]);
    },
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
