import { expect, test } from "bun:test";
import { MODEL_ID, MUSE_MODEL_ID } from "../src/config.ts";
import { decisionResponse, fakeFetch, handlerWith, jsonResponse, probabilities, rawResults, scoreAnswer, searchResponse, testConfig } from "./helpers.ts";

const search = "http://127.0.0.1:4137/v1/search?query=exact+docs";

function museStream(text: string): Response {
  const events = [
    { choices: [{ index: 0, delta: { content: text }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 50, completion_tokens: 80 } },
  ];
  return new Response(events.map(data => `data: ${JSON.stringify({ model: MUSE_MODEL_ID, ...data })}\n\n`).join("") + "data: [DONE]\n\n", {
    headers: { "content-type": "text/event-stream" },
  });
}

const followupUrl = "http://127.0.0.1:4137/v1/search?query=test+query&profile=balanced&followup=true&include_domains=docs.example,blog.example&after_date=2025-01-01";

test("a generated brief uses the existing Muse call and cites the final result position", async () => {
  const quote = "Canonical guide with complete details.";
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: () => jsonResponse(searchResponse()),
    openrouter: () => jsonResponse(decisionResponse(3, i => ({
      relevance: probabilities(i === 1 ? 3 : 0), authority: probabilities(i === 1 ? 3 : 0),
    }))),
    muse: () => museStream(JSON.stringify({
      ids: [2], answer: [{ id: 2, text: "The canonical guide has the complete details.", quote }],
    })),
  });
  const { handler } = handlerWith(fetchImpl);
  const response = await handler(new Request(`${search}&profile=balanced&answer=true`));
  expect(response.status).toBe(200);
  expect((await response.json()).answer).toEqual({
    status: "ready", basis: "initial_search_snippets", verification: "quote_match", parts: [{
      text: "The canonical guide has the complete details.",
      citation: { position: 1, url: "https://docs.example/guide", source: "search_snippet", quote },
    }],
  });
  expect(calls).toHaveLength(3);
});

test("missing or invented answer citations never downgrade ranking or publish a partial brief", async () => {
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: () => jsonResponse(searchResponse()),
    openrouter: () => jsonResponse(decisionResponse(3, () => ({ relevance: probabilities(2), authority: probabilities(2) }))),
    muse: () => museStream(JSON.stringify({ ids: [2], answer: [
      { id: 2, text: "The guide has the complete details.", quote: "Canonical guide with complete details." },
      { id: 1, text: "The guide was released in spring.", quote: "This made-up quote never appeared in the snippet." },
    ] })),
  });
  const { handler } = handlerWith(fetchImpl);
  const result = await (await handler(new Request(`${search}&profile=balanced&answer=true`))).json();
  expect(result.ranking).toMatchObject({ applied: true, muse: { reason: "refined" } });
  expect(result.answer).toEqual({ status: "insufficient_evidence" });
  const fast = await (await handler(new Request(`${search}&answer=true&profile=fast`))).json();
  expect(fast.answer).toEqual({ status: "unavailable" });
  expect(calls).toHaveLength(5);
});

