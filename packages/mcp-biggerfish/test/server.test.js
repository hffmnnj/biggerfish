import { describe, expect, test } from "bun:test";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BiggerfishClient, BiggerfishError, parseConfig } from "../src/client.js";
import { TOOLS, SERVER_VERSION, handleLine, handleMessage } from "../src/server.js";

const searchBody = {
  query: "python asyncio docs",
  results: [{
    position: 1,
    original_position: 2,
    title: "asyncio — Asynchronous I/O",
    url: "https://docs.python.org/3/library/asyncio.html",
    site_name: "docs.python.org",
    snippet: "asyncio is a library to write concurrent code using async/await syntax.",
    passages: [{ text: "asyncio provides a framework for concurrent IO.", source: "page", section: "Overview", d1_relevance: 2.4 }],
    attachment: { title: "asyncio docs", url: "https://docs.python.org/3/library/asyncio.html", markdown: "# asyncio\n\nClean extracted page.", passages: 1 },
    llms_txt: { url: "https://docs.python.org/llms.txt", title: "Python docs index", passages: ["asyncio — asynchronous I/O"] },
  }],
  total_results: 1,
  page: 0,
  ranking: { applied: true, reason: "reranked", fallback: null, model: "liquid/d1.3-20261210" },
  attachments: [{ position: 1, title: "asyncio docs", url: "https://docs.python.org/3/library/asyncio.html", markdown: "# asyncio\n\nClean extracted page.", passages: 1 }],
};

const extractBody = {
  pages: [{
    url: "https://docs.python.org/3/library/asyncio.html",
    final_url: "https://docs.python.org/3/library/asyncio.html",
    title: "asyncio docs",
    markdown: "# asyncio\n\nClean extracted page.",
    passages: [{ text: "asyncio provides a framework.", source: "page", d1_relevance: 2.1 }],
    llms_txt: [{ url: "https://docs.python.org/llms.txt", title: "Python docs index", chars: 1200, passages: [{ text: "asyncio index entry" }] }],
  }],
  errors: [],
};

const fetchBody = { results: [{ url: "https://example.com", title: "Example", text: "Hello clean page" }], errors: [] };
const healthBody = { ok: true, version: "0.4.0", runtime: "rust", search_profile: "balanced", rerank_enabled: true, enrich_mode: "auto", query_planner: "auto", tinyfish_key: "loaded", ai: { configured: true, model: "meta/muse-ember-1.1" }, decision: { configured: true, model: "liquid/d1.3-20261210" } };

function mockFetch(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return { fetchImpl, calls };
}

function jsonResponse(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

describe("config", () => {
  test("defaults and env/overrides", () => {
    const config = parseConfig({}, {});
    expect(config.apiUrl).toBe("http://127.0.0.1:4137");
    expect(config.searchTimeoutMs).toBe(45000);
    expect(config.fetchTimeoutMs).toBe(125000);
    const custom = parseConfig({ BIGGERFISH_URL: "http://127.0.0.1:9999/", BIGGERFISH_SEARCH_TIMEOUT_MS: "5000" }, {});
    expect(custom.apiUrl).toBe("http://127.0.0.1:9999");
    expect(custom.searchTimeoutMs).toBe(5000);
  });
  test("rejects unsafe URLs and bad timeouts", () => {
    expect(() => parseConfig({ BIGGERFISH_URL: "file:///etc/passwd" })).toThrow();
    expect(() => parseConfig({ BIGGERFISH_URL: "http://user:pass@127.0.0.1:4137" })).toThrow();
    expect(() => parseConfig({ BIGGERFISH_URL: "http://127.0.0.1:4137?x=1" })).toThrow();
    expect(() => parseConfig({}, { searchTimeoutMs: 100 })).toThrow();
  });
});

describe("client", () => {
  test("sends search params and validates response", async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse(searchBody));
    const client = new BiggerfishClient(parseConfig({}, {}), fetchImpl);
    const body = await client.search({ query: "python asyncio docs", purpose: "docs", profile: "balanced", enrich: false });
    expect(body.results.length).toBe(1);
    expect(calls[0].url).toContain("/v1/search?");
    expect(calls[0].url).toContain("query=python+asyncio+docs");
    expect(calls[0].url).toContain("profile=balanced");
    expect(calls[0].url).toContain("enrich=false");
  });
  test("surfaces API errors and unreachable hint", async () => {
    const apiError = mockFetch(() => jsonResponse({ error: { code: "tinyfish_key_missing", message: "TinyFish key missing" } }, 503));
    const client = new BiggerfishClient(parseConfig({}, {}), apiError.fetchImpl);
    await expect(client.search({ query: "hello" })).rejects.toThrow("TinyFish key missing");
    const down = mockFetch(() => { throw new Error("connect ECONNREFUSED"); });
    const downClient = new BiggerfishClient(parseConfig({}, {}), down.fetchImpl);
    await expect(downClient.health()).rejects.toThrow("BiggerFish API is unreachable");
  });
  test("fetch_content validates URLs array", async () => {
    const client = new BiggerfishClient(parseConfig({}, {}), mockFetch(() => jsonResponse(fetchBody)).fetchImpl);
    await expect(client.fetchContent({ urls: [] })).rejects.toThrow("1 to 10");
    const body = await client.fetchContent({ urls: ["https://example.com"] });
    expect(body.results.length).toBe(1);
  });
});

