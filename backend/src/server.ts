import { loadConfig } from "./config.ts";
import { createApp } from "./http/app.ts";
import { createPgExecutor } from "./db/pg.ts";
import { PostgresStateRepository, InMemoryStateRepository } from "./db/state-store.ts";
import { loadInitialState } from "./db/persistence.ts";

const config = loadConfig();
// Stage 5 swap: DATABASE_URL -> Postgres state repository (app_state),
// hydrate services on boot, write-through on every mutation.
// No DATABASE_URL -> in-memory repository (local/tests; state resets
// on restart, same as before). Migrations run pre-deploy
// (npm run migrate:apply); ensureSchema covers app_state if missed.
const db = config.databaseUrl ? await createPgExecutor(config.databaseUrl) : null;
const stateRepository = db
  ? new PostgresStateRepository(db)
  : new InMemoryStateRepository();
const initialState = await loadInitialState(stateRepository);
const app = createApp(config, undefined, {
  ...(db ? { dbHealth: () => db.health() } : {}),
  stateRepository,
  initialState,
});
const { server } = app;

// Scheduler: sweep ambiguous orders/refunds, run due family schedules,
// expire coins, evaluate alerts. Each job is isolated (one failure
// never blocks the rest), runs never overlap, timer is unref'd so it
// cannot keep the process alive. Disable with DISABLE_SCHEDULER=1 or
// SCHEDULER_ENABLED=false; interval via SCHEDULER_INTERVAL_MS.
let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let schedulerRunning = false;
async function runSchedulerOnce(): Promise<void> {
  if (schedulerRunning) return;
  schedulerRunning = true;
  try {
    const jobs: Array<[string, () => Promise<unknown>]> = [
      ["checkout.sweep", () => app.checkout.sweep()],
      ["family.runDueSchedules", () => app.family.runDueSchedules()],
      ["rewards.expireLots", () => app.rewards.expireLots()],
      ["admin.evaluateAlerts", () => app.admin.evaluateAlerts()],
    ];
    for (const [name, job] of jobs) {
      try { await job(); } catch (err) { console.error(`scheduler ${name} failed`, err); }
    }
    await app.persistence?.save().catch((err) => console.error("scheduler persistence save failed", err));
  } finally {
    schedulerRunning = false;
  }
}
if (config.schedulerEnabled) {
  schedulerTimer = setInterval(() => { void runSchedulerOnce(); }, config.schedulerIntervalMs);
  schedulerTimer.unref();
}
server.listen(config.port, config.host, () => {
  console.log(`omoodata-backend listening on http://${config.host}:${config.port} (${config.nodeEnv})`);
  console.log(`database: ${db ? "postgres (state repository, hydrated " + (initialState ? `v${initialState.version}` : "fresh") + ")" : "in-memory (no DATABASE_URL)"}`);
  console.log("Pieces 1-15: auth login wall, catalogue, ledger, orders, payments TEST MODE, provider MOCK, refunds+wallet, rewards, admin/reconciliation, fraud, family gifting, beneficiaries, support, notifications stub, airtime, security. Telegram alerts STUB. No real money.");
});
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    if (schedulerTimer) clearInterval(schedulerTimer);
    server.close();
    await app.persistence?.flush().catch(() => {});
    await db?.close().catch(() => {});
    process.exit(0);
  });
}