test("only an explicit verification request runs a second, quote-only Liquid decision", async () => {
  const quote = "Canonical guide with complete details.";
  const text = "The guide has the complete details.";
  for (const mode of ["supported", "not_supported", "unavailable"]) {
    const { fetchImpl, calls } = fakeFetch({
      tinyfish: () => jsonResponse(searchResponse()),
      muse: () => museStream(JSON.stringify({ ids: [2], answer: [{ id: 2, text, quote }] })),
      openrouter: (_url, init) => {
        const body = JSON.parse(String(init?.body));
        if (!body.questions.c1_support) return jsonResponse(decisionResponse(3, () => ({
          relevance: probabilities(2), authority: probabilities(2),
        })));
        expect(body.model).toBe(MODEL_ID);
        expect(body.state).toEqual({ c1: { target: "exact docs", quote, answer: text } });
        if (mode === "unavailable") return jsonResponse({}, 429);
        return jsonResponse({
          model: MODEL_ID,
          answers: { c1_support: scoreAnswer(probabilities(mode === "supported" ? 3 : 2)) },
          usage: { cost: 0.00001 },
        });
      },
    });
    const { handler } = handlerWith(fetchImpl);
    const res = await handler(new Request(`${search}&profile=balanced&answer=true&verify_answer=true`));
    expect(res.status).toBe(200);
    const payload = await res.json();
    expect(payload.answer_check.outcome).toBe(mode);
    expect(payload.results).toHaveLength(3);
    expect(payload.ranking.applied).toBe(true);
    expect(calls).toHaveLength(4);
    if (mode === "supported") {
      expect(payload.answer).toMatchObject({ status: "ready", verification: "liquid_support" });
      expect(payload.answer_check.usage.cost).toBe(0.00001);
    } else {
      expect(payload.answer).toEqual({ status: mode === "unavailable" ? "unavailable" : "insufficient_evidence" });
    }
  }
});

test("verification without a brief is rejected before calling upstream", async () => {
  const { fetchImpl, calls } = fakeFetch({});
  const { handler } = handlerWith(fetchImpl);
  const res = await handler(new Request(`${search}&verify_answer=true`));
  expect(res.status).toBe(400);
  expect(calls).toHaveLength(0);
});

test("one eligible result can support a brief without a ranking decision or follow-up", async () => {
  const citation = rawResults()[1]!;
  const quote = citation.snippet!;
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: () => jsonResponse(searchResponse([citation])),
    muse: () => museStream(JSON.stringify({ ids: [1], answer: [{ id: 1, text: "The guide is canonical.", quote }] })),
  });
  const { handler } = handlerWith(fetchImpl);
  const base = new URL(`${search}&profile=balanced`);
  const without = await (await handler(new Request(base))).json();
  expect(without.answer).toBeUndefined();
  expect(calls).toHaveLength(1);
  base.searchParams.set("answer", "true");
  base.searchParams.set("followup", "true");
  const payload = await (await handler(new Request(base))).json();
  expect(payload.answer).toMatchObject({
    status: "ready", verification: "quote_match", parts: [{ citation: { position: 1, url: citation.url, quote } }],
  });
  expect(payload.ranking).toMatchObject({
    applied: false, reason: "too_few_results", muse: { reason: "agreement", applied: false },
    followup: { attempted: false, reason: "unavailable" },
  });
  expect(calls).toHaveLength(3);
});

test("verification timeout keeps the ranked page but does not release the draft", async () => {
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: () => jsonResponse(searchResponse()),
    muse: () => museStream(JSON.stringify({ ids: [2], answer: [{
      id: 2, text: "The guide has the complete details.", quote: "Canonical guide with complete details.",
    }] })),
    openrouter: (_url, init) => {
      if (!JSON.parse(String(init?.body)).questions.c1_support) {
        return jsonResponse(decisionResponse(3, () => ({ relevance: probabilities(2), authority: probabilities(2) })));
      }
      return new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), { once: true });
          controller.enqueue(new TextEncoder().encode('{"answers":'));
        },
      }));
    },
  });
  const { handler, logs } = handlerWith(fetchImpl, { config: testConfig({ decisionTimeoutMs: 25 }) });
  const res = await handler(new Request(`${search}&profile=balanced&answer=true&verify_answer=true`));
  expect(res.status).toBe(200);
  const body = await res.json();
  expect(body.answer).toEqual({ status: "unavailable" });
  expect(body.answer_check).toMatchObject({ outcome: "unavailable", usage: { cost: null } });
  expect(body.results).toHaveLength(3);
  expect(calls).toHaveLength(4);
  expect(JSON.stringify(logs)).not.toContain("The guide has the complete details.");
});

