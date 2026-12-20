import { expect, test } from "bun:test";
import { MUSE_MODEL_ID } from "../src/config.ts";
import { decisionResponse, fakeFetch, handlerWith, jsonResponse, probabilities, rawResults, searchResponse, testConfig } from "./helpers.ts";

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
