import { loadConfig } from "./config.ts";
import { createApp } from "./http/app.ts";
import { createPgExecutor } from "./db/pg.ts";

const config = loadConfig();
// Stage 5: DATABASE_URL (Railway Postgres) -> health checks the DB.
// Services still run in-memory until the per-service repository swap;
// migrations run pre-deploy (npm run migrate:apply).
const db = config.databaseUrl ? await createPgExecutor(config.databaseUrl) : null;
const { server } = createApp(config, undefined, db ? { dbHealth: () => db.health() } : {});
server.listen(config.port, config.host, () => {
  console.log(`omoodata-backend listening on http://${config.host}:${config.port} (${config.nodeEnv})`);
  console.log(`database: ${db ? "postgres (health-checked)" : "in-memory (no DATABASE_URL)"}`);
  console.log("Pieces 1-15: auth login wall, catalogue, ledger, orders, payments TEST MODE, provider MOCK, refunds+wallet, rewards, admin/reconciliation, fraud, family gifting, beneficiaries, support, notifications stub, airtime, security. Telegram alerts STUB. No real money.");
});