function adaptiveBackend(firstLevel: number, rewrite = "test query original reference", failSecond = false) {
  let calls = 0;
  return fakeFetch({
    tinyfish: (url) => {
      const params = new URL(url).searchParams;
      if (params.get("query") !== rewrite) return jsonResponse(searchResponse());
      return jsonResponse(searchResponse([
        { position: 1, title: "Duplicate with tracking", url: "https://www.docs.example/guide/?utm_source=another" },
        { position: 2, title: "New publisher reference", url: "https://blog.example/primary", snippet: "The requested guide." },
      ]));
    },
    openrouter: () => {
      if (++calls === 1) return jsonResponse(decisionResponse(3, () => ({
        relevance: probabilities(firstLevel), authority: probabilities(1),
      })));
      if (failSecond) return jsonResponse({ error: { message: "unavailable" } }, 503);
      return jsonResponse(decisionResponse(4, (i) => ({
        relevance: probabilities(i === 3 ? 3 : 1), authority: probabilities(i === 3 ? 3 : 1),
      })));
    },
    muse: () => museStream(JSON.stringify({ ids: [2], followup: rewrite })),
  });
}

test("weak results get one bounded follow-up, preserving filters, dedup and discovery positions", async () => {
  const { fetchImpl, calls } = adaptiveBackend(1);
  const { handler, logs } = handlerWith(fetchImpl);
  const response = await handler(new Request(followupUrl));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.results.map((row: { url: string }) => row.url)).toEqual([
    "https://blog.example/primary", "https://docs.example/guide", "https://aggregator.example/list", "https://blog.example/deep",
  ]);
  expect(body.results[0]).toMatchObject({ position: 1, followup_position: 2 });
  expect(body.results[0]).not.toHaveProperty("original_position");
  expect(body.ranking.followup).toMatchObject({
    reason: "added", attempted: true, added: 1, query: "test query original reference", decision_cost_usd: 0.00001,
  });
  const retrievals = calls.map(call => new URL(call.url)).filter(url => url.hostname === "tinyfish.test");
  expect(retrievals).toHaveLength(2);
  expect(retrievals[1]!.searchParams.get("include_domains")).toBe("docs.example,blog.example");
  expect(retrievals[1]!.searchParams.get("after_date")).toBe("2025-01-01");
  expect(retrievals[1]!.searchParams.has("fetch")).toBe(false);
  expect(calls.filter(call => call.url.endsWith("/chat/completions"))).toHaveLength(1);
  expect(JSON.stringify(logs)).not.toContain("test query original reference");
});

test.each([
  [3, "test query original reference", "sufficient_evidence"],
  [1, "test query site:evil.example", "invalid_plan"],
  [1, "completely different topic", "invalid_plan"],
  [1, "query test", "invalid_plan"],
] as const)("skips a second paid search for relevance %s and plan %s", async (level, rewrite, reason) => {
  const { fetchImpl, calls } = adaptiveBackend(level, rewrite);
  const { handler } = handlerWith(fetchImpl);
  const body = await (await handler(new Request(followupUrl))).json();
  expect(body.ranking.followup).toMatchObject({ reason, attempted: false, added: 0 });
  expect(calls).toHaveLength(3);
});

test("second decision failure keeps the first-round Muse order unchanged", async () => {
  const { fetchImpl, calls } = adaptiveBackend(1, undefined, true);
  const { handler } = handlerWith(fetchImpl);
  const body = await (await handler(new Request(followupUrl))).json();
  expect(body.ranking.followup).toMatchObject({ reason: "ranking_unavailable", attempted: true, added: 0 });
  expect(body.results.map((row: { original_position: number }) => row.original_position)).toEqual([2, 1, 3]);
  expect(calls).toHaveLength(5);
});

test("evidence quotes must match a snippet from the corresponding result and use final positions", async () => {
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: () => jsonResponse(searchResponse()),
    openrouter: baseline,
    muse: () => museStream(JSON.stringify({
      ids: [2],
      quotes: [
        { id: 2, quote: "Canonical guide with complete details." },
        { id: 1, quote: "The canonical publisher endorses this site." },
      ],
    })),
  });
  const response = await handlerWith(fetchImpl).handler(new Request(`${search}&profile=balanced&evidence=true`));
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body.evidence).toEqual([{
    position: 1, url: "https://docs.example/guide", quote: "Canonical guide with complete details.", source: "search_snippet",
  }]);
  expect(calls).toHaveLength(3);
});

