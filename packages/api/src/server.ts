import { loadServerConfig, MODEL_ID, MUSE_MODEL_ID, RERANK_RUBRIC } from "./config.ts";
import { createHandler } from "./handler.ts";
import { loadKeys } from "./keys.ts";

const config = loadServerConfig(process.env);
const keys = await loadKeys({ tinyfish: config.tinyfishKeyFile, openrouter: config.openRouterKeyFile }, process.env);
const handler = createHandler({
  config,
  keys,
  logEvent: (event) => console.error(JSON.stringify(event)),
});

const server = Bun.serve({
  hostname: config.host,
  port: config.port,
  idleTimeout: 180,
  fetch: handler,
});

console.error(JSON.stringify({
  event: "biggerfish.started",
  host: config.host,
  port: config.port,
  model: config.rerankEnabled ? MODEL_ID : "disabled",
  rubric: RERANK_RUBRIC,
  rerank_enabled: config.rerankEnabled,
  muse_model: config.museEnabled ? MUSE_MODEL_ID : "disabled",
  search_profile: config.searchProfile,
  tinyfish_key: keys.tinyfish ? "loaded" : "missing",
  openrouter_key: keys.openrouter ? "loaded" : "missing",
}));

function shutdown(): void {
  server.stop(true);
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
