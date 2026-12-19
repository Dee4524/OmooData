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
server.listen(config.port, config.host, () => {
  console.log(`omoodata-backend listening on http://${config.host}:${config.port} (${config.nodeEnv})`);
  console.log(`database: ${db ? "postgres (state repository, hydrated " + (initialState ? `v${initialState.version}` : "fresh") + ")" : "in-memory (no DATABASE_URL)"}`);
  console.log("Pieces 1-15: auth login wall, catalogue, ledger, orders, payments TEST MODE, provider MOCK, refunds+wallet, rewards, admin/reconciliation, fraud, family gifting, beneficiaries, support, notifications stub, airtime, security. Telegram alerts STUB. No real money.");
});
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, async () => {
    server.close();
    await app.persistence?.flush().catch(() => {});
    await db?.close().catch(() => {});
    process.exit(0);
  });
}