function baseline() {
  return jsonResponse(decisionResponse(3, i => ({
    relevance: probabilities(i === 0 ? 0 : 2),
    authority: probabilities(i === 0 ? 0 : 3),
  })));
}

test("Muse refines close Liquid scores while preserving source rows and baseline receipt", async () => {
  const original = rawResults();
  original[2]!.url += "?sensitive=query#fragment";
  original[2]!.extra = "not sent to Muse";
  let decisionReady!: (response: Response) => void;
  const decision = new Promise<Response>(resolve => { decisionReady = resolve; });
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: () => jsonResponse(searchResponse(original)),
    openrouter: () => decision,
    muse: () => {
      decisionReady(baseline()); // Liquid can't finish until Muse starts.
      return museStream('{"ids":[3,1]}');
    },
  });
  const { handler, logs } = handlerWith(fetchImpl);
  const response = await handler(new Request(`${search}&profile=balanced`));
  expect(response.status).toBe(200);
  const { ranking, results } = await response.json();
  expect(ranking.scores.map((row: { original_position: number }) => row.original_position)).toEqual([2, 3, 1]);
  expect(ranking.muse).toMatchObject({ model: MUSE_MODEL_ID, applied: true, reason: "refined" });
  expect(results.map((r: { position: number; original_position: number }) => [r.position, r.original_position])).toEqual([[1, 3], [2, 2], [3, 1]]);
  expect(results[0]).toMatchObject({ url: original[2]!.url, extra: "not sent to Muse" });
  expect(calls).toHaveLength(3);
  expect(calls[2]!.init?.body).not.toContain("sensitive=query");
  expect(calls[2]!.init?.body).not.toContain("not sent to Muse");
  expect(JSON.parse(String(calls[2]!.init?.body))).toMatchObject({
    model: MUSE_MODEL_ID, max_tokens: 384, reasoning: { effort: "minimal", exclude: true },
    provider: { only: ["Meta"], allow_fallbacks: false },
  });
  expect(JSON.parse(String(calls[2]!.init?.body))).not.toHaveProperty("tools");
  expect(JSON.stringify(logs)).not.toContain("sensitive=query");
});

test.each(['{"ids":[3,3]}', '{"ids":[4]}', '{"ids":[3],"url":"https://example.com"}'])(
  "invalid shortlist %s cannot change the Liquid order", async (text) => {
    const { fetchImpl, calls } = fakeFetch({
      tinyfish: () => jsonResponse(searchResponse()),
      openrouter: baseline,
      muse: () => museStream(text),
    });
    const response = await handlerWith(fetchImpl).handler(new Request(`${search}&profile=balanced`));
    const body = await response.json();
    expect(body.ranking.muse).toMatchObject({ applied: false, reason: "invalid_response" });
    expect(body.results.map((row: { original_position: number }) => row.original_position)).toEqual([2, 3, 1]);
    expect(calls).toHaveLength(3);
  },
);

test("deadline aborts a streaming Muse response and keeps Liquid order", async () => {
  let transportAborted = false;
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: () => jsonResponse(searchResponse()),
    openrouter: baseline,
    muse: (_url, init) => new Response(new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener("abort", () => {
          transportAborted = true;
          controller.error(init.signal?.reason);
        }, { once: true });
      },
    }), { headers: { "content-type": "text/event-stream" } }),
  });
  const response = await handlerWith(fetchImpl, { config: testConfig({ museTimeoutMs: 250 }) }).handler(new Request(`${search}&profile=balanced`));
  const body = await response.json();
  expect(body.ranking.muse).toMatchObject({ applied: false, reason: "timeout" });
  expect(body.results.map((row: { original_position: number }) => row.original_position)).toEqual([2, 3, 1]);
  expect(transportAborted).toBe(true);
  expect(calls).toHaveLength(3);
});

