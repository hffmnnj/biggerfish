import { homedir } from "node:os";
import { join } from "node:path";

export const MODEL_ID = "liquid/d1.2-20261116";
export const OPENROUTER_DECISIONS_ENDPOINT = "https://openrouter.ai/api/alpha/decisions";
export const TINYFISH_SEARCH_ENDPOINT = "https://api.search.tinyfish.ai";
export const TINYFISH_FETCH_ENDPOINT = "https://api.fetch.tinyfish.ai";

/** Versioned ranking policy. Changing any value requires re-probing the rubric and updating RERANK_RUBRIC. */
export const RERANK_RUBRIC = "biggerfish-rerank-v1";
export const RELEVANCE_WEIGHT = 0.55;
export const AUTHORITY_WEIGHT = 0.45;
export const MAX_RERANK_RESULTS = 12;

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 4137;
export const DEFAULT_DECISION_TIMEOUT_MS = 4000;
export const DEFAULT_SEARCH_TIMEOUT_MS = 25_000;
export const DEFAULT_FETCH_TIMEOUT_MS = 115_000;

export interface ServerConfig {
  host: string;
  port: number;
  configDir: string;
  rerankEnabled: boolean;
  decisionTimeoutMs: number;
  searchTimeoutMs: number;
  fetchTimeoutMs: number;
  openRouterEndpoint: string;
  tinyfishSearchEndpoint: string;
  tinyfishFetchEndpoint: string;
  tinyfishKeyFile: string;
  openRouterKeyFile: string;
}

export function resolveConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode-v2");
}

function integerEnv(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} must be an integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} must be between ${min} and ${max}`);
  return value;
}

export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const configDir = resolveConfigDir(env);
  const rerankSetting = (env.BIGGERFISH_RERANK ?? "").trim().toLowerCase();
  if (rerankSetting && rerankSetting !== "on" && rerankSetting !== "off") {
    throw new Error("BIGGERFISH_RERANK must be 'on' or 'off'");
  }
  return {
    host: env.BIGGERFISH_HOST?.trim() || DEFAULT_HOST,
    port: integerEnv(env, "BIGGERFISH_PORT", DEFAULT_PORT, 1, 65535),
    configDir,
    rerankEnabled: rerankSetting !== "off",
    decisionTimeoutMs: integerEnv(env, "BIGGERFISH_DECISION_TIMEOUT_MS", DEFAULT_DECISION_TIMEOUT_MS, 250, 30_000),
    searchTimeoutMs: DEFAULT_SEARCH_TIMEOUT_MS,
    fetchTimeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
    openRouterEndpoint: OPENROUTER_DECISIONS_ENDPOINT,
    tinyfishSearchEndpoint: TINYFISH_SEARCH_ENDPOINT,
    tinyfishFetchEndpoint: TINYFISH_FETCH_ENDPOINT,
    tinyfishKeyFile: env.BIGGERFISH_TINYFISH_KEY_FILE?.trim() || join(configDir, "secrets", "tinyfish.key"),
    openRouterKeyFile: env.BIGGERFISH_OPENROUTER_KEY_FILE?.trim() || join(configDir, "secrets", "openrouter-jev-router.key"),
  };
}
