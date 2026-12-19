import { loadServerConfig } from "./config.ts";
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
  model: config.rerankEnabled ? "liquid/d1.2-20261116" : "disabled",
  rubric: "biggerfish-rerank-v1",
  rerank_enabled: config.rerankEnabled,
  tinyfish_key: keys.tinyfish ? "loaded" : "missing",
  openrouter_key: keys.openrouter ? "loaded" : "missing",
}));

function shutdown(): void {
  server.stop(true);
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
