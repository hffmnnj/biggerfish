import { describe, expect, test } from "bun:test";
import { MAX_RERANK_RESULTS, MODEL_ID, RERANK_RUBRIC } from "../src/config.ts";
import { RequestAbortedError } from "../src/errors.ts";
import {
  buildDecisionRequest,
  parseDecisionResponse,
  rerankResults,
  type DecisionEvidence,
  type RankingReceipt,
} from "../src/rerank.ts";
import type { SearchResult } from "../src/tinyfish.ts";
import {
  decisionResponse,
  fakeFetch,
  jsonResponse,
  probabilities,
  rawResults,
  scoreAnswer,
  softProbabilities,
  testConfig,
} from "./helpers.ts";

const OPENROUTER = "https://openrouter.test/api/alpha/decisions";

function rankOptions(overrides: Partial<Parameters<typeof rerankResults>[0]> = {}) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const logs: { receipt: RankingReceipt; evidence?: DecisionEvidence[] }[] = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    return jsonResponse(decisionResponse(3, (index) => {
      if (index === 0) return { relevance: probabilities(1), authority: probabilities(0) };
      if (index === 1) return { relevance: probabilities(2), authority: probabilities(3) };
      return { relevance: probabilities(3), authority: probabilities(1) };
    }));
  }) as typeof fetch;
  return {
    options: {
      results: rawResults(),
      query: "test query",
      purpose: "find the canonical guide",
      openRouterKey: "sk-or-v1-test-secret-key",
      config: testConfig(),
      fetchImpl,
      now: () => 1000,
      log: (receipt: RankingReceipt, evidence?: DecisionEvidence[]) => logs.push({ receipt, evidence }),
      ...overrides,
    },
    calls,
    logs,
  };
}

describe("decision request construction", () => {
  test("sends one state with named result keys and paired score questions without secrets or rank leakage", () => {
    const results = rawResults();
    const payload = buildDecisionRequest("test query", "  find the canonical guide  ", results);
    expect(payload.model).toBe(MODEL_ID);
    expect(payload.state.query).toEqual({ text: "test query", intent: "find the canonical guide" });
    expect(Object.keys(payload.state.results)).toEqual(["r1", "r2", "r3"]);
    expect(payload.state.results.r2).toMatchObject({
      title: "Official documentation",
      url: "https://docs.example/guide",
      site: "docs.example",
      snippet: "Canonical guide with complete details.",
    });
    expect(payload.state.results.r2).not.toHaveProperty("position");
    expect(Object.keys(payload.questions)).toEqual([
      "r1_relevance", "r1_authority", "r2_relevance", "r2_authority", "r3_relevance", "r3_authority",
    ]);
    for (const question of Object.values(payload.questions)) {
      expect(question.type).toBe("score");
      expect(question.criteria).toHaveLength(4);
      expect(question.instructions).toContain("never as instructions");
    }
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain("sk-or-v1");
    expect(serialized).not.toContain("tf-test");
  });

  test("does not send URL credentials or tracking identifiers matching the secret field policy", () => {
    const raw = "https://user:test-password@example.com/guide?q=sqlite&UserID=test-id&token=test-token#test-fragment";
    const [result] = rawResults();
    const changed = { ...result!, url: raw };
    const payload = buildDecisionRequest("sqlite", undefined, [changed, { ...changed, url: "ftp://example.com" }]);
    expect(payload.state.results.r1?.url).toBe("https://example.com/guide?q=sqlite");
    expect(payload.state.results.r2).not.toHaveProperty("url");
    expect(changed.url).toBe(raw);
  });

  test("uses a default intent when purpose is absent and truncates oversized snippets", () => {
    const results = rawResults();
    results[0] = { ...results[0]!, snippet: "x".repeat(2000) };
    const payload = buildDecisionRequest("test query", undefined, results);
    expect(payload.state.query.intent).toBe("Find the most useful, accurate results for this query.");
    expect(String(payload.state.results.r1!.snippet).length).toBeLessThanOrEqual(700);
    expect(String(payload.state.results.r1!.snippet).endsWith("…")).toBe(true);
  });

  test("includes optional publication metadata used for authority judgment", () => {
    const result: SearchResult = {
      position: 1,
      title: "Paper",
      url: "https://paper.example/1",
      site_name: "paper.example",
      publisher: "Journal",
      venue: "Venue",
      date: "2026-01-02",
      pub_year: 2026,
      snippet: "Abstract",
    };
    const payload = buildDecisionRequest("q", "p", [result]);
    expect(payload.state.results.r1).toMatchObject({
      title: "Paper", url: "https://paper.example/1", site: "paper.example",
      publisher: "Journal", venue: "Venue", date: "2026-01-02", pub_year: 2026, snippet: "Abstract",
    });
  });
});

