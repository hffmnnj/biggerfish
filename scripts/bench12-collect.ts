#!/usr/bin/env bun
// BiggerFish 12h benchmark collector (local receipts only; never commit outputs).
// Runs the 24 known-target cases across profiles against one service and saves
// full responses + per-stage receipts + formatted-output sizes for offline
// analysis (weight sweeps, token accounting) without re-spending model calls.
import { parseArgs } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { EVAL_CASES } from "./eval-search-cases.ts";
import { searchOutput, searchContent, toWebSearchResults } from "../packages/opencode-biggerfish/src/format.ts";
import { searchOutput as mcpSearchOutput, searchText as mcpSearchText } from "../packages/mcp-biggerfish/src/format.js";

const { values } = parseArgs({ options: {
  base: { type: "string", default: "http://127.0.0.1:4139" },
  profiles: { type: "string", default: "balanced" },
  out: { type: "string", default: "/var/tmp/james/opencode/bf12/collect" },
  concurrency: { type: "string", default: "2" },
  "interval-ms": { type: "string", default: "1500" },
  limit: { type: "string", default: String(EVAL_CASES.length) },
  label: { type: "string", default: "run" },
}});
const profiles = values.profiles!.split(",").map(s => s.trim()).filter(Boolean);
const concurrency = Math.max(1, Math.min(4, parseInt(values.concurrency!, 10) || 2));
const limit = Math.min(parseInt(values.limit!, 10) || EVAL_CASES.length, EVAL_CASES.length);
const intervalMs = Math.max(0, parseInt(values["interval-ms"]!, 10) || 0);
let paceTail: Promise<void> = Promise.resolve();
let nextStart = 0;
async function pace(): Promise<void> {
  const prev = paceTail;
  let release!: () => void;
  paceTail = new Promise<void>(resolve => { release = resolve; });
  await prev;
  try {
    const wait = nextStart - performance.now();
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    nextStart = performance.now() + intervalMs;
  } finally { release(); }
}
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = `${values.out}/${values.label}-${stamp}`;
await mkdir(outDir, { recursive: true });

function normalized(raw: string) {
  try { const u = new URL(raw); return { host: u.hostname.replace(/^www\./, ""), path: u.pathname.replace(/\/+$/, "") }; }
  catch { return { host: "", path: raw }; }
}
function targetRank(results: any[], target: any): number | null {
  const expected = normalized(target.url);
  const found = results.findIndex(r => {
    const page = normalized(r.url ?? "");
    return page.host === expected.host && (page.path === expected.path || (target.type === "path-prefix" && page.path.startsWith(`${expected.path}/`)));
  });
  return found < 0 ? null : found + 1;
}
function pct(valuesNum: number[], f: number) {
  if (!valuesNum.length) return null;
  const s = [...valuesNum].sort((a, b) => a - b);
  const i = (s.length - 1) * f, lo = Math.floor(i);
  return Math.round(s[lo]! + (s[Math.ceil(i)]! - s[lo]!) * (i - lo));
}

async function runOne(item: any, profile: string) {
  const url = new URL("/v1/search", values.base);
  url.searchParams.set("query", item.query);
  if (item.purpose) url.searchParams.set("purpose", item.purpose);
  if (profile === "native") url.searchParams.set("rerank", "false");
  else url.searchParams.set("profile", profile);
  const start = performance.now();
  let resp: Response | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    await pace();
    resp = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (resp.status !== 429 && resp.status !== 503) break;
    const ra = Number(resp.headers.get("retry-after") ?? "");
    const waitMs = Number.isFinite(ra) && ra > 0 ? ra * 1000 : 5000 * (attempt + 1);
    await new Promise(r => setTimeout(r, Math.min(waitMs, 30_000)));
  }
  const wall_ms = Math.round(performance.now() - start);
  if (!resp!.ok) throw new Error(`${item.id} ${profile}: HTTP ${resp!.status}`);
  const body: any = await resp.json();
  const results = body.results ?? [];
  const ranking = body.ranking ?? {};
  const native = [...results].sort((a, b) => a.original_position - b.original_position);
  const scores: any[] = ranking.scores ?? [];
  const byOrig = new Map(scores.map((s: any) => [s.original_position, s]));
  const liquid = scores.map((s: any) => native[s.original_position - 1]).filter(Boolean)
    .concat(native.filter(r => !byOrig.has(r.original_position)));
  let pluginObj = 0, pluginText = 0, websearch = 0, mcpObj = 0, mcpText = 0;
  try { pluginObj = JSON.stringify(searchOutput(body)).length; } catch {}
  try { pluginText = searchContent(body).length; } catch {}
  try { websearch = JSON.stringify(toWebSearchResults(body)).length; } catch {}
  try { mcpObj = JSON.stringify(mcpSearchOutput(body)).length; } catch {}
  try { mcpText = mcpSearchText(mcpSearchOutput(body)).length; } catch {}
  return {
    case_id: item.id, profile, wall_ms,
    ranks: { tinyfish: targetRank(native, item.target.matcher), liquid: targetRank(liquid, item.target.matcher), returned: targetRank(results, item.target.matcher) },
    n_results: results.length,
    raw_bytes: JSON.stringify(body).length,
    formatted: { plugin_object: pluginObj, plugin_text: pluginText, websearch: websearch, mcp_object: mcpObj, mcp_text: mcpText },
    stages: {
      liquid_ms: ranking.latency_ms ?? null, liquid_reason: ranking.reason ?? null,
      liquid_cost: ranking.usage?.cost ?? null, liquid_tokens: ranking.usage?.input_tokens ?? null,
      ai_ms: ranking.ai?.latency_ms ?? null, ai_reason: ranking.ai?.reason ?? null,
      ai_cost: ranking.ai?.usage?.estimated_cost_usd ?? null, ai_tokens: ranking.ai?.usage?.input_tokens ?? null,
      planner_ms: ranking.query_plan?.latency_ms ?? null, planned: (ranking.query_plan?.planned_queries ?? []).length,
      enrich_ms: ranking.enrichment?.latency_ms ?? null, pages_ok: ranking.enrichment?.pages_ok ?? null,
      pages_req: ranking.enrichment?.pages_requested ?? null, native_fb: ranking.enrichment?.native_fallback_pages ?? null,
      llms_found: ranking.enrichment?.llms_found ?? null, rated: ranking.enrichment?.passages_rated ?? null,
    },
    scores: scores.map((s: any) => ({ orig: s.original_position, relevance: s.relevance, authority: s.authority, combined: s.combined })),
    response_file: null as string | null,
    body,
  };
}

