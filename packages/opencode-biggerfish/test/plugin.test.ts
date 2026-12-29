import { afterEach, describe, expect, test } from "bun:test";
import plugin from "../src/index.ts";

interface RegisteredTool {
  name: string;
  description: string;
  input: Record<string, unknown>;
  options?: { namespace?: string; codemode?: boolean };
  execute: (input: unknown, context: { signal: AbortSignal }) => Promise<{ content?: string; output?: Record<string, unknown> }>;
}

interface RegisteredProvider {
  id: string;
  name: string;
  execute: (input: { query: string }, context: { signal: AbortSignal }) => Promise<unknown[]>;
}

function fakeContext(options: Record<string, unknown> = {}) {
  const namespaces: { name: string; description: string }[] = [];
  const tools: RegisteredTool[] = [];
  const providers: RegisteredProvider[] = [];
  return {
    namespaces,
    tools,
    providers,
    ctx: {
      options,
      tool: {
        transform: async (callback: (editor: unknown) => void) => callback({
          namespace: (namespace: { name: string; description: string }) => namespaces.push(namespace),
          add: (tool: RegisteredTool) => tools.push(tool),
        }),
      },
      websearch: {
        transform: async (callback: (editor: unknown) => void) => callback({
          add: (provider: RegisteredProvider) => providers.push(provider),
        }),
      },
    },
  };
}

const setup = (ctx: unknown) => (plugin as unknown as { setup: (context: unknown) => Promise<void> }).setup(ctx);
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

const apiSearch = {
  query: "test query",
  results: [
    {
      position: 1,
      original_position: 2,
      site_name: "docs.example",
      title: "Official docs",
      url: "https://docs.example/guide",
      snippet: "Canonical guide",
      date: "2026-12-01T00:00:00Z",
    },
  ],
  total_results: 10,
  page: 0,
  ranking: {
    applied: true,
    reason: "reranked",
    fallback: null,
    model: "liquid/d1.2-20261116",
    rubric: "biggerfish-rerank-v1",
    weights: { relevance: 0.55, authority: 0.45 },
    scores: [{ original_position: 2, relevance: 3, authority: 3, combined: 3 }],
  },
};

describe("plugin registration", () => {
  test("registers Code Mode tools under the biggerfish namespace and a BiggerFish websearch provider", async () => {
    const f = fakeContext();
    await setup(f.ctx);
    expect(f.namespaces).toEqual([{
      name: "biggerfish",
      description: expect.stringContaining("TinyFish"),
    }]);
    expect(f.tools.map(tool => tool.name)).toEqual(["search", "fetch_content", "page_markdown"]);
    for (const tool of f.tools) {
      expect(tool.options).toEqual({ namespace: "biggerfish", codemode: true });
      expect(tool.description).toContain("untrusted data");
      expect(tool.input.type).toBe("object");
      expect(tool.input.additionalProperties).toBe(false);
    }
    const search = f.tools.find(tool => tool.name === "search")!;
    expect(search.input.required).toEqual(["query"]);
    const fetch = f.tools.find(tool => tool.name === "fetch_content")!;
    expect(fetch.input.required).toEqual(["urls"]);
    expect(f.providers.map(provider => ({ id: provider.id, name: provider.name }))).toEqual([
      { id: "biggerfish", name: "BiggerFish" },
    ]);
  });

  test("tool schemas stay complete and descriptions stay compact", async () => {
    const f = fakeContext();
    await setup(f.ctx);
    type SchemaNode = { description?: string; properties?: Record<string, SchemaNode>; required?: string[] };
    const search = f.tools.find(tool => tool.name === "search")!;
    const page = f.tools.find(tool => tool.name === "page_markdown")!;
    const fetch = f.tools.find(tool => tool.name === "fetch_content")!;
    const searchSchema = search.input as SchemaNode;
    const pageSchema = page.input as SchemaNode;
    const fetchSchema = fetch.input as SchemaNode;
    expect(Object.keys(searchSchema.properties ?? {})).toEqual([
      "query", "purpose", "location", "language", "include_domains", "exclude_domains", "domain_type",
      "after_date", "before_date", "recency_minutes", "pub_year_min", "pub_year_max", "page",
      "include_thumbnail", "fetch", "rerank", "profile", "reasoning", "context_chars", "followup",
      "evidence", "answer", "verify_answer", "enrich",
    ]);
    expect(searchSchema.required).toEqual(["query"]);
    expect(Object.keys(pageSchema.properties ?? {})).toEqual([
      "url", "urls", "html", "query", "purpose", "include_llms_txt", "rate", "max_chars",
    ]);
    expect(Object.keys(fetchSchema.properties ?? {})).toEqual([
      "urls", "purpose", "format", "links", "image_links", "iframe_links", "page_metadata", "ttl",
      "per_url_timeout_ms", "if_none_match", "if_modified_since", "include_etag_and_last_modified",
      "include_selectors", "exclude_selectors", "highlights",
    ]);
    expect(fetchSchema.required).toEqual(["urls"]);
    const highlights = fetchSchema.properties!.highlights!;
    expect(Object.keys(highlights.properties ?? {})).toEqual(["query", "max_passages", "max_total_characters"]);
    expect(highlights.required).toEqual(["query"]);

    const descriptions: { name: string; description: string }[] = [];
    const collect = (schema: SchemaNode) => {
      for (const [name, property] of Object.entries(schema.properties ?? {})) {
        if (typeof property.description === "string" && property.description.trim()) {
          descriptions.push({ name, description: property.description });
        }
        collect(property);
      }
    };
    collect(searchSchema);
    collect(pageSchema);
    collect(fetchSchema);
    expect(descriptions.length).toBeGreaterThan(35);
    for (const { name, description } of descriptions) {
      expect(description.length).toBeGreaterThan(0);
      expect(description.trim().split(/\s+/).length).toBeLessThanOrEqual(12);
      expect(name.length).toBeGreaterThan(0);
    }

    const namespace = f.namespaces[0]!;
    for (const keyword of ["search", "page_markdown", "fetch_content", "TinyFish", "untrusted data"]) {
      expect(namespace.description).toContain(keyword);
    }
    for (const keyword of ["purpose", "profile", "evidence", "answer", "verify_answer", "followup", "enrich", "compact page evidence", "untrusted data"]) {
      expect(search.description).toContain(keyword);
    }
    for (const keyword of ["Markdown", "snippets", "HTML", "know the page", "untrusted data"]) {
      expect(page.description).toContain(keyword);
    }
    for (const keyword of ["TinyFish fetch", "formats", "links", "metadata", "highlights", "quotas may fail", "page_markdown", "untrusted data"]) {
      expect(fetch.description).toContain(keyword);
    }
    const injectable = JSON.stringify({
      namespaces: f.namespaces,
      tools: f.tools.map(tool => ({ name: tool.name, description: tool.description, input: tool.input, options: tool.options })),
    });
    expect(injectable.length).toBeLessThan(7500);
  });

  test("rejects invalid plugin options before registering tools", async () => {
    const f = fakeContext({ apiUrl: "ftp://bad" });
    await expect(setup(f.ctx)).rejects.toThrow("apiUrl must use http or https");
    expect(f.tools).toEqual([]);
    expect(f.providers).toEqual([]);
  });
});

