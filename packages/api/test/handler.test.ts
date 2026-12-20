import { describe, expect, test } from "bun:test";
import { createHandler } from "../src/handler.ts";
import { MODEL_ID, RERANK_RUBRIC } from "../src/config.ts";
import {
  decisionResponse,
  fakeFetch,
  handlerWith,
  jsonResponse,
  probabilities,
  rawResults,
  searchResponse,
  testConfig,
  testKeys,
} from "./helpers.ts";

const base = "http://127.0.0.1:4137";

describe("health and routing", () => {
  test("health reports readiness and key presence without leaking secrets or paths", async () => {
    const { fetchImpl } = fakeFetch({});
    const { handler } = handlerWith(fetchImpl);
    const response = await handler(new Request(`${base}/health`));
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).not.toContain("tf-test-secret-key");
    expect(text).not.toContain("sk-or-v1-test-secret-key");
    expect(text).not.toContain("nonexistent");
    const body = JSON.parse(text);
    expect(body).toMatchObject({
      ok: true,
      service: "biggerfish",
      model: MODEL_ID,
      rubric: RERANK_RUBRIC,
      rerank_enabled: true,
      rerank_available: true,
      tinyfish_key: "loaded",
      openrouter_key: "loaded",
    });
  });

  test("health returns 503 when TinyFish key is missing but still reports fallback availability", async () => {
    const { fetchImpl } = fakeFetch({});
    const { handler } = handlerWith(fetchImpl, { keys: testKeys({ tinyfish: undefined, tinyfishSource: null }) });
    const response = await handler(new Request(`${base}/health`));
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ ok: false, tinyfish_key: "missing", rerank_available: true });
  });

  test("returns JSON errors for unknown routes, wrong methods and invalid JSON", async () => {
    const { fetchImpl } = fakeFetch({});
    const { handler } = handlerWith(fetchImpl);
    const notFound = await handler(new Request(`${base}/nope`));
    expect(notFound.status).toBe(404);
    expect((await notFound.json()).error.code).toBe("not_found");

    const wrongMethod = await handler(new Request(`${base}/v1/fetch`));
    expect(wrongMethod.status).toBe(405);
    expect(wrongMethod.headers.get("allow")).toBe("POST");

    const badJson = await handler(new Request(`${base}/v1/search`, { method: "POST", body: "{oops", headers: { "content-type": "application/json" } }));
    expect(badJson.status).toBe(400);
    expect((await badJson.json()).error.code).toBe("invalid_json");

    const tooLarge = await handler(new Request(`${base}/v1/search`, {
      method: "POST",
      body: "x".repeat(128 * 1024 + 1),
      headers: { "content-type": "application/json" },
    }));
    expect(tooLarge.status).toBe(413);
    expect((await tooLarge.json()).error.code).toBe("payload_too_large");
  });
});

