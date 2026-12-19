// Stage 5 swap: state repository. Postgres when DATABASE_URL is set,
// in-memory otherwise (tests/local). Snapshot value is JSON-serializable
// service state (see persistence.ts); version increments on every save
// so a stale writer can be detected (optimistic check when expected).
import type { QueryExecutor } from "./repositories.ts";
import { DbNotWiredError } from "./repositories.ts";

export interface StoredState { value: unknown; version: number }
export interface StateRepository {
  readonly mode: "postgres" | "in_memory";
  load(key: string): Promise<StoredState | null>;
  save(key: string, value: unknown, expectedVersion?: number): Promise<number>;
  ensureSchema(): Promise<void>;
}

export const APP_STATE_SQL = `
CREATE TABLE IF NOT EXISTS app_state (
  key TEXT PRIMARY KEY, value JSONB NOT NULL,
  version BIGINT NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);`;

export class PostgresStateRepository implements StateRepository {
  readonly mode = "postgres" as const;
  private executor: QueryExecutor | null;
  constructor(executor: QueryExecutor | null) { this.executor = executor; }
  private ready(): QueryExecutor {
    if (!this.executor) throw new DbNotWiredError("state repository");
    return this.executor;
  }
  async ensureSchema(): Promise<void> { await this.ready().query(APP_STATE_SQL); }
  async load(key: string): Promise<StoredState | null> {
    const rows = await this.ready().query<{ value: unknown; version: string | number }>(
      "SELECT value, version FROM app_state WHERE key = $1", [key]);
    if (!rows.length) return null;
    const v = rows[0].value;
    return { value: typeof v === "string" ? JSON.parse(v) : v, version: Number(rows[0].version) };
  }
  async save(key: string, value: unknown, expectedVersion?: number): Promise<number> {
    const json = JSON.stringify(value);
    if (expectedVersion === undefined) {
      const rows = await this.ready().query<{ version: string | number }>(
        `INSERT INTO app_state (key, value, version) VALUES ($1, $2::jsonb, 1)
         ON CONFLICT (key) DO UPDATE
           SET value = EXCLUDED.value, version = app_state.version + 1, updated_at = now()
         RETURNING version`, [key, json]);
      return Number(rows[0].version);
    }
    // Optimistic: first save expects 0 (no row); later saves must match.
    const rows = expectedVersion === 0
      ? await this.ready().query<{ version: string | number }>(
          `INSERT INTO app_state (key, value, version) VALUES ($1, $2::jsonb, 1)
           ON CONFLICT (key) DO NOTHING RETURNING version`, [key, json])
      : await this.ready().query<{ version: string | number }>(
          `UPDATE app_state SET value = $2::jsonb, version = version + 1, updated_at = now()
           WHERE key = $1 AND version = $3 RETURNING version`,
          [key, json, expectedVersion]);
    if (!rows.length) {
      throw new Error(`state save conflict for ${key}: expected version ${expectedVersion}`);
    }
    return Number(rows[0].version);
  }
}

export class InMemoryStateRepository implements StateRepository {
  readonly mode = "in_memory" as const;
  private rows = new Map<string, StoredState>();
  async ensureSchema(): Promise<void> { /* nothing to create */ }
  async load(key: string): Promise<StoredState | null> {
    const row = this.rows.get(key);
    return row ? { value: structuredClone(row.value), version: row.version } : null;
  }
  async save(key: string, value: unknown, expectedVersion?: number): Promise<number> {
    const current = this.rows.get(key)?.version ?? 0;
    if (expectedVersion !== undefined && expectedVersion !== current) {
      throw new Error(`state save conflict for ${key}: expected version ${expectedVersion}`);
    }
    const version = current + 1;
    this.rows.set(key, { value: structuredClone(value), version });
    return version;
  }
}