test("server kill switch prevents a paid Muse call even when requested", async () => {
  const { fetchImpl, calls } = fakeFetch({ tinyfish: () => jsonResponse(searchResponse()), openrouter: baseline });
  const handler = handlerWith(fetchImpl, { config: testConfig({ museEnabled: false }) }).handler;
  const body = await (await handler(new Request(`${search}&profile=balanced`))).json();
  expect(body.ranking.muse.reason).toBe("disabled_by_server");
  expect(calls).toHaveLength(2);
});

test("reasoning and escaped context overrides reach the default Muse profile", async () => {
  const original = rawResults();
  const noisy = '"\\\\\n\u0001🐟'.repeat(500);
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...original[i % 3]!, title: noisy, snippet: noisy, position: i + 1 }));
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: () => jsonResponse(searchResponse(rows)),
    openrouter: () => jsonResponse(decisionResponse(10, () => ({ relevance: probabilities(2), authority: probabilities(2) }))),
    muse: () => museStream('{"ids":[]}'),
  });
  const handler = handlerWith(fetchImpl, { config: testConfig({ searchProfile: "balanced" }) }).handler;
  const response = await handler(new Request(`${search}&reasoning=low&context_chars=1500`));
  const body = await response.json();
  expect(body.ranking).toMatchObject({ profile: "balanced", muse: { settings: { reasoning: "low", context_chars: 1500, candidates: 10 } } });
  const wire = JSON.parse(String(calls[2]!.init?.body));
  expect(wire.reasoning.effort).toBe("low");
  const content = wire.messages.find((message: { role: string }) => message.role === "user").content;
  expect(content.length).toBeLessThanOrEqual(1500);
  expect(JSON.parse(content).candidates.map((row: { id: number }) => row.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("fast profile rejects incompatible Muse overrides before upstream calls", async () => {
  const { fetchImpl, calls } = fakeFetch({});
  const handler = handlerWith(fetchImpl).handler;
  const response = await handler(new Request(`${search}&profile=fast&reasoning=medium`));
  expect(response.status).toBe(400);
  expect(calls).toEqual([]);
});

test("Liquid failure cancels an in-flight Muse call and returns the original order", async () => {
  let completeLiquid!: (response: Response) => void;
  const decision = new Promise<Response>(resolve => { completeLiquid = resolve; });
  let transportAborted = false;
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: () => jsonResponse(searchResponse()),
    openrouter: () => decision,
    muse: (_url, init) => {
      const stream = new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () => {
            transportAborted = true;
            controller.error(init.signal?.reason);
          }, { once: true });
        },
      });
      completeLiquid(jsonResponse({}, 503));
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const response = await handlerWith(fetchImpl).handler(new Request(`${search}&profile=balanced`));
  const body = await response.json();
  expect(body.ranking).toMatchObject({ reason: "decision_http_error", muse: { applied: false, reason: "liquid_unavailable" } });
  expect(body.results.map((row: { original_position: number }) => row.original_position)).toEqual([1, 2, 3]);
  expect(transportAborted).toBe(true);
  expect(calls).toHaveLength(3);
});

test("upstream auth rejection falls back to Liquid and never retries the paid call", async () => {
  const { fetchImpl, calls } = fakeFetch({
    tinyfish: () => jsonResponse(searchResponse()),
    openrouter: baseline,
    muse: () => jsonResponse({ error: { message: "Unauthorized" } }, 401),
  });
  const response = await handlerWith(fetchImpl).handler(new Request(`${search}&profile=balanced`));
  const body = await response.json();
  expect(body.ranking.muse).toMatchObject({ reason: "upstream_error", applied: false });
  expect(body.results.map((row: { original_position: number }) => row.original_position)).toEqual([2, 3, 1]);
  expect(calls).toHaveLength(3);
});