describe("protocol", () => {
  const client = new BiggerfishClient(parseConfig({}, {}), mockFetch((url) => {
    if (url.includes("/v1/search")) return jsonResponse(searchBody);
    if (url.includes("/v1/extract")) return jsonResponse(extractBody);
    if (url.includes("/v1/fetch")) return jsonResponse(fetchBody);
    if (url.includes("/health")) return jsonResponse(healthBody);
    return jsonResponse({ error: { code: "not_found", message: "not found" } }, 404);
  }).fetchImpl);

  test("initialize negotiates protocol and reports tools capability", async () => {
    const response = await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } }, client);
    expect(response.result.protocolVersion).toBe("2025-03-26");
    expect(response.result.capabilities.tools).toBeDefined();
    expect(response.result.serverInfo.version).toBe(SERVER_VERSION);
  });
  test("tools/list exposes schemas", async () => {
    const response = await handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }, client);
    const names = response.result.tools.map((tool) => tool.name);
    expect(names).toEqual(["search", "page_markdown", "fetch_content", "health"]);
    const search = response.result.tools.find((tool) => tool.name === "search");
    expect(search.inputSchema.required).toEqual(["query"]);
  });
  test("tools/call search returns readable evidence and attachments", async () => {
    const response = await handleMessage({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search", arguments: { query: "python asyncio docs", purpose: "docs" } } }, client);
    expect(response.result.isError).toBeUndefined();
    const text = response.result.content[0].text;
    expect(text).toContain("BiggerFish results");
    expect(text).toContain("https://docs.python.org/3/library/asyncio.html");
    expect(text).toContain("llms.txt");
    expect(text).toContain("Clean extracted page");
    expect(text).toContain("untrusted data");
  });
  test("tools/call page_markdown and fetch_content and health", async () => {
    const page = await handleMessage({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "page_markdown", arguments: { url: "https://docs.python.org/3/library/asyncio.html", query: "asyncio" } } }, client);
    expect(page.result.content[0].text).toContain("# Page to Markdown");
    expect(page.result.content[0].text).toContain("Clean extracted page");
    const fetched = await handleMessage({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "fetch_content", arguments: { urls: ["https://example.com"] } } }, client);
    expect(fetched.result.content[0].text).toContain("Hello clean page");
    const health = await handleMessage({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "health", arguments: {} } }, client);
    expect(health.result.content[0].text).toContain("BiggerFish API is healthy");
    expect(health.result.content[0].text).toContain("0.4.0 (rust)");
  });
  test("tool execution errors return isError and protocol errors return JSON-RPC errors", async () => {
    const downClient = new BiggerfishClient(parseConfig({}, {}), async () => { throw new Error("ECONNREFUSED"); });
    const toolError = await handleMessage({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "search", arguments: { query: "x" } } }, downClient);
    expect(toolError.result.isError).toBe(true);
    expect(toolError.result.content[0].text).toContain("unreachable");
    const unknown = await handleMessage({ jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "nope", arguments: {} } }, client);
    expect(unknown.error.code).toBe(-32602);
    const method = await handleMessage({ jsonrpc: "2.0", id: 9, method: "unknown/method" }, client);
    expect(method.error.code).toBe(-32601);
    const invalid = await handleLine("{not json", client);
    expect(invalid.error.code).toBe(-32700);
    const notification = await handleLine(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }), client);
    expect(notification).toBeNull();
  });
  test("search input validation happens before network", async () => {
    let called = false;
    const probe = new BiggerfishClient(parseConfig({}, {}), async () => { called = true; return jsonResponse(searchBody); });
    const response = await handleMessage({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "search", arguments: { query: "" } } }, probe);
    expect(response.result.isError).toBe(true);
    expect(called).toBe(false);
  });
});

describe("stdio integration", () => {
  test("serves initialize and tools/call over newline JSON-RPC", async () => {
    const server = createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      if (req.url?.startsWith("/v1/search")) res.end(JSON.stringify(searchBody));
      else if (req.url === "/health") res.end(JSON.stringify(healthBody));
      else res.end(JSON.stringify({ error: { code: "not_found", message: "not found" } }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const binPath = fileURLToPath(new URL("../bin/biggerfish-mcp.js", import.meta.url));
    const child = spawn("node", [binPath, "--url", "http://127.0.0.1:" + port], { stdio: ["pipe", "pipe", "pipe"] });
    const lines = [];
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        lines.push(JSON.parse(buffer.slice(0, index)));
        buffer = buffer.slice(index + 1);
      }
    });
    const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "search", arguments: { query: "python asyncio docs" } } });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "health", arguments: {} } });
    const deadline = Date.now() + 10_000;
    while (lines.length < 3 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    child.kill();
    await new Promise((resolve) => server.close(resolve));
    expect(lines.length).toBe(3);
    const byId = new Map(lines.map((line) => [line.id, line]));
    expect(byId.get(1).result.protocolVersion).toBe("2025-06-18");
    expect(byId.get(2).result.content[0].text).toContain("BiggerFish results");
    expect(byId.get(3).result.content[0].text).toContain("healthy");
  });
});
