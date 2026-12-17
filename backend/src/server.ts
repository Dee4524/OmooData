import { loadConfig } from "./config.ts";
import { createApp } from "./http/app.ts";

const config = loadConfig();
const { server } = createApp(config);
server.listen(config.port, config.host, () => {
  console.log(`omoodata-backend listening on http://${config.host}:${config.port} (${config.nodeEnv})`);
  console.log("Pieces 1-11: auth login wall, catalogue, ledger, orders, payments TEST MODE, provider MOCK, refunds+wallet, rewards, admin/reconciliation, fraud. Telegram alerts STUB. No real money.");
});
