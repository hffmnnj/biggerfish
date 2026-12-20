import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SEARCH_PROFILE, isSearchProfile, type SearchProfile } from "./presets.ts";

export const MODEL_ID = "liquid/d1.3-20261210";
export const MUSE_MODEL_ID = "meta/muse-ember-1.1";
export const OPENROUTER_CHAT_ORIGIN = "https://openrouter.ai/api/v1";
export const OPENROUTER_DECISIONS_ENDPOINT = "https://openrouter.ai/api/alpha/decisions";
export const TINYFISH_SEARCH_ENDPOINT = "https://api.search.tinyfish.ai";
export const TINYFISH_FETCH_ENDPOINT = "https://api.fetch.tinyfish.ai";

/** Versioned ranking policy. Changing any value requires re-probing the rubric and updating RERANK_RUBRIC. */
export const RERANK_RUBRIC = "biggerfish-rerank-v2";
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
  museEnabled: boolean;
  followupMode: "off" | "opt-in" | "on";
  searchProfile: SearchProfile;
  museTimeoutMs?: number;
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
  const museMode = env.BIGGERFISH_MUSE?.trim().toLowerCase() || "on";
  if (museMode !== "on" && museMode !== "off") {
    throw new Error("BIGGERFISH_MUSE must be 'on' or 'off'");
  }
  const followupMode = env.BIGGERFISH_FOLLOWUP?.trim().toLowerCase() || "opt-in";
  if (followupMode !== "off" && followupMode !== "opt-in" && followupMode !== "on") {
    throw new Error("BIGGERFISH_FOLLOWUP must be 'off', 'opt-in', or 'on'");
  }
  const searchProfile = env.BIGGERFISH_SEARCH_PROFILE?.trim() || DEFAULT_SEARCH_PROFILE;
  if (!isSearchProfile(searchProfile)) {
    throw new Error("BIGGERFISH_SEARCH_PROFILE must be fast, balanced, thorough, or deep");
  }
  return {
    host: env.BIGGERFISH_HOST?.trim() || DEFAULT_HOST,
    port: integerEnv(env, "BIGGERFISH_PORT", DEFAULT_PORT, 1, 65535),
    configDir,
    rerankEnabled: rerankSetting !== "off",
    museEnabled: museMode !== "off",
    followupMode,
    searchProfile,
    museTimeoutMs: env.BIGGERFISH_MUSE_TIMEOUT_MS ? integerEnv(env, "BIGGERFISH_MUSE_TIMEOUT_MS", 7_000, 250, 7_000) : undefined,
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
