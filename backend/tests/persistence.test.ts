// Stage 5 swap: repository-backed persistence, proven without live
// Postgres via a fake executor that simulates the app_state table
// (including version increments + optimistic conflicts), plus a full
// restart E2E: signup/topup/buy -> "restart" (new app hydrated from the
// repository) -> login, wallet balance, order tracker, idempotency
// replay and refresh-token rotation all still work.
import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";
import { createApp, type App } from "../src/http/app.ts";
import type { QueryExecutor } from "../src/db/repositories.ts";
import { PostgresRepositories } from "../src/db/repositories.ts";
import {
  PostgresStateRepository, InMemoryStateRepository,
} from "../src/db/state-store.ts";
import { loadInitialState, STATE_KEY } from "../src/db/persistence.ts";

/** Fake Postgres: only the app_state statements the state repo issues. */
function fakePostgres() {
  const rows = new Map<string, { value: string; version: number }>();
  const calls: string[] = [];
  const exec: QueryExecutor = {
    async query(sql: string, params: unknown[] = []) {
      calls.push(sql);
      const [key, json, expected] = params as [string, string, number];
      if (sql.includes("CREATE TABLE IF NOT EXISTS app_state")) return [] as never;
      if (sql.startsWith("SELECT value, version FROM app_state")) {
        const row = rows.get(key);
        return (row ? [{ value: JSON.parse(row.value), version: String(row.version) }] : []) as never;
      }
      if (sql.includes("ON CONFLICT (key) DO UPDATE")) {
        const version = (rows.get(key)?.version ?? 0) + 1;
        rows.set(key, { value: json, version });
        return [{ version: String(version) }] as never;
      }
      if (sql.includes("ON CONFLICT (key) DO NOTHING")) {
        if (rows.has(key)) return [] as never;
        rows.set(key, { value: json, version: 1 });
        return [{ version: "1" }] as never;
      }
      if (sql.startsWith("UPDATE app_state")) {
        const row = rows.get(key);
        if (!row || row.version !== expected) return [] as never;
        rows.set(key, { value: json, version: row.version + 1 });
        return [{ version: String(row.version + 1) }] as never;
      }
      throw new Error(`fakePostgres: unexpected SQL: ${sql.slice(0, 80)}`);
    },
    async transaction(fn) { return fn(exec); },
  };
  return { exec, rows, calls };
}

test("persistence: Postgres state repository save/load/version/conflict", async () => {
  const { exec, calls } = fakePostgres();
  const repo = new PostgresStateRepository(exec);
  assert.equal(repo.mode, "postgres");
  await repo.ensureSchema();
  assert.equal(await repo.load(STATE_KEY), null);
  assert.equal(await repo.save(STATE_KEY, { a: 1 }, 0), 1);
  assert.equal(await repo.save(STATE_KEY, { a: 2 }, 1), 2);
  const loaded = await repo.load(STATE_KEY);
  assert.deepEqual(loaded?.value, { a: 2 });
  assert.equal(loaded?.version, 2);
  await assert.rejects(() => repo.save(STATE_KEY, { a: 3 }, 1), /conflict/);
  assert.ok(calls.every((sql) => !sql.includes("{")), "values are bound params, not interpolated");
  const mem = new InMemoryStateRepository();
  assert.equal(await mem.save("k", { x: 1 }, 0), 1);
  await assert.rejects(() => mem.save("k", { x: 2 }, 0), /conflict/);
});

test("persistence: entity repositories whitelist tables/columns", async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const exec: QueryExecutor = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      return [{ id: "x1" }] as never;
    },
    async transaction(fn) { return fn(exec); },
  };
  const repos = new PostgresRepositories(exec);
  await repos.payments.insert("payments", { reference: "r1", amount_kobo: 100, evil: "drop" });
  await repos.refunds.insert("refunds", { order_id: "o1", amount_kobo: 100 });
  await repos.rewards.insert("checkins", { user_id: "u1", checkin_date: "2026-12-19" });
  await repos.family.insert("family_circles", { owner_user_id: "u1", name: "Home" });
  await repos.beneficiaries.insert("beneficiaries", { user_id: "u1", label: "Mum", phone: "+2348031234567" });
  await repos.support.insert("support_tickets", { user_id: "u1", subject: "Help" });
  await repos.fraud.insert("account_holds", { user_id: "u1", kind: "manual", reason: "review" });
  await repos.catalogue.insert("plan_prices", { plan_id: "mtn-1gb-30d", price_kobo: 41500 });
  assert.ok(calls.every((c) => !c.sql.includes("evil")));
  assert.equal((await repos.payments.findBy("payments", "reference", "r1"))?.id, "x1");
  await assert.rejects(() => repos.payments.insert("users", { name: "x" }), /not allowed/);
  await assert.rejects(() => repos.fraud.findBy("account_holds", "password_hash", "x"), /not allowed/);
});

async function serve(app: App): Promise<string> {
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
}
const post = (base: string, path: string, body: unknown, token?: string) =>
  fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

test("persistence: restart E2E over fake Postgres (signup/topup/buy survive)", async () => {
  const { exec, rows } = fakePostgres();
  const repo = new PostgresStateRepository(exec);
  const config = loadConfig({ NODE_ENV: "test" });

  // Boot 1: fresh state.
  const app1 = createApp(config, undefined, {
    stateRepository: repo, initialState: await loadInitialState(repo),
  });
  const base1 = await serve(app1);
  const signup = await post(base1, "/v1/auth/signup",
    { name: "Ahmed Test", phone: "08031234567", password: "password123" });
  assert.equal(signup.status, 201);
  const tokens = (await signup.json() as any).tokens;
  const topup = await post(base1, "/v1/wallet/topup",
    { amount_kobo: 5000_00, payment_method: "transfer", idempotency_key: "persist-topup-1" },
    tokens.access_token);
  const reference = (await topup.json() as any).payment.reference;
  await post(base1, `/v1/payments/${reference}/mock/simulate-success`, {}, tokens.access_token);
  const order = await post(base1, "/v1/orders",
    { plan_id: "mtn-1gb-30d", recipient_phone: "08031234567", payment_method: "wallet", idempotency_key: "persist-order-1" },
    tokens.access_token);
  assert.equal(order.status, 201);
  const orderBody = await order.json() as any;
  assert.equal(orderBody.order.status, "delivered");
  const beneficiary = await post(base1, "/v1/beneficiaries",
    { label: "Mum", phone: "08051234567" }, tokens.access_token);
  assert.equal(beneficiary.status, 201);
  await app1.persistence!.flush();
  app1.server.close();
  assert.ok(rows.get(STATE_KEY)!.version >= 5, "write-through saved every mutation");

  // Boot 2 ("restart"): new app hydrated from the same repository.
  const app2 = createApp(config, undefined, {
    stateRepository: repo, initialState: await loadInitialState(repo),
  });
  const base2 = await serve(app2);
  try {
    const health = await (await fetch(`${base2}/v1/health`)).json() as any;
    assert.equal(health.persistence, "postgres");
    assert.ok(health.state_version >= 5);
    // Login still works (password hash persisted), refresh rotates.
    const login = await post(base2, "/v1/auth/login",
      { identifier: "08031234567", password: "password123" });
    assert.equal(login.status, 200);
    const loginTokens = (await login.json() as any).tokens;
    const refresh = await post(base2, "/v1/auth/refresh",
      { refresh_token: tokens.refresh_token });
    assert.equal(refresh.status, 200);
    // Wallet balance + order tracker survived.
    const wallet = await fetch(`${base2}/v1/wallet`,
      { headers: { authorization: `Bearer ${loginTokens.access_token}` } });
    assert.equal((await wallet.json() as any).wallet.wallet_balance_kobo, 4589_15);
    const tracker = await fetch(`${base2}/v1/orders/${orderBody.order.id}`,
      { headers: { authorization: `Bearer ${loginTokens.access_token}` } });
    assert.equal((await tracker.json() as any).order.status, "delivered");
    // Idempotency replay after restart: same order, no second charge.
    const replay = await post(base2, "/v1/orders",
      { plan_id: "mtn-1gb-30d", recipient_phone: "08031234567", payment_method: "wallet", idempotency_key: "persist-order-1" },
      loginTokens.access_token);
    assert.equal((await replay.json() as any).order.id, orderBody.order.id);
    const beneficiaries = await fetch(`${base2}/v1/beneficiaries`,
      { headers: { authorization: `Bearer ${loginTokens.access_token}` } });
    assert.equal((await beneficiaries.json() as any).beneficiaries.length, 1);
    // Ledger survived: balance still derived, transactions present.
    assert.ok(app2.ledger.transactions.length >= 3);
    assert.equal(app2.auth.users.size, 1);
  } finally {
    app2.server.close();
  }
});

test("persistence: in-memory mode when no repository (unchanged behaviour)", async () => {
  const app = createApp(loadConfig({ NODE_ENV: "test" }));
  assert.equal(app.persistence, null);
  const base = await serve(app);
  try {
    const health = await (await fetch(`${base}/v1/health`)).json() as any;
    assert.equal(health.database, "in_memory");
    assert.equal(health.persistence, "none");
  } finally {
    app.server.close();
  }
});
