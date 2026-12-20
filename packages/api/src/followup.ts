import { MAX_RERANK_RESULTS, type ServerConfig } from "./config.ts";
import { RequestAbortedError } from "./errors.ts";
import { rerankResults, type RankingReceipt } from "./rerank.ts";
import { searchTinyfish, type SearchResult } from "./tinyfish.ts";
import type { SearchInput } from "./validate.ts";

const MAX_NEW_RESULTS = 3;
const MAX_FOLLOWUP_MS = 2_800;
const MAX_ACTIVE = 4;
const FOLLOWUP_POLICY = "facet-v1";
const stopWords = new Set("about an and are by did does find for from how in is it of on or that the this to was were what when where which who with".split(" "));

type Reason = "off" | "unsupported_request" | "unavailable" | "sufficient_evidence" | "no_plan" | "invalid_plan" |
  "busy" | "timeout" | "upstream_error" | "no_new_results" | "ranking_unavailable" | "no_useful_results" | "added";

export type FollowupReceipt = {
  policy: typeof FOLLOWUP_POLICY;
  reason: Reason;
  attempted: boolean;
  added: number;
  latency_ms: number;
  query?: string;
  decision_cost_usd?: number | null;
  novel_candidates?: number;
};

export function followupReceipt(reason: Reason): FollowupReceipt {
  return { policy: FOLLOWUP_POLICY, reason, attempted: false, added: 0, latency_ms: 0 };
}

export function supportsFollowup(input: SearchInput): boolean {
  return input.rerank && (input.page ?? 0) === 0 && input.fetch === undefined;
}

function terms(text: string): string[] {
  return (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(word => !stopWords.has(word));
}

function validRewrite(rewrite: string, input: SearchInput): string | undefined {
  if (/[\p{Cc}\p{Cf}]/u.test(rewrite)) return;
  const query = rewrite.trim().replace(/\s+/g, " ");
  if (query.length < 5 || query.length > 200 ||
      /https?:|:\/\/|\bwww\.|\b(?:site|inurl|intitle|filetype|link|cache|before|after):/i.test(query)) return;
  const original = terms(input.query);
  const rewritten = terms(query);
  const sameTerms = (a: string[], b: string[]) => [...new Set(a)].sort().join(" ") === [...new Set(b)].sort().join(" ");
  if (!rewritten.length || sameTerms(original, rewritten)) return;
  const overlap = new Set(rewritten.filter(word => original.includes(word)));
  if (overlap.size < Math.min(2, new Set(original).size) || !overlap.size) return;
  return query;
}

function sourceKey(raw: string): string | undefined {
  try {
    const url = new URL(raw);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$)/i.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    return `${url.host.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}${url.search}`;
  } catch {
    return;
  }
}

type FollowupInput = {
  input: SearchInput;
  first: SearchResult[];
  ranking: RankingReceipt;
  rewrite?: string;
  tinyfishKey: string;
  openRouterKey?: string;
  signal: AbortSignal;
};

export function createFollowupSearch(config: ServerConfig, fetchImpl: typeof fetch, now: () => number) {
  let active = 0;
  return async ({ input, first, ranking, rewrite, tinyfishKey, openRouterKey, signal }: FollowupInput) => {
    const keep = (receipt: FollowupReceipt) => ({ results: first, receipt });
    if (!ranking.applied || !openRouterKey) return keep(followupReceipt("unavailable"));
    const relevant = ranking.scores?.map(row => row.relevance) ?? [];
    if (relevant.some(score => score >= 2.75) && relevant.filter(score => score >= 2.4).length >= 2) {
      return keep(followupReceipt("sufficient_evidence"));
    }
    if (rewrite === undefined) return keep(followupReceipt("no_plan"));
    const query = validRewrite(rewrite, input);
    if (!query) return keep(followupReceipt("invalid_plan"));
    if (signal.aborted) throw new RequestAbortedError();
    if (active >= MAX_ACTIVE) return keep(followupReceipt("busy"));

    active++;
    const start = performance.now();
    const deadline = AbortSignal.timeout(MAX_FOLLOWUP_MS);
    const roundSignal = AbortSignal.any([signal, deadline]);
    const receipt = (reason: Reason, cost?: number | null): FollowupReceipt => ({
      policy: FOLLOWUP_POLICY, reason, attempted: true, added: 0, query,
      latency_ms: Math.round(performance.now() - start), decision_cost_usd: cost,
    });
    try {
      const followup = await searchTinyfish({ ...input, query, page: 0, fetch: undefined }, tinyfishKey, config.tinyfishSearchEndpoint, {
        fetchImpl, signal: roundSignal, timeoutMs: Math.min(MAX_FOLLOWUP_MS, config.searchTimeoutMs),
      });
      const seen = new Set(first.map(row => sourceKey(row.url)));
      const novel: (SearchResult & { followup_position: number })[] = [];
      for (const [index, result] of followup.results.entries()) {
        const key = sourceKey(result.url);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        novel.push({ ...result, original_position: undefined, followup_position: index + 1 });
        if (novel.length >= 5) break;
      }
      if (!novel.length) return keep(receipt("no_new_results"));
      const initialHead = first.slice(0, MAX_RERANK_RESULTS - novel.length);
      const compared = await rerankResults({
        results: initialHead.concat(novel), query: input.query,
        purpose: [
          input.purpose,
          "Find credible evidence for the original search. It is useful if a page provides a concrete data point, primary record, or reference needed for one part of the question; it need not give the entire final answer.",
        ].filter(Boolean).join(" "),
        openRouterKey,
        config, fetchImpl, now, signal: roundSignal,
      });
      const cost = compared.receipt.usage.cost;
      if (!compared.receipt.applied) return keep(receipt(deadline.aborted ? "timeout" : "ranking_unavailable", cost));
      const insertions: { at: number; result: SearchResult }[] = [];
      let passedOriginals = 0;
      for (const score of compared.receipt.scores ?? []) {
        const index = score.original_position - 1;
        if (index < initialHead.length) passedOriginals++;
        else if (score.relevance >= 1.85 && score.authority >= 1.35 && passedOriginals < 7 && insertions.length < MAX_NEW_RESULTS) {
          const result = novel[index - initialHead.length];
          if (result) insertions.push({ at: passedOriginals, result });
        }
      }
      if (signal.aborted) throw new RequestAbortedError();
      if (deadline.aborted) return keep(receipt("timeout", cost));
      if (!insertions.length) return keep({ ...receipt("no_useful_results", cost), novel_candidates: novel.length });
      const results = [...first];
      insertions.forEach(({ at, result }, i) => results.splice(at + i, 0, result));
      const top = results.slice(0, Math.max(10, first.length)).map((result, i) => ({ ...result, position: i + 1 }));
      const added = top.filter(row => row.followup_position !== undefined).length;
      return { results: top, receipt: { ...receipt("added", cost), added, novel_candidates: novel.length } };
    } catch {
      if (signal.aborted) throw new RequestAbortedError();
      return keep(receipt(deadline.aborted ? "timeout" : "upstream_error"));
    } finally {
      active--;
    }
  };
}
