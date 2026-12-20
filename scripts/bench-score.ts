#!/usr/bin/env bun
// Summarize scripts/bench-answers.ts JSONL receipts; raw evidence is read-only.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const USAGE = "bun scripts/bench-score.ts FILE.jsonl [--allow-incomplete] [--bootstrap 2000] [--seed 20261219]";
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  "allow-incomplete": { type: "boolean", default: false },
  bootstrap: { type: "string", default: "2000" }, seed: { type: "string", default: "20261219" }, help: { type: "boolean", short: "h" },
} });
if (values.help || positionals.length !== 1) { console.error(USAGE); process.exit(values.help ? 0 : 2); }
type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const nonneg = (v: unknown): number | null => isNum(v) && v >= 0 ? v : null;
const round = (x: number, digits = 6) => Number(x.toFixed(digits));
function fail(message: string): never { throw new Error(message); }
const intArg = (raw: string, name: string, min: number, max: number) => {
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  return n >= min && n <= max ? n : fail(`${name} must be an integer ${min}..${max}`);
};
const allowIncomplete = values["allow-incomplete"]!, resamples = intArg(values.bootstrap!, "bootstrap", 1, 1_000_000);
const seed = intArg(values.seed!, "seed", 0, 0xffffffff), file = positionals[0]!;
function quantile(xs: number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b), pos = (s.length - 1) * p, lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo]! + (s[hi]! - s[lo]!) * (pos - lo);
}
const timing = (xs: number[]) => ({ n: xs.length, p50: xs.length ? round(quantile(xs, 0.5), 2) : null, p95: xs.length ? round(quantile(xs, 0.95), 2) : null });
function makeRng(initial: number) {
  let state = initial >>> 0;
  return () => { state = (state + 0x6d2b79f5) >>> 0; let t = Math.imul(state ^ (state >>> 15), state | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const rand = makeRng(seed);

const records: Obj[] = [];
readFileSync(file, "utf8").split(/\r?\n/).forEach((line, index) => {
  if (!line.trim()) return;
  let parsed: unknown;
  try { parsed = JSON.parse(line); } catch { fail(`invalid JSON on line ${index + 1}`); }
  if (!isObj(parsed)) fail(`non-object record on line ${index + 1}`);
  records.push(parsed);
});
const run = records.find(record => record.type === "run") ?? fail("missing run record");
if (!Array.isArray(run.arms) || !run.arms.length || run.arms.some((arm: unknown) => typeof arm !== "string")) fail("invalid run arms");
const arms = [...new Set<string>(run.arms)], fixtureCount = nonneg(run.fixture_count);
if (fixtureCount === null || !Number.isInteger(fixtureCount) || fixtureCount < 1) fail("invalid run fixture_count");
const declaredFixtures = new Map<string, string>();
for (const record of records) {
  if (record.type !== "fixture") continue;
  const item: unknown = record.fixture;
  if (!isObj(item) || typeof item.id !== "string" || typeof item.kind !== "string" ||
      declaredFixtures.has(item.id)) fail("invalid or duplicate fixture receipt");
  declaredFixtures.set(item.id, item.kind);
}
if (declaredFixtures.size > fixtureCount) fail("too many declared fixtures");

type Task = { id: string; kind: string; status: string; duration_ms: number | null; searches: number; fetches: number; judgment: unknown };
type Bucket = {
  kind: string; scheduled: number; graded: number; partial: number; failed: number; ungraded: number; scoreSum: number;
  wall: number[]; searches: number; fetches: number; searchDur: number[]; searchQueue: number[]; searchErrors: number;
  fetchDur: number[]; fetchErrors: number; observedCost: number; observedKnown: number; observedUnknown: number;
  aiCost: number; aiKnown: number; aiUnknown: number; plannerCost: number; plannerKnown: number; plannerUnknown: number;
  enrichSearches: number; enrichPagesRequested: number; enrichPagesOk: number; enrichNativePages: number; enrichLlmsFound: number;
  firecrawlCredits: number; firecrawlKnown: number; firecrawlUnknown: number;
};
type ArmStat = { tasks: Map<string, Task>; missing: number; buckets: Map<string, Bucket>; scores: Map<string, number> };
const armStats = new Map<string, ArmStat>(), armTasks = new Map<string, Map<string, Task>>(arms.map(arm => [arm, new Map()])), kindById = new Map<string, string>();
for (const record of records) {
  if (record.type !== "arm") continue;
  if (typeof record.arm !== "string" || !armTasks.has(record.arm)) fail(`unknown arm in arm record: ${String(record.arm)}`);
  if (typeof record.id !== "string" || typeof record.kind !== "string") fail("arm record missing id/kind");
  if (declaredFixtures.size && declaredFixtures.get(record.id) !== record.kind) {
    fail(`arm record does not match a declared fixture: ${record.arm}/${record.id}`);
  }
  if (!["complete", "partial", "failed"].includes(record.status)) fail(`invalid status for ${record.arm}/${record.id}`);
  const tasks = armTasks.get(record.arm)!;
  if (tasks.has(record.id)) fail(`duplicate arm record ${record.arm}/${record.id}`);
  tasks.set(record.id, { id: record.id, kind: record.kind, status: record.status, duration_ms: nonneg(record.duration_ms),
    searches: nonneg(record.searches) ?? 0, fetches: nonneg(record.fetches) ?? 0, judgment: record.judgment });
  if (!kindById.has(record.id)) kindById.set(record.id, record.kind);
}
function bucketFor(stat: ArmStat, kind: string): Bucket {
  const existing = stat.buckets.get(kind);
  if (existing) return existing;
  const bucket: Bucket = { kind, scheduled: 0, graded: 0, partial: 0, failed: 0, ungraded: 0, scoreSum: 0, wall: [], searches: 0, fetches: 0,
    searchDur: [], searchQueue: [], searchErrors: 0, fetchDur: [], fetchErrors: 0, observedCost: 0, observedKnown: 0, observedUnknown: 0,
    aiCost: 0, aiKnown: 0, aiUnknown: 0, plannerCost: 0, plannerKnown: 0, plannerUnknown: 0,
    enrichSearches: 0, enrichPagesRequested: 0, enrichPagesOk: 0, enrichNativePages: 0, enrichLlmsFound: 0,
    firecrawlCredits: 0, firecrawlKnown: 0, firecrawlUnknown: 0 };
  stat.buckets.set(kind, bucket); return bucket;
}
let unaccountedMissing = 0, ungradedTotal = 0;
for (const arm of arms) {
  const tasks = armTasks.get(arm)!, missing = fixtureCount - tasks.size;
  if (missing < 0) fail(`extra arm records for ${arm}`);
  unaccountedMissing += missing;
  const stat: ArmStat = { tasks, missing, buckets: new Map(), scores: new Map() };
  armStats.set(arm, stat);
  for (const task of tasks.values()) {
    const bucket = bucketFor(stat, task.kind);
    bucket.scheduled++;
    if (task.duration_ms !== null) bucket.wall.push(task.duration_ms);
    bucket.searches += task.searches; bucket.fetches += task.fetches;
    if (task.status === "failed") bucket.failed++;
    if (task.status === "partial") bucket.partial++;
    if (task.kind !== "deepsearchqa" && task.kind !== "browsecomp") continue;
    let valid = true, score = 0;
    if (task.status !== "failed") {
      const judgment = isObj(task.judgment) ? task.judgment : null;
      if (!judgment) valid = false;
      else if (task.kind === "deepsearchqa") {
        const matched = Array.isArray(judgment.matched_expected) ? judgment.matched_expected.length : null;
        const absent = Array.isArray(judgment.missing_expected) ? judgment.missing_expected.length : null;
        const extra = Array.isArray(judgment.incorrect_extra) ? judgment.incorrect_extra.length : null;
        if (matched === null || absent === null || extra === null) valid = false;
        else { const denom = 2 * matched + absent + extra; score = denom ? (2 * matched) / denom : 0; }
      } else if (typeof judgment.correct === "boolean") score = judgment.correct ? 1 : 0;
      else valid = false;
    }
    if (task.status !== "failed") { if (valid) bucket.graded++; else { bucket.ungraded++; ungradedTotal++; } }
    bucket.scoreSum += score; stat.scores.set(task.id, score);
  }
}
const incompleteReasons: string[] = [];
if (unaccountedMissing) incompleteReasons.push(`unaccounted_missing=${unaccountedMissing}`);
if (ungradedTotal) incompleteReasons.push(`ungraded=${ungradedTotal}`);
if (incompleteReasons.length && !allowIncomplete) fail(`incomplete evidence (${incompleteReasons.join(", ")}); pass --allow-incomplete to label observed-only scores`);

const NOT_ATTEMPTED_AI = new Set(["disabled_by_request", "disabled_by_server", "too_few_results", "openrouter_key_missing", "liquid_unavailable", "busy"]);
function stageCost(stage: Obj): number | null {
  const usage = isObj(stage.usage) ? stage.usage : null, ranking = isObj(stage.ranking) ? stage.ranking : null;
  const primary = nonneg(stage.cost_usd) ?? nonneg(usage?.cost) ?? nonneg(ranking && isObj(ranking.usage) ? ranking.usage.cost : null);
  const followup = ranking && isObj(ranking.followup) ? nonneg(ranking.followup.decision_cost_usd) : null;
  return primary !== null && followup !== null ? primary + followup : primary ?? followup;
}
function addObserved(bucket: Bucket, cost: number | null) {
  if (cost === null) bucket.observedUnknown++; else { bucket.observedCost += cost; bucket.observedKnown++; }
}
for (const stage of records) {
  if (stage.type !== "stage") continue;
  if (typeof stage.arm !== "string" || !armStats.has(stage.arm)) fail(`unknown arm in stage record: ${String(stage.arm)}`);
  if (typeof stage.id !== "string") fail("stage record missing id");
  if (!["search", "fetch", "reader", "judge", "native"].includes(stage.stage)) continue;
  const stat = armStats.get(stage.arm)!, bucket = bucketFor(stat, kindById.get(stage.id) ?? stat.tasks.get(stage.id)?.kind ?? "unknown");
  if (stage.stage === "search") {
    if (isNum(stage.duration_ms)) bucket.searchDur.push(stage.duration_ms);
    if (isNum(stage.queue_ms)) bucket.searchQueue.push(stage.queue_ms);
    if (stage.status === "failed") bucket.searchErrors++;
    addObserved(bucket, stageCost(stage));
    const ai = isObj(stage.ranking) && isObj(stage.ranking.ai) ? stage.ranking.ai : isObj(stage.ranking) && isObj(stage.ranking.muse) ? stage.ranking.muse : null;
    if (ai) {
      const estimate = nonneg(isObj(ai.usage) ? ai.usage.estimated_cost_usd : null);
      if (estimate !== null) { bucket.aiCost += estimate; bucket.aiKnown++; }
      else if (!NOT_ATTEMPTED_AI.has(String(ai.reason))) bucket.aiUnknown++;
    }
    const planner = isObj(stage.ranking) && isObj(stage.ranking.query_plan) ? stage.ranking.query_plan : null;
    if (planner && planner.reason === "planned") {
      const estimate = nonneg(planner.cost_usd);
      if (estimate !== null) { bucket.plannerCost += estimate; bucket.plannerKnown++; } else bucket.plannerUnknown++;
    }
    const enrichment = isObj(stage.ranking) && isObj(stage.ranking.enrichment) ? stage.ranking.enrichment : null;
    if (enrichment && enrichment.enabled === true) {
      bucket.enrichSearches++;
      bucket.enrichPagesRequested += nonneg(enrichment.pages_requested) ?? 0;
      bucket.enrichPagesOk += nonneg(enrichment.pages_ok) ?? 0;
      bucket.enrichNativePages += nonneg(enrichment.native_fallback_pages) ?? 0;
      bucket.enrichLlmsFound += nonneg(enrichment.llms_found) ?? 0;
    }
    if (stage.arm === "firecrawl") {
      const credits = nonneg(stage.usage) ?? nonneg(isObj(stage.usage) ? stage.usage.creditsUsed : null) ?? nonneg(stage.creditsUsed);
      if (credits !== null) { bucket.firecrawlCredits += credits; bucket.firecrawlKnown++; } else bucket.firecrawlUnknown++;
    }
  } else if (stage.stage === "fetch") {
    if (isNum(stage.duration_ms)) bucket.fetchDur.push(stage.duration_ms);
    if (typeof stage.status === "string" && stage.status !== "ok") bucket.fetchErrors++;
  } else if (stage.stage === "reader" || stage.stage === "judge" || stage.stage === "native") addObserved(bucket, stageCost(stage));
}
function pairedDelta(candidate: ArmStat, baseline: ArmStat, kind: string): Obj | null {
  const diffs: number[] = [];
  for (const [id, score] of candidate.scores) {
    if (candidate.tasks.get(id)?.kind !== kind || baseline.tasks.get(id)?.kind !== kind) continue;
    const other = baseline.scores.get(id);
    if (other !== undefined) diffs.push(score - other);
  }
  if (!diffs.length) return null;
  const mean = diffs.reduce((sum, value) => sum + value, 0) / diffs.length, samples: number[] = [];
  for (let roundIndex = 0; roundIndex < resamples; roundIndex++) {
    let sum = 0;
    for (let i = 0; i < diffs.length; i++) sum += diffs[Math.floor(rand() * diffs.length)]!;
    samples.push(sum / diffs.length);
  }
  return { n: diffs.length, delta: round(mean), ci95: [round(quantile(samples, 0.025)), round(quantile(samples, 0.975))],
    confidence: 0.95, method: "seeded paired percentile bootstrap", seed, resamples, conditional_on_sample: true };
}
const paired: Obj = {};
for (const baselineName of ["tinyfish", "biggerfish"]) {
  const candidate = armStats.get("candidate"), baseline = armStats.get(baselineName), comparisons: Obj = {};
  if (!candidate || !baseline) continue;
  for (const kind of ["deepsearchqa", "browsecomp"]) { const result = pairedDelta(candidate, baseline, kind); if (result) comparisons[kind] = result; }
  if (Object.keys(comparisons).length) paired[`candidate_vs_${baselineName}`] = comparisons;
}
const complete = incompleteReasons.length === 0;
function summarizeBucket(bucket: Bucket): Obj {
  const scheduled = bucket.scheduled;
  const output: Obj = { scheduled, graded: bucket.graded, partial: bucket.partial, failed: bucket.failed };
  if (bucket.ungraded) output.ungraded = bucket.ungraded;
  if (bucket.kind === "deepsearchqa") output.item_set_f1 = scheduled ? round(bucket.scoreSum / scheduled) : null;
  if (bucket.kind === "browsecomp") output.exact_accuracy = scheduled ? round(bucket.scoreSum / scheduled) : null;
  output.wall_ms = timing(bucket.wall);
  output.searches = { total: bucket.searches, per_task_mean: scheduled ? round(bucket.searches / scheduled, 3) : null,
    errors: bucket.searchErrors, duration_ms: timing(bucket.searchDur), queue_ms: timing(bucket.searchQueue) };
  output.fetches = { total: bucket.fetches, per_task_mean: scheduled ? round(bucket.fetches / scheduled, 3) : null,
    non_ok: bucket.fetchErrors, duration_ms: timing(bucket.fetchDur) };
  output.cost = { observed_usd: round(bucket.observedCost, 10), observed_known: bucket.observedKnown, observed_unknown: bucket.observedUnknown,
    ai_estimated_usd: round(bucket.aiCost, 10), ai_known: bucket.aiKnown, ai_unknown: bucket.aiUnknown,
    planner_estimated_usd: round(bucket.plannerCost, 10), planner_known: bucket.plannerKnown, planner_unknown: bucket.plannerUnknown,
    firecrawl_credits: round(bucket.firecrawlCredits, 4), firecrawl_known: bucket.firecrawlKnown, firecrawl_unknown: bucket.firecrawlUnknown };
  output.enrichment = { searches: bucket.enrichSearches, pages_requested: bucket.enrichPagesRequested, pages_ok: bucket.enrichPagesOk,
    native_fallback_pages: bucket.enrichNativePages, llms_found: bucket.enrichLlmsFound };
  return output;
}
const armsOut: Obj = {};
for (const arm of arms) {
  const stat = armStats.get(arm)!, components: Obj = {};
  for (const kind of [...stat.buckets.keys()].sort()) components[kind] = summarizeBucket(stat.buckets.get(kind)!);
  armsOut[arm] = arm === "openai-native"
    ? { native_bundle: true, comparability: "separate reader+search bundle", native_policy: typeof run.native_policy === "string" ? run.native_policy : null, unaccounted_missing: stat.missing, components }
    : { native_bundle: false, comparability: "shared reader+tool harness", unaccounted_missing: stat.missing, components };
}
let aaScale: Obj | undefined;
const candidate = armStats.get("candidate"), tinyfish = armStats.get("tinyfish"), vsTinyfish = paired.candidate_vs_tinyfish;
if (complete && candidate && tinyfish && isObj(vsTinyfish) && isObj(vsTinyfish.deepsearchqa) && isObj(vsTinyfish.browsecomp)) {
  const bothComplete = ["deepsearchqa", "browsecomp"].every(kind => {
    const cb = candidate.buckets.get(kind), tb = tinyfish.buckets.get(kind), pair = vsTinyfish[kind];
    return !!cb && !!tb && cb.scheduled > 0 && tb.scheduled > 0 && cb.ungraded === 0 && tb.ungraded === 0 && pair.n === cb.scheduled && pair.n === tb.scheduled;
  });
  if (bothComplete) {
    const dsqaDelta = vsTinyfish.deepsearchqa.delta, browseDelta = vsTinyfish.browsecomp.delta;
    aaScale = { conditional: true, official: false, anchor_tinyfish_aa_index: 71.167,
      public_deltas_points: { deepsearchqa: round(dsqaDelta * 100, 4), browsecomp: round(browseDelta * 100, 4) },
      estimate: round(71.167 + (dsqaDelta * 100 + browseDelta * 100) / 3, 3),
      assumption: "zero private AA-Omniscience change; public DSQA/BrowseComp deltas weighted equally at 1/3 on AA points",
      caveat: "Exploratory arithmetic conditional on this sample; not an official ranking, confidence interval, or empirical claim about benchmark transfer." };
  }
}
const output: Obj = { type: "bench-score", source: file, model: typeof run.model === "string" ? run.model : null,
  fixture_count: fixtureCount, allow_incomplete: allowIncomplete, complete, arms: armsOut, paired };
if (!complete) {
  output.incomplete_label = "INCOMPLETE EVIDENCE: counts/scores cover observed records only; ungraded tasks count as zero";
  output.incomplete_reasons = incompleteReasons;
  if (unaccountedMissing) output.unaccounted_missing = unaccountedMissing;
  if (ungradedTotal) output.ungraded = ungradedTotal;
}
if (aaScale) output.aa_scale_extrapolation = aaScale;
output.notes = [
  "Failures are zero in scheduled denominators; valid partials are graded and included.",
  "Paired bootstrap intervals are seeded, conditional on the sampled paired tasks, and imply no benchmark-transfer confidence.",
  "OpenAI native is a separate reader+search bundle, not a provider-swap arm.",
  ...(complete ? [] : ["Incomplete evidence: do not read scores as full-sample results."]),
  ...(aaScale ? ["AA-scale extrapolation is optional conditional arithmetic, not an official Artificial Analysis ranking."] : []),
];
console.log(JSON.stringify(output, null, 2));
