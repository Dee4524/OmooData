import { loadConfig } from "./config.ts";
import { createApp } from "./http/app.ts";

const config = loadConfig();
const { server } = createApp(config);
server.listen(config.port, config.host, () => {
  console.log(`omoodata-backend listening on http://${config.host}:${config.port} (${config.nodeEnv})`);
  console.log("Pieces 1-3 skeleton: health, auth login wall, catalogue. No real money.");
});
