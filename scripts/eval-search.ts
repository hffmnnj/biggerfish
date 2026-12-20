#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { EVAL_CASES, type EvalCase, type TargetMatcher } from "./eval-search-cases.ts";

const DEFAULT_SEARCH_PROFILE = process.env.BIGGERFISH_SEARCH_PROFILE || "balanced";
const DECISION_MODEL = process.env.BIGGERFISH_DECISION_MODEL || "liquid/d1.3-20261210";
const AI_MODEL = process.env.BIGGERFISH_AI_MODEL || null;
const PROFILES = new Set(["fast", "balanced", "thorough", "deep"]);
const isSearchProfile = (value: string) => PROFILES.has(value);

type RankingReceipt = {
  applied: boolean;
  reason: string;
  fallback: string | null;
  model: string;
  latency_ms: number;
  usage: { input_tokens?: number | null; output_tokens?: number | null; cost?: number | null };
  scores?: { original_position: number }[];
  profile: string;
  ai?: AiReceipt;
  query_plan?: Record<string, unknown>;
  enrichment?: Record<string, unknown>;
};
type AiReceipt = {
  model: string;
  protocol: string;
  reason: string;
  applied: boolean;
  latency_ms: number;
  usage: { input_tokens?: number | null; output_tokens?: number | null; estimated_cost_usd?: number | null };
};

const { values } = parseArgs({ options: {
  base: { type: "string", default: process.env.BIGGERFISH_URL || "http://127.0.0.1:4137" },
  profile: { type: "string", default: DEFAULT_SEARCH_PROFILE },
  limit: { type: "string", default: String(EVAL_CASES.length) },
  concurrency: { type: "string", default: "2" },
  json: { type: "string" },
  help: { type: "boolean", short: "h" },
} });
if (values.help) {
  console.log("bun scripts/eval-search.ts [--base URL] [--profile fast|balanced|thorough|deep] [--limit N] [--concurrency 1..4] [--json PATH]");
  process.exit(0);
}
function integer(value: string, name: string, max: number): number {
  if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > max) throw new Error(`${name} must be 1–${max}`);
  return Number(value);
}
const limit = integer(values.limit!, "limit", EVAL_CASES.length);
const concurrency = integer(values.concurrency!, "concurrency", 4);
const profile = values.profile!;
if (!isSearchProfile(profile)) throw new Error("Unknown search profile");
const endpoint = new URL("/v1/search", values.base);
if (!/^https?:$/.test(endpoint.protocol) || endpoint.username || endpoint.password) throw new Error("Expected a non-credentialed HTTP(S) URL");

type Result = { original_position: number; position: number; url: string };
type SearchResponse = {
  results: Result[];
  ranking: RankingReceipt;
};

function normalized(raw: string) {
  const url = new URL(raw);
  return { host: url.hostname.replace(/^www\./, ""), path: url.pathname.replace(/\/+$/, "") };
}
function targetRank(results: Result[], target: TargetMatcher): number | null {
  const expected = normalized(target.url);
  const found = results.findIndex(result => {
    if (!URL.canParse(result.url)) return false;
    const page = normalized(result.url);
    return page.host === expected.host && (page.path === expected.path ||
      (target.type === "path-prefix" && page.path.startsWith(`${expected.path}/`)));
  });
  return found < 0 ? null : found + 1;
}

