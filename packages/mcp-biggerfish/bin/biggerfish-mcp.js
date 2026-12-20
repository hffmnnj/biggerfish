#!/usr/bin/env node
import { runCli } from "../src/server.js";

runCli(process.argv.slice(2)).catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`biggerfish-mcp: ${message}`);
  process.exitCode = 1;
});