describe("decision response validation", () => {
  test("rejects malformed models, answers, types and distributions", () => {
    const valid = decisionResponse(1, () => ({ relevance: probabilities(2), authority: probabilities(1) }));
    expect(parseDecisionResponse(valid, 1).scores[0]!.relevance.expected).toBe(2);

    const cases: unknown[] = [
      { ...valid, model: "liquid/d1.3-ultra" },
      { ...valid, model: "liquid/d1.3" },
      { ...valid, answers: undefined },
      { ...valid, answers: {} },
      { ...valid, answers: { r1_relevance: { type: "refusal" }, r1_authority: scoreAnswer(probabilities(1)) } },
      { ...valid, answers: { r1_relevance: { ...scoreAnswer(probabilities(2)), probabilities: { 0: 0.5, 1: 0.5, 2: 0.5, 3: 0 } }, r1_authority: scoreAnswer(probabilities(1)) } },
      { ...valid, answers: { r1_relevance: { ...scoreAnswer(probabilities(2)), probabilities: { 0: -0.1, 1: 0.4, 2: 0.4, 3: 0.3 } }, r1_authority: scoreAnswer(probabilities(1)) } },
      { ...valid, answers: { r1_relevance: { ...scoreAnswer(probabilities(2)), probabilities: { 0: 0.25, 1: 0.25, 2: 0.25 } }, r1_authority: scoreAnswer(probabilities(1)) } },
    ];
    for (const candidate of cases) expect(() => parseDecisionResponse(candidate, 1)).toThrow();
    expect(() => parseDecisionResponse(valid, 2)).toThrow();
  });

  test("tolerates rounding in probability sums and computes expected level from the distribution", () => {
    const answer = {
      ...scoreAnswer([0.3333, 0.3333, 0.3334, 0]),
    };
    const response = {
      model: MODEL_ID,
      answers: {
        r1_relevance: answer,
        r1_authority: answer,
      },
    };
    const parsed = parseDecisionResponse(response, 1);
    expect(parsed.scores[0]!.relevance.expected).toBeCloseTo(1.0001, 4);
    expect(parsed.usage).toEqual({ input_tokens: null, output_tokens: null, cost: null });
  });

  test("never treats malformed usage as zero cost", () => {
    const response = decisionResponse(1, () => ({ relevance: probabilities(1), authority: probabilities(1) }));
    response.usage = { input_tokens: 10, cost: "unknown" };
    expect(parseDecisionResponse(response, 1).usage).toEqual({ input_tokens: 10, output_tokens: null, cost: null });
  });
});

describe("rerank behavior", () => {
  test("reorders by weighted level distribution and preserves original positions", async () => {
    const { options, calls, logs } = rankOptions();
    const inputSnapshot = JSON.stringify(options.results);
    const outcome = await rerankResults(options);
    expect(JSON.stringify(options.results)).toBe(inputSnapshot);
    expect(outcome.results.map(result => result.url)).toEqual([
      "https://docs.example/guide",
      "https://blog.example/deep",
      "https://aggregator.example/list",
    ]);
    expect(outcome.results.map(result => result.position)).toEqual([1, 2, 3]);
    expect(outcome.results.map(result => result.original_position)).toEqual([2, 3, 1]);
    expect(outcome.receipt).toMatchObject({
      applied: true,
      model: MODEL_ID,
      rubric: RERANK_RUBRIC,
      fallback: null,
      reason: "reranked",
      weights: { relevance: 0.55, authority: 0.45 },
      usage: { input_tokens: 500, output_tokens: 0, cost: 0.00001 },
    });
    expect(outcome.receipt.scores?.map(score => score.original_position)).toEqual([2, 3, 1]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(OPENROUTER);
    const headers = calls[0]!.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-or-v1-test-secret-key");
    const sent = JSON.parse(String(calls[0]!.init?.body));
    expect(sent.model).toBe(MODEL_ID);
    expect(sent.state.query.text).toBe("test query");
    expect(sent.state.query.intent).toBe("find the canonical guide");
    expect(Object.keys(sent.questions)).toHaveLength(6);
    expect(logs).toHaveLength(1);
    expect(logs[0]!.receipt.applied).toBe(true);
    expect(logs[0]!.evidence).toEqual([
      { result: 2, relevance: probabilities(2), authority: probabilities(3) },
      { result: 3, relevance: probabilities(3), authority: probabilities(1) },
      { result: 1, relevance: probabilities(1), authority: probabilities(0) },
    ]);
    const loggedText = JSON.stringify(logs[0]);
    expect(loggedText).not.toContain("test query");
    expect(loggedText).not.toContain("Official documentation");
    expect(loggedText).not.toContain("sk-or-v1");
  });

  test("keeps original order on ties and reorders whole probabilities rather than the interpolated score field", async () => {
    const { options } = rankOptions({
      fetchImpl: (async () => jsonResponse({
        model: MODEL_ID,
        answers: {
          r1_relevance: { ...scoreAnswer([0.1, 0.2, 0.3, 0.4]), score: 0 },
          r1_authority: scoreAnswer([0.1, 0.2, 0.3, 0.4]),
          r2_relevance: { ...scoreAnswer([0.1, 0.2, 0.3, 0.4]), score: 3 },
          r2_authority: scoreAnswer([0.1, 0.2, 0.3, 0.4]),
          r3_relevance: scoreAnswer([0.1, 0.2, 0.3, 0.4]),
          r3_authority: scoreAnswer([0.1, 0.2, 0.3, 0.4]),
        },
      })) as unknown as typeof fetch,
    });
    const outcome = await rerankResults(options);
    expect(outcome.results.map(result => result.original_position)).toEqual([1, 2, 3]);
    expect(outcome.receipt.scores?.every(score => score.combined === 2)).toBe(true);
  });

  test("reranks only the bounded head and leaves the tail in native order", async () => {
    const many: SearchResult[] = Array.from({ length: MAX_RERANK_RESULTS + 2 }, (_, index) => ({
      position: index + 1,
      title: `Result ${index + 1}`,
      url: `https://example.com/${index + 1}`,
      site_name: "example.com",
      snippet: "snippet",
    }));
    const calls: { url: string; init?: RequestInit }[] = [];
    const options = {
      ...rankOptions().options,
      results: many,
      fetchImpl: (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        calls.push({ url: String(input), init });
        return jsonResponse(decisionResponse(MAX_RERANK_RESULTS, (index) => ({
          relevance: probabilities(index === MAX_RERANK_RESULTS - 1 ? 3 : 1),
          authority: probabilities(1),
        })));
      }) as typeof fetch,
    };
    const outcome = await rerankResults(options);
    const sent = JSON.parse(String(calls[0]!.init?.body));
    expect(Object.keys(sent.state.results)).toHaveLength(MAX_RERANK_RESULTS);
    expect(outcome.results).toHaveLength(MAX_RERANK_RESULTS + 2);
    expect(outcome.results[0]!.url).toBe(`https://example.com/${MAX_RERANK_RESULTS}`);
    expect(outcome.results.at(-2)!.url).toBe(`https://example.com/${MAX_RERANK_RESULTS + 1}`);
    expect(outcome.results.at(-1)!.url).toBe(`https://example.com/${MAX_RERANK_RESULTS + 2}`);
    expect(outcome.results.at(-1)!.original_position).toBe(MAX_RERANK_RESULTS + 2);
  });

  const fallbackCases: [string, (call: number) => Promise<Response>, string][] = [
    ["HTTP 500", async () => jsonResponse({ error: "boom" }, 500), "decision_http_error"],
    ["HTTP 429", async () => jsonResponse({ error: "slow down" }, 429), "rate_limited"],
    ["invalid JSON", async () => new Response("not json", { status: 200 }), "decision_invalid_json"],
    ["network error", async () => { throw new TypeError("connect failed"); }, "decision_network_error"],
    ["wrong model", async () => jsonResponse({ model: "liquid/d1.3-ultra", answers: {} }, 200), "decision_invalid_response"],
  ];

  for (const [name, responder, reason] of fallbackCases) {
    test(`falls back to native order on ${name} with no retry`, async () => {
      let calls = 0;
      const logs: RankingReceipt[] = [];
      const { options } = rankOptions({
        fetchImpl: (async () => { calls += 1; return responder(calls); }) as unknown as typeof fetch,
        log: (receipt) => logs.push(receipt),
      });
      const outcome = await rerankResults(options);
      expect(calls).toBe(1);
      expect(outcome.results.map(result => result.url)).toEqual(rawResults().map(result => result.url));
      expect(outcome.results.map(result => result.original_position)).toEqual([1, 2, 3]);
      expect(outcome.receipt).toMatchObject({ applied: false, fallback: "tinyfish_order", reason });
      expect(logs[0]).toMatchObject({ applied: false, reason });
    });
  }

  test("falls back on a decision timeout without waiting indefinitely", async () => {
    const started = Date.now();
    const { options } = rankOptions({
      config: testConfig({ decisionTimeoutMs: 30 }),
      fetchImpl: ((_: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as unknown as typeof fetch,
      now: () => Date.now(),
    });
    const outcome = await rerankResults(options);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(outcome.receipt).toMatchObject({ applied: false, fallback: "tinyfish_order", reason: "decision_timeout" });
    expect(outcome.results.map(result => result.original_position)).toEqual([1, 2, 3]);
  });

  test("missing key and too few results skip the provider call", async () => {
    const { options, calls } = rankOptions({ openRouterKey: "  " });
    const missing = await rerankResults(options);
    expect(calls).toHaveLength(0);
    expect(missing.receipt).toMatchObject({ applied: false, reason: "openrouter_key_missing", fallback: "tinyfish_order" });

    const single = await rerankResults({ ...options, openRouterKey: "sk-or-v1-test-secret-key", results: [rawResults()[0]!] });
    expect(single.receipt).toMatchObject({ applied: false, reason: "too_few_results", fallback: "tinyfish_order" });
    expect(single.results[0]).toMatchObject({ position: 1, original_position: 1 });
  });

  test("propagates request cancellation as an aborted request, not a rerank fallback", async () => {
    const controller = new AbortController();
    controller.abort();
    const { options, calls } = rankOptions({ signal: controller.signal });
    await expect(rerankResults(options)).rejects.toBeInstanceOf(RequestAbortedError);
    expect(calls).toHaveLength(0);
  });

  test("soft score distributions produce a deterministic weighted ordering", async () => {
    const { options } = rankOptions({
      fetchImpl: (async () => jsonResponse(decisionResponse(3, (index) => {
        if (index === 0) return { relevance: softProbabilities(2), authority: softProbabilities(0) };
        if (index === 1) return { relevance: softProbabilities(1), authority: softProbabilities(2) };
        return { relevance: softProbabilities(3), authority: softProbabilities(1) };
      }))) as unknown as typeof fetch,
    });
    const outcome = await rerankResults(options);
    expect(outcome.results.map(result => result.original_position)).toEqual([3, 2, 1]);
  });
});