const summary: any[] = [];
for (const profile of profiles) {
  const rows: any[] = [];
  const cases = EVAL_CASES.slice(0, limit);
  for (let i = 0; i < cases.length; i += concurrency) {
    const batch = await Promise.allSettled(cases.slice(i, i + concurrency).map(c => runOne(c, profile)));
    for (const r of batch) {
      if (r.status === "rejected") { console.error("FAIL", String(r.reason)); continue; }
      const row = r.value;
      const fname = `${row.case_id}__${profile}.json`;
      await writeFile(`${outDir}/${fname}`, JSON.stringify(row.body));
      row.response_file = fname;
      delete row.body;
      rows.push(row);
    }
  }
  const mrr = (key: string) => rows.reduce((s, r) => s + (r.ranks[key] && r.ranks[key] <= 10 ? 1 / r.ranks[key] : 0), 0) / Math.max(1, rows.length);
  const hit1 = (key: string) => rows.filter(r => r.ranks[key] === 1).length;
  const sum = (fn: (r: any) => number | null | undefined) => rows.reduce((s, r) => s + (fn(r) ?? 0), 0);
  const agg = {
    profile, n: rows.length, out_dir: outDir,
    hit1: { tinyfish: hit1("tinyfish"), liquid: hit1("liquid"), returned: hit1("returned") },
    mrr10: { tinyfish: +mrr("tinyfish").toFixed(4), liquid: +mrr("liquid").toFixed(4), returned: +mrr("returned").toFixed(4) },
    wall: { p50: pct(rows.map(r => r.wall_ms), .5), p95: pct(rows.map(r => r.wall_ms), .95) },
    enrich_p50: pct(rows.map(r => r.stages.enrich_ms).filter((x: any) => x != null), .5),
    liquid_p50: pct(rows.map(r => r.stages.liquid_ms).filter((x: any) => x != null), .5),
    ai_p50: pct(rows.map(r => r.stages.ai_ms).filter((x: any) => x != null), .5),
    pages_ok: sum(r => r.stages.pages_ok), pages_req: sum(r => r.stages.pages_req),
    native_fb: sum(r => r.stages.native_fb), llms_found: sum(r => r.stages.llms_found), rated: sum(r => r.stages.rated),
    cost_liquid: +sum(r => r.stages.liquid_cost).toFixed(6), cost_ai: +sum(r => r.stages.ai_cost).toFixed(6),
    bytes: {
      raw: sum(r => r.raw_bytes), plugin_object: sum(r => r.formatted.plugin_object),
      plugin_text: sum(r => r.formatted.plugin_text), websearch: sum(r => r.formatted.websearch),
      mcp_object: sum(r => r.formatted.mcp_object), mcp_text: sum(r => r.formatted.mcp_text),
    },
    ai_reasons: rows.reduce((m: any, r) => ((m[r.stages.ai_reason ?? "none"] = (m[r.stages.ai_reason ?? "none"] ?? 0) + 1), m), {}),
    rows,
  };
  summary.push(agg);
  console.log(JSON.stringify({ profile: agg.profile, n: agg.n, hit1: agg.hit1, mrr10: agg.mrr10, wall: agg.wall, enrich_p50: agg.enrich_p50, pages_ok: `${agg.pages_ok}/${agg.pages_req}`, native_fb: agg.native_fb, llms: agg.llms_found, rated: agg.rated, cost_liquid: agg.cost_liquid, cost_ai: agg.cost_ai, bytes: agg.bytes, ai_reasons: agg.ai_reasons }, null, 1));
}
await writeFile(`${outDir}/summary.json`, JSON.stringify(summary, null, 2) + "\n");
console.log("OUT", outDir);
