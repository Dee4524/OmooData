// Stage 5: Railway/Postgres prep, tested without a live DB (fake executor).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PostgresRepositories, applyMigrations, listMigrations, type QueryExecutor } from "../src/db/repositories.ts";
import { sslFor } from "../src/db/pg.ts";
import { loadConfig } from "../src/config.ts";
import { createApp } from "../src/http/app.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fakeDb(handler: (sql: string, params: unknown[]) => unknown[] = () => []) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const exec: QueryExecutor = {
    async query(sql, params = []) { calls.push({ sql, params }); return handler(sql, params) as never; },
    async transaction(fn) { return fn(exec); },
  };
  return { exec, calls };
}

test("stage5: users/orders repositories build parameterized SQL", async () => {
  const { exec, calls } = fakeDb((sql) =>
    sql.includes("FROM users") ? [{ id: "u1" }] : sql.includes("FOR UPDATE") ? [{ status: "created" }] : []);
  const repos = new PostgresRepositories(exec);
  assert.equal((await repos.users.findByIdentifier("+2348031234567"))?.id, "u1");
  await repos.users.insert({ name: "Ahmed", phone: "+2348031234567", password_hash: "scrypt$x", evil: "drop" });
  const ins = calls.find((c) => c.sql.startsWith("INSERT INTO users"))!;
  assert.ok(!ins.sql.includes("evil"), "column whitelist");
  assert.ok(ins.sql.includes("$1"));
  await repos.orders.updateStatus("o1", "paid", "test");
  assert.ok(calls.some((c) => c.sql.includes("INSERT INTO order_events")));
});

test("stage5: ledger post is idempotent and wallet balance is derived", async () => {
  let txExists = false;
  const { exec, calls } = fakeDb((sql) => {
    if (sql.includes("FROM ledger_transactions WHERE idempotency_key")) return txExists ? [{ id: "t1" }] : [];
    if (sql.includes("FROM ledger_accounts")) return [
      { id: "platform:float", allow_negative: true },
      { id: "user:u1:wallet", allow_negative: false }];
    if (sql.includes("INSERT INTO ledger_transactions")) { txExists = true; return [{ id: "t1" }]; }
    if (sql.includes("FROM ledger_balances")) return [{ balance_minor: "5000" }];
    if (sql.includes("FROM wallet_balances")) return [{ wallet_balance_kobo: "5000", coins_balance: "20" }];
    return [];
  });
  const repos = new PostgresRepositories(exec);
  const tx = { idempotency_key: "topup:1", reference_type: "wallet_topup", reference_id: "1",
    entries: [
      { account_id: "platform:float", direction: "debit", amount_minor: 5000 },
      { account_id: "user:u1:wallet", direction: "credit", amount_minor: 5000 }] };
  await repos.ledger.postTransaction(tx);
  const before = calls.filter((c) => c.sql.includes("INSERT INTO ledger_entries")).length;
  await repos.ledger.postTransaction(tx); // replay: no new entries
  assert.equal(calls.filter((c) => c.sql.includes("INSERT INTO ledger_entries")).length, before);
  assert.equal(await repos.wallet.balanceKobo("u1"), 5000);
  assert.equal(await repos.wallet.coinsBalance("u1"), 20);
  await assert.rejects(() => repos.ledger.postTransaction({ ...tx, entries: [tx.entries[0]] }));
});

test("stage5: migration apply runs pending in order, drift aborts", async () => {
  const files = listMigrations(join(root, "migrations"));
  assert.equal(files.length, 15);
  const applied: Array<{ name: string; checksum: string }> = [];
  const { exec } = fakeDb((sql, params) => {
    if (sql.includes("SELECT name, checksum")) return [...applied];
    if (sql.includes("INSERT INTO schema_migrations")) {
      applied.push({ name: String(params[0]), checksum: String(params[1]) });
    }
    return [];
  });
  const first = await applyMigrations(exec, files);
  assert.equal(first.applied.length, 15);
  assert.equal(first.applied[0], "001_skeleton_settings_audit.sql");
  const second = await applyMigrations(exec, files);
  assert.equal(second.applied.length, 0);
  applied[0].checksum = "deadbeef";
  await assert.rejects(() => applyMigrations(exec, files), /drift/);
});

test("stage5: config + ssl rules for Railway", () => {
  assert.equal(loadConfig({ NODE_ENV: "test" }).databaseUrl, null);
  assert.equal(loadConfig({ NODE_ENV: "test", DATABASE_URL: "postgres://x" }).databaseUrl, "postgres://x");
  assert.equal(loadConfig({ NODE_ENV: "test", PORT: "8080" }).host, "0.0.0.0");
  assert.equal(sslFor("postgresql://u:p@postgres.railway.internal:5432/railway", {}), undefined);
  assert.deepEqual(sslFor("postgresql://u:p@x.proxy.rlwy.net:1234/railway?sslmode=require", {}),
    { rejectUnauthorized: false });
  assert.deepEqual(sslFor("postgresql://u:p@host/db", { PGSSLMODE: "require" }),
    { rejectUnauthorized: false });
});

test("stage5: health reports database status", async () => {
  for (const [dbHealth, wantStatus, wantDb] of [
    [async () => ({ ok: true, latency_ms: 3 }), 200, "ok"],
    [async () => ({ ok: false, latency_ms: 3, error: "down" }), 503, "error"],
    [undefined, 200, "in_memory"],
  ] as const) {
    const app = createApp(loadConfig({ NODE_ENV: "test" }), undefined,
      dbHealth ? { dbHealth } : {});
    await new Promise<void>((r) => app.server.listen(0, "127.0.0.1", r));
    const port = (app.server.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/v1/health`);
    const body = await res.json() as Record<string, unknown>;
    assert.equal(res.status, wantStatus);
    assert.equal(body.database, wantDb);
    app.server.close();
  }
});

test("stage5: Dockerfile + Railway docs present, pg is a dependency", () => {
  assert.ok(existsSync(join(root, "Dockerfile")));
  assert.ok(readFileSync(join(root, "Dockerfile"), "utf8").includes("node:24"));
  assert.ok(existsSync(join(root, "docs/RAILWAY-SETUP.md")));
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.ok(pkg.dependencies?.pg, "pg dependency");
  assert.equal(pkg.scripts["migrate:apply"], "node scripts/migrate.ts --apply");
});