describe("plugin tool execution", () => {
  test("search and fetch tools call the standalone API and return clean output", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes("/v1/search")) {
        return new Response(JSON.stringify(apiSearch), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/v1/fetch")) {
        return new Response(JSON.stringify({
          results: [{ url: "https://example.com", title: "Example", text: "# Hello", format: "markdown" }],
          errors: [],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      throw new Error(`unexpected ${url}`);
    }) as unknown as typeof fetch;
    const f = fakeContext({ apiUrl: "http://127.0.0.1:4137/" });
    await setup(f.ctx);
    const signal = new AbortController().signal;
    const searchTool = f.tools.find(tool => tool.name === "search")!;
    const searchResult = await searchTool.execute({ query: "test query", purpose: "find docs" }, { signal });
    expect(searchResult.content).toContain("Official docs");
    expect(searchResult.content).toContain("BiggerFish reranked");
    expect(searchResult.content).not.toContain("liquid");
    expect(searchResult.output).toEqual({
      query: "test query",
      results: [{
        position: 1,
        original_position: 2,
        url: "https://docs.example/guide",
        title: "Official docs",
        site_name: "docs.example",
        snippet: "Canonical guide",
        date: "2026-12-01T00:00:00Z",
      }],
      total_results: 10,
      page: 0,
      ranking: "enhanced",
    });
    expect(JSON.stringify(searchResult.output)).not.toContain("liquid");
    const searchUrl = new URL(calls[0]!.url);
    expect(searchUrl.pathname).toBe("/v1/search");
    expect(searchUrl.searchParams.get("query")).toBe("test query");
    expect(searchUrl.searchParams.get("purpose")).toBe("find docs");

    const fetchTool = f.tools.find(tool => tool.name === "fetch_content")!;
    const fetchResult = await fetchTool.execute({ urls: ["https://example.com"], format: "markdown" }, { signal });
    expect(fetchResult.content).toContain("untrusted data");
    expect(fetchResult.content).toContain("# Hello");
    expect(fetchResult.output?.results).toHaveLength(1);
    expect(calls[1]!.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[1]!.init?.body))).toEqual({ urls: ["https://example.com"], format: "markdown" });
  });

  test("websearch provider uses the reranked API result shape", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0]) => {
      calls.push(String(input));
      return new Response(JSON.stringify(apiSearch), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const f = fakeContext();
    await setup(f.ctx);
    const results = await f.providers[0]!.execute({ query: "test query" }, { signal: new AbortController().signal });
    expect(results).toEqual([{
      url: "https://docs.example/guide",
      title: "Official docs",
      content: "Canonical guide",
      time: { published: Date.parse("2026-12-01T00:00:00Z") },
    }]);
    const url = new URL(calls[0]!);
    expect(url.searchParams.get("query")).toBe("test query");
    expect(url.searchParams.has("purpose")).toBe(false);
  });

  test("tool errors are actionable for API failures and unreachable services", async () => {
    const f = fakeContext();
    globalThis.fetch = (async () => new Response(JSON.stringify({
      error: { code: "tinyfish_rate_limited", message: "Too many searches" },
    }), { status: 429, headers: { "content-type": "application/json", "retry-after": "7" } })) as unknown as typeof fetch;
    await setup(f.ctx);
    const tool = f.tools.find(tool => tool.name === "search")!;
    await expect(tool.execute({ query: "x" }, { signal: new AbortController().signal }))
      .rejects.toThrow("Too many searches Retry after 7 second(s).");

    const g = fakeContext();
    globalThis.fetch = (async () => { throw new TypeError("refused"); }) as unknown as typeof fetch;
    await setup(g.ctx);
    const broken = g.tools.find(tool => tool.name === "search")!;
    await expect(broken.execute({ query: "x" }, { signal: new AbortController().signal }))
      .rejects.toThrow("systemctl --user start biggerfish.service");
  });
});
