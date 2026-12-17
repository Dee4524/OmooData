// Stage 5: real Postgres driver layer (pg). Dynamic import so unit tests
// and mock mode never need a live DB; pg is a normal dependency, installed
// by `npm ci` on Railway. DATABASE_URL comes from Railway reference
// variable ${{Postgres.DATABASE_URL}} (private network, no SSL needed).
// Public proxy URLs (DATABASE_PUBLIC_URL, *.proxy.rlwy.net) need SSL.
import type { QueryExecutor } from "./repositories.ts";

export interface PgExecutor extends QueryExecutor {
  health(): Promise<{ ok: boolean; latency_ms: number; error?: string }>;
  close(): Promise<void>;
}

export function sslFor(connectionString: string, env: Record<string,string|undefined> = process.env) {
  if (env.PGSSLMODE === "disable") return undefined;
  if (env.PGSSLMODE === "require") return { rejectUnauthorized: false };
  // Railway private networking (*.railway.internal) and localhost: no SSL.
  if (/railway\.internal|localhost|127\.0\.0\.1/.test(connectionString)) return undefined;
  if (/sslmode=require/.test(connectionString)) return { rejectUnauthorized: false };
  return undefined;
}

export async function createPgExecutor(
  connectionString: string,
  opts: { max?: number; env?: Record<string,string|undefined> } = {},
): Promise<PgExecutor> {
  if (!connectionString) throw new Error("DATABASE_URL is empty");
  const pg = await import("pg");
  const Pool = (pg as any).default?.Pool ?? (pg as any).Pool;
  const pool = new Pool({
    connectionString,
    ssl: sslFor(connectionString, opts.env),
    max: opts.max ?? Number(opts.env?.PGPOOL_MAX ?? process.env.PGPOOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });
  // BIGINT (kobo) -> JS number; values stay far below 2^53.
  const wrap = (client: any): QueryExecutor => ({
    async query(sql: string, params: unknown[] = []) {
      const r = await client.query(sql, params);
      return r.rows;
    },
    async transaction(fn) {
      if (client !== pool) return fn(wrap(client)); // already in tx
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const out = await fn(wrap(c));
        await c.query("COMMIT");
        return out;
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        throw e;
      } finally { c.release(); }
    },
  });
  const base = wrap(pool);
  return {
    ...base,
    async health() {
      const t0 = Date.now();
      try {
        await pool.query("SELECT 1 AS ok");
        return { ok: true, latency_ms: Date.now() - t0 };
      } catch (e: any) {
        return { ok: false, latency_ms: Date.now() - t0, error: String(e?.message ?? e).slice(0, 200) };
      }
    },
    async close() { await pool.end(); },
  };
}