describe("GET and POST /v1/search", () => {
  test("forwards TinyFish filters, reranks with pinned Liquid D1.3, and returns before/after metadata", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const logs: Record<string, unknown>[] = [];
    const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push({ url, init });
      if (url.startsWith("https://tinyfish.test/search")) return jsonResponse(searchResponse());
      if (url === "https://openrouter.test/api/alpha/decisions") {
        return jsonResponse(decisionResponse(3, (index) => {
          if (index === 0) return { relevance: probabilities(1), authority: probabilities(0) };
          if (index === 1) return { relevance: probabilities(2), authority: probabilities(3) };
          return { relevance: probabilities(3), authority: probabilities(1) };
        }));
      }
      throw new Error(`unexpected ${url}`);
    }) as typeof fetch;
    const { handler } = handlerWith(fetchImpl, { logEvent: (event) => logs.push(event) });
    const params = new URLSearchParams({
      query: "test query",
      purpose: "find the canonical guide",
      include_domains: "docs.example,blog.example",
      exclude_domains: "spam.example",
      domain_type: "web",
      after_date: "2026-01-01",
      page: "0",
      rerank: "true",
      include_thumbnail: "true",
    });
    const response = await handler(new Request(`${base}/v1/search?${params}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.results.map((result: { url: string }) => result.url)).toEqual([
      "https://docs.example/guide",
      "https://blog.example/deep",
      "https://aggregator.example/list",
    ]);
    expect(body.results.map((result: { position: number; original_position: number }) => [result.position, result.original_position])).toEqual([[1, 2], [2, 3], [3, 1]]);
    expect(body.ranking).toMatchObject({
      applied: true,
      model: MODEL_ID,
      rubric: RERANK_RUBRIC,
      reason: "reranked",
      fallback: null,
    });
    expect(body.ranking.usage.cost).toBe(0.00001);
    expect(JSON.stringify(body)).not.toContain("sk-or-v1");
    expect(JSON.stringify(body)).not.toContain("tf-test");

    expect(calls).toHaveLength(2);
    const upstreamUrl = new URL(calls[0]!.url);
    expect(upstreamUrl.origin + upstreamUrl.pathname).toBe("https://tinyfish.test/search");
    expect(upstreamUrl.searchParams.get("query")).toBe("test query");
    expect(upstreamUrl.searchParams.get("purpose")).toBe("find the canonical guide");
    expect(upstreamUrl.searchParams.get("include_domains")).toBe("docs.example,blog.example");
    expect(upstreamUrl.searchParams.get("exclude_domains")).toBe("spam.example");
    expect(upstreamUrl.searchParams.get("include_thumbnail")).toBe("true");
    expect(upstreamUrl.searchParams.has("rerank")).toBe(false);
    expect((calls[0]!.init?.headers as Record<string, string>)["X-API-Key"]).toBe("tf-test-secret-key");

    const decisionBody = JSON.parse(String(calls[1]!.init?.body));
    expect(decisionBody.model).toBe(MODEL_ID);
    expect(decisionBody.state.query.text).toBe("test query");
    expect(decisionBody.state.query.intent).toBe("find the canonical guide");
    expect((calls[1]!.init?.headers as Record<string, string>).Authorization).toBe("Bearer sk-or-v1-test-secret-key");
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ event: "biggerfish.ranking", applied: true, reason: "reranked" });
    expect(JSON.stringify(logs[0])).not.toContain("test query");
    expect(JSON.stringify(logs[0])).not.toContain("Official documentation");
  });

  test("POST accepts the same search fields as JSON", async () => {
    const { fetchImpl, calls } = fakeFetch({
      tinyfish: () => jsonResponse(searchResponse()),
    });
    const { handler } = handlerWith(fetchImpl);
    const response = await handler(new Request(`${base}/v1/search`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ query: "test query", rerank: false }),
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(calls).toHaveLength(1);
    expect(body.ranking).toMatchObject({ applied: false, reason: "disabled_by_request", fallback: "tinyfish_order" });
    expect(body.results.map((result: { original_position: number }) => result.original_position)).toEqual([1, 2, 3]);
  });

  test("rerank=false and server kill switch skip OpenRouter", async () => {
    for (const scenario of [
      { label: "request off", input: { query: "test query", rerank: false }, config: testConfig() },
      { label: "server off", input: { query: "test query" }, config: testConfig({ rerankEnabled: false }) },
    ]) {
      const { fetchImpl, calls } = fakeFetch({ tinyfish: () => jsonResponse(searchResponse()) });
      const handler = createHandler({ config: scenario.config, keys: testKeys(), fetchImpl, now: () => 1000, logEvent: () => {} });
      const response = await handler(new Request(`${base}/v1/search`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(scenario.input),
      }));
      expect(response.status).toBe(200);
      expect(calls).toHaveLength(1);
      const body = await response.json();
      expect(body.ranking.reason).toBe(scenario.label === "request off" ? "disabled_by_request" : "disabled_by_server");
      expect(body.ranking.applied).toBe(false);
      expect(body.results.map((result: { url: string }) => result.url)).toEqual(rawResults().map(result => result.url));
    }
  });

  test("falls back to native TinyFish order with a receipt when OpenRouter fails", async () => {
    const { fetchImpl } = fakeFetch({
      tinyfish: () => jsonResponse(searchResponse()),
      openrouter: () => jsonResponse({ error: { message: "provider unavailable" } }, 503),
    });
    const logs: Record<string, unknown>[] = [];
    const { handler } = handlerWith(fetchImpl, { logEvent: (event) => logs.push(event) });
    const response = await handler(new Request(`${base}/v1/search?query=test+query`));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.results.map((result: { url: string }) => result.url)).toEqual(rawResults().map(result => result.url));
    expect(body.results.map((result: { position: number; original_position: number }) => [result.position, result.original_position])).toEqual([[1, 1], [2, 2], [3, 3]]);
    expect(body.ranking).toMatchObject({ applied: false, fallback: "tinyfish_order", reason: "decision_http_error" });
    expect(logs[0]).toMatchObject({ event: "biggerfish.ranking", applied: false, reason: "decision_http_error" });
  });

  test("Liquid deadline includes downloading the response body", async () => {
    const { fetchImpl } = fakeFetch({
      tinyfish: () => jsonResponse(searchResponse()),
      openrouter: (_url, init) => new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), { once: true });
        },
      }), { headers: { "content-type": "application/json" } }),
    });
    const handler = handlerWith(fetchImpl, { config: testConfig({ decisionTimeoutMs: 25 }) }).handler;
    const response = await handler(new Request(`${base}/v1/search?query=test+query`));
    const body = await response.json();
    expect(body.ranking).toMatchObject({ applied: false, reason: "decision_timeout", fallback: "tinyfish_order" });
    expect(body.results.map((result: { original_position: number }) => result.original_position)).toEqual([1, 2, 3]);
  });

  test("maps TinyFish rate limits and auth failures safely", async () => {
    const limited = handlerWith(fakeFetch({
      tinyfish: () => jsonResponse({ error: { code: "RATE_LIMIT_EXCEEDED", message: "Too many searches" } }, 429, { "retry-after": "12" }),
    }).fetchImpl).handler;
    const limitedResponse = await limited(new Request(`${base}/v1/search?query=test`));
    expect(limitedResponse.status).toBe(429);
    expect(limitedResponse.headers.get("retry-after")).toBe("12");
    expect((await limitedResponse.json()).error.code).toBe("tinyfish_rate_limited");

    const denied = handlerWith(fakeFetch({
      tinyfish: () => jsonResponse({ error: { code: "INVALID_API_KEY", message: "The provided key was bad" } }, 401),
    }).fetchImpl).handler;
    const deniedResponse = await denied(new Request(`${base}/v1/search?query=test`));
    expect(deniedResponse.status).toBe(502);
    const deniedText = await deniedResponse.text();
    expect(deniedText).not.toContain("tf-test-secret-key");
    expect(deniedText).not.toContain("The provided key was bad");
    expect(JSON.parse(deniedText).error.code).toBe("tinyfish_auth_failed");
  });

  test("paper year bounds exclude unverified and out-of-range rows and normalize metadata", async () => {
    const { fetchImpl, calls } = fakeFetch({
      tinyfish: () => jsonResponse(searchResponse([
        { position: 1, title: "Old paper", url: "https://papers.example/old", year: 2025 },
        { position: 2, title: "Current paper", url: "https://papers.example/current", year: 2026, cited_by_count: 13 },
        { position: 3, title: "Unconfirmed date", url: "https://papers.example/unknown", year: "2026" },
      ])),
    });
    const { handler } = handlerWith(fetchImpl);
    const response = await handler(new Request(`${base}/v1/search?query=test&domain_type=research_paper&pub_year_min=2026&pub_year_max=2026&rerank=false`));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      results: [{ title: "Current paper", position: 1, original_position: 1, pub_year: 2026, citation_count: 13 }],
      total_results: 3,
    });
    expect(new URL(calls[0]!.url).searchParams.get("pub_year_min")).toBe("2026");
    expect(new URL(calls[0]!.url).searchParams.get("pub_year_max")).toBe("2026");
  });

  test("TinyFish body reads share the request timeout", async () => {
    const fetchImpl = fakeFetch({
      tinyfish: (_url, init) => new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), { once: true });
          controller.enqueue(new TextEncoder().encode('{"results":'));
        },
      })),
    }).fetchImpl;
    const { handler } = handlerWith(fetchImpl, { config: testConfig({ searchTimeoutMs: 25 }) });
    const response = await handler(new Request(`${base}/v1/search?query=test`));
    expect(response.status).toBe(504);
    expect((await response.json()).error.code).toBe("tinyfish_timeout");
  });

  test("returns validation errors without calling upstream", async () => {
    const { fetchImpl, calls } = fakeFetch({});
    const { handler } = handlerWith(fetchImpl);
    const missing = await handler(new Request(`${base}/v1/search`));
    expect(missing.status).toBe(400);
    expect((await missing.json()).error.code).toBe("invalid_request");
    expect(calls).toHaveLength(0);
  });

  test("returns 503 when TinyFish key is missing", async () => {
    const { fetchImpl, calls } = fakeFetch({});
    const { handler } = handlerWith(fetchImpl, { keys: testKeys({ tinyfish: undefined, tinyfishSource: null }) });
    const response = await handler(new Request(`${base}/v1/search?query=test`));
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("tinyfish_key_missing");
    expect(calls).toHaveLength(0);
  });
});

describe("POST /v1/fetch", () => {
  test("forwards validated TinyFetch options and returns results and errors", async () => {
    const { fetchImpl, calls } = fakeFetch({
      fetch: () => jsonResponse({
        results: [{ url: "https://example.com", title: "Example", text: "# Hello", format: "markdown" }],
        errors: [{ url: "https://fail.example", error: "timeout" }],
      }),
    });
    const { handler } = handlerWith(fetchImpl);
    const response = await handler(new Request(`${base}/v1/fetch`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        urls: ["https://example.com", "https://fail.example"],
        purpose: "Read documentation",
        format: "markdown",
        links: true,
        per_url_timeout_ms: 5000,
        include_selectors: ["main"],
      }),
    }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.results).toHaveLength(1);
    expect(body.errors).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://tinyfish.test/fetch");
    expect((calls[0]!.init?.headers as Record<string, string>)["X-API-Key"]).toBe("tf-test-secret-key");
    const sent = JSON.parse(String(calls[0]!.init?.body));
    expect(sent).toMatchObject({
      urls: ["https://example.com", "https://fail.example"],
      purpose: "Read documentation",
      format: "markdown",
      links: true,
      per_url_timeout_ms: 5000,
      include_selectors: ["main"],
    });
  });

  test("rejects invalid fetch requests without calling TinyFish", async () => {
    const { fetchImpl, calls } = fakeFetch({});
    const { handler } = handlerWith(fetchImpl);
    for (const payload of [
      {},
      { urls: [] },
      { urls: ["file:///etc/passwd"] },
      { urls: Array.from({ length: 11 }, (_, i) => `https://example.com/${i}`) },
      { urls: ["https://example.com"], unknown: 1 },
    ]) {
      const response = await handler(new Request(`${base}/v1/fetch`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }));
      expect(response.status).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });
});