async function evaluate(item: EvalCase) {
  const url = new URL(endpoint);
  url.searchParams.set("query", item.query);
  if (item.purpose) url.searchParams.set("purpose", item.purpose);
  url.searchParams.set("profile", profile);
  const start = performance.now();
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(45_000) });
  if (!response.ok) throw new Error(`${item.id}: HTTP ${response.status}`);
  const { results, ranking } = await response.json() as SearchResponse;
  const wall_ms = Math.round(performance.now() - start);
  if (ranking?.model !== DECISION_MODEL || ranking.profile !== profile ||
      (AI_MODEL && profile !== "fast" && ranking.ai?.model && ranking.ai.model !== AI_MODEL)) {
    throw new Error(`${item.id}: response does not match the expected decision model, AI model and profile`);
  }
  const native = [...results].sort((a, b) => a.original_position - b.original_position);
  if (native.some((result, index) => result.original_position !== index + 1 || typeof result.url !== "string") ||
      results.some((result, index) => result.position !== index + 1)) throw new Error(`${item.id}: invalid original/final positions`);
  const scoreIds = ranking.scores?.map(row => row.original_position) ?? [];
  const rerankedIds = new Set(scoreIds);
  if (rerankedIds.size !== scoreIds.length || scoreIds.some(id => !Number.isInteger(id) || !native[id - 1]) ||
      (ranking.applied && !scoreIds.length)) throw new Error(`${item.id}: invalid Liquid score receipt`);
  const liquid = scoreIds.map(id => native[id - 1]!).concat(native.filter(row => !rerankedIds.has(row.original_position)));
  const target = item.target.matcher;
  return {
    case: item,
    candidate_count: results.length,
    ranks: { tinyfish: targetRank(native, target), liquid: targetRank(liquid, target), returned: targetRank(results, target) },
    wall_ms,
    liquid: { reason: ranking.reason, latency_ms: ranking.latency_ms, cost_usd: ranking.usage.cost ?? null },
    ai: ranking.ai ?? null,
    query_plan: ranking.query_plan ?? null,
    enrichment: ranking.enrichment ?? null,
  };
}
type Row = Awaited<ReturnType<typeof evaluate>>;
const rows: Row[] = [];
for (let i = 0; i < limit; i += concurrency) {
  const batch = await Promise.allSettled(EVAL_CASES.slice(i, Math.min(i + concurrency, limit)).map(evaluate));
  for (const result of batch) {
    if (result.status === "rejected") throw result.reason;
    rows.push(result.value);
  }
}
function metrics(order: keyof Row["ranks"]) {
  const ranks = rows.map(row => row.ranks[order] ?? Infinity);
  return {
    hit_at_1: ranks.filter(rank => rank === 1).length,
    hit_at_3: ranks.filter(rank => rank <= 3).length,
    mrr_at_10: ranks.reduce((sum, rank) => sum + (rank <= 10 ? 1 / rank : 0), 0) / rows.length,
  };
}
function timings(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const percentile = (fraction: number) => {
    const index = (sorted.length - 1) * fraction;
    const low = Math.floor(index);
    return Math.round(sorted[low]! + (sorted[Math.ceil(index)]! - sorted[low]!) * (index - low));
  };
  return { p50_ms: percentile(.5), p95_ms: percentile(.95) };
}
function cost(values: (number | null)[]) {
  const known = values.filter((value): value is number => value !== null);
  const sum = known.reduce((total, value) => total + value, 0);
  return { known: known.length, unknown: values.length - known.length, sum_usd: sum, mean_usd: known.length ? sum / known.length : null };
}
const summary = {
  generated_at: new Date().toISOString(), profile, models: { liquid: DECISION_MODEL, ai: AI_MODEL ?? rows.find(row => row.ai?.model)?.ai?.model ?? null }, n: rows.length,
  candidate_pool_hits: rows.filter(row => row.ranks.tinyfish !== null).length,
  metrics: { tinyfish: metrics("tinyfish"), liquid: metrics("liquid"), returned: metrics("returned") },
  ai_outcomes: rows.reduce<Record<string, number>>((outcomes, row) => {
    const reason = row.ai?.reason ?? "not_returned";
    outcomes[reason] = (outcomes[reason] ?? 0) + 1;
    return outcomes;
  }, {}),
  latency: { wall: timings(rows.map(row => row.wall_ms)), liquid: timings(rows.map(row => row.liquid.latency_ms)), ai: timings(rows.map(row => row.ai?.latency_ms ?? 0)) },
  liquid_cost: cost(rows.map(row => row.liquid.cost_usd)),
  ai_catalog_estimate: cost(rows.map(row => profile === "fast" ? 0 : row.ai?.usage.estimated_cost_usd ?? null)),
};
if (values.json) await Bun.write(values.json, JSON.stringify({ ...summary, cases: rows }, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));