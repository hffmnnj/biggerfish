import { describe, expect, test } from "bun:test";
import { BiggerfishClient, BiggerfishError } from "../src/client.ts";
import type { PluginConfig } from "../src/config.ts";
import { searchOutput } from "../src/format.ts";

const config: PluginConfig = {
  apiUrl: "http://127.0.0.1:4137",
  searchTimeoutMs: 1000,
  fetchTimeoutMs: 1000,
};

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

const apiSearch = {
  query: "test query",
  results: [
    { position: 1, original_position: 3, site_name: "docs.example", title: "Official docs", url: "https://docs.example/", snippet: "Details" },
  ],
  total_results: 1,
  page: 0,
  ranking: {
    applied: true,
    reason: "reranked",
    fallback: null,
    model: "liquid/d1.2-20261116",
    rubric: "biggerfish-rerank-v1",
    scores: [{ original_position: 3, relevance: 3, authority: 3, combined: 3 }],
  },
};

describe("BiggerfishClient.search", () => {
  test("sends documented parameters and returns results without ranking internals", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const client = new BiggerfishClient(config, (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      seenUrl = String(input);
      seenInit = init;
      return jsonResponse(apiSearch);
    }) as unknown as typeof fetch);
    const response = await client.search({
      query: "test query",
      purpose: "find docs",
      include_domains: "docs.example",
      domain_type: "research_paper",
      recency_minutes: 60,
      page: 2,
      include_thumbnail: true,
      rerank: false,
    });
    const url = new URL(seenUrl);
    expect(url.origin + url.pathname).toBe("http://127.0.0.1:4137/v1/search");
    expect(url.searchParams.get("query")).toBe("test query");
    expect(url.searchParams.get("purpose")).toBe("find docs");
    expect(url.searchParams.get("include_domains")).toBe("docs.example");
    expect(url.searchParams.get("domain_type")).toBe("research_paper");
    expect(url.searchParams.get("recency_minutes")).toBe("60");
    expect(url.searchParams.get("page")).toBe("2");
    expect(url.searchParams.get("include_thumbnail")).toBe("true");
    expect(url.searchParams.get("rerank")).toBe("false");
    expect(url.searchParams.has("location")).toBe(false);
    expect(seenInit?.method).toBe("GET");
    expect(seenInit?.redirect).toBe("error");
    expect(response.ranking).toEqual({ applied: true, reason: "reranked", fallback: null });
    expect(response.results[0]).toMatchObject({ position: 1, original_position: 3, url: "https://docs.example/" });
  });

  test("passes evidence and follow-up controls through to tool output without internal fields", async () => {
    const row = { ...apiSearch.results[0]!, original_position: undefined, followup_position: 2 };
    const proof = { position: 1, url: row.url, quote: "Details", source: "search_snippet" } as const;
    const client = new BiggerfishClient(config, (async (url: Parameters<typeof fetch>[0]) => {
      const params = new URL(String(url)).searchParams;
      expect(params.get("followup")).toBe("false");
      expect(params.get("evidence")).toBe("true");
      expect(params.get("answer")).toBe("true");
      expect(params.get("verify_answer")).toBe("true");
      return jsonResponse({
        ...apiSearch, results: [row],
        evidence: [{ ...proof, quote: "Invented" }, { ...proof, position: 9 }, { ...proof, hidden: 1 }],
        answer: { status: "ready", basis: "initial_search_snippets", verification: "liquid_support", parts: [{ text: "Here are the details.", citation: { ...proof, hidden: 2 } }] },
        ranking: {
          ...apiSearch.ranking,
          followup: { reason: "added", attempted: true, added: 1, latency_ms: 110, query: "internal query", decision_cost_usd: 1 },
        },
      });
    }) as unknown as typeof fetch);
    const output = searchOutput(await client.search({ query: "test query", followup: false, evidence: true, answer: true, verify_answer: true }));
    expect(output.followup).toEqual({ reason: "added", attempted: true, added: 1 });
    expect(output.evidence).toEqual([proof]);
    expect(output.answer).toEqual({
      status: "ready", basis: "initial_search_snippets", verification: "liquid_support", parts: [{ text: "Here are the details.", citation: proof }],
    });
    expect(output.results[0]).toHaveProperty("followup_position", 2);
    expect(output.results[0]).not.toHaveProperty("original_position");
  });

  test("maps API errors, retry hints and malformed responses", async () => {
    const limited = new BiggerfishClient(config, (async () => jsonResponse(
      { error: { code: "tinyfish_rate_limited", message: "Too many searches" } },
      429,
      { "retry-after": "12" },
    )) as unknown as typeof fetch);
    let caught: unknown;
    try {
      await limited.search({ query: "x" });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(BiggerfishError);
    expect(caught).toMatchObject({ code: "tinyfish_rate_limited", status: 429, retryAfter: "12" });
    expect((caught as Error).message).toContain("Retry after 12 second(s)");

    const malformed = new BiggerfishClient(config, (async () => jsonResponse({ nope: true })) as unknown as typeof fetch);
    await expect(malformed.search({ query: "x" })).rejects.toThrow("malformed search response");

    const badResult = new BiggerfishClient(config, (async () => jsonResponse({
      ...apiSearch,
      results: [{ title: "missing url" }],
    })) as unknown as typeof fetch);
    await expect(badResult.search({ query: "x" })).rejects.toThrow("malformed search result");

    const invalidJson = new BiggerfishClient(config, (async () => new Response("not json", { status: 502 })) as unknown as typeof fetch);
    await expect(invalidJson.search({ query: "x" })).rejects.toMatchObject({ code: "http_error", status: 502 });
  });

  test("reports unreachable service with an actionable command", async () => {
    const client = new BiggerfishClient(config, (async () => { throw new TypeError("connection refused"); }) as unknown as typeof fetch);
    await expect(client.search({ query: "x" })).rejects.toThrow("systemctl --user start biggerfish.service");
  });

  test("times out and propagates caller cancellation", async () => {
    const slow = new BiggerfishClient({ ...config, searchTimeoutMs: 25 }, ((_: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })) as unknown as typeof fetch);
    await expect(slow.search({ query: "x" })).rejects.toMatchObject({ code: "timeout" });

    const controller = new AbortController();
    controller.abort();
    const cancelled = new BiggerfishClient(config, (async () => jsonResponse(apiSearch)) as unknown as typeof fetch);
    await expect(cancelled.search({ query: "x" }, controller.signal)).rejects.toMatchObject({ code: "aborted" });
  });

  test("keeps timeout and cancellation active while the body is streaming", async () => {
    const slow = new BiggerfishClient({ ...config, searchTimeoutMs: 25 }, (async (_: unknown, init?: RequestInit) => {
      return new Response(new ReadableStream({
        start(controller) {
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), { once: true });
          controller.enqueue(new TextEncoder().encode('{"results":'));
        },
      }));
    }) as unknown as typeof fetch);
    await expect(slow.search({ query: "x" })).rejects.toMatchObject({ code: "timeout" });
    const caller = new AbortController();
    const request = slow.search({ query: "x" }, caller.signal);
    caller.abort();
    await expect(request).rejects.toMatchObject({ code: "aborted" });
  });
});

describe("BiggerfishClient.fetchContent", () => {
  test("posts fetch options and validates response shape", async () => {
    let seenInit: RequestInit | undefined;
    const client = new BiggerfishClient(config, (async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      seenInit = init;
      return jsonResponse({ results: [{ url: "https://example.com", text: "# Hello" }], errors: [] });
    }) as unknown as typeof fetch);
    const response = await client.fetchContent({ urls: ["https://example.com"], format: "markdown", links: true });
    expect(response.results).toHaveLength(1);
    expect(response.errors).toEqual([]);
    expect(seenInit?.method).toBe("POST");
    expect(JSON.parse(String(seenInit?.body))).toEqual({ urls: ["https://example.com"], format: "markdown", links: true });

    const malformed = new BiggerfishClient(config, (async () => jsonResponse({ results: [] })) as unknown as typeof fetch);
    await expect(malformed.fetchContent({ urls: ["https://example.com"] })).rejects.toThrow("malformed fetch response");
  });
});
