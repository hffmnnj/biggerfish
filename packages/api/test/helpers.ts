import { MODEL_ID, type ServerConfig } from "../src/config.ts";
import type { LoadedKeys } from "../src/keys.ts";
import { createHandler, type HandlerOptions } from "../src/handler.ts";
import type { SearchResult } from "../src/tinyfish.ts";

export function testConfig(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    host: "127.0.0.1",
    port: 4137,
    configDir: "/nonexistent-biggerfish-test",
    rerankEnabled: true,
    museEnabled: true,
    followupMode: "opt-in",
    searchProfile: "fast",
    museTimeoutMs: 1000,
    decisionTimeoutMs: 1000,
    searchTimeoutMs: 1000,
    fetchTimeoutMs: 1000,
    openRouterEndpoint: "https://openrouter.test/api/alpha/decisions",
    tinyfishSearchEndpoint: "https://tinyfish.test/search",
    tinyfishFetchEndpoint: "https://tinyfish.test/fetch",
    tinyfishKeyFile: "/nonexistent-biggerfish-test/tinyfish.key",
    openRouterKeyFile: "/nonexistent-biggerfish-test/openrouter.key",
    ...overrides,
  };
}

export const TEST_KEYS: LoadedKeys = {
  tinyfish: "tf-test-secret-key",
  openrouter: "sk-or-v1-test-secret-key",
  tinyfishSource: "file",
  openrouterSource: "file",
};

export function testKeys(overrides: Partial<LoadedKeys> = {}): LoadedKeys {
  return { ...TEST_KEYS, ...overrides };
}

export function rawResults(): SearchResult[] {
  return [
    { position: 1, site_name: "aggregator.example", title: "Generic list of tools", url: "https://aggregator.example/list", snippet: "A thin listicle with ten tools." },
    { position: 2, site_name: "docs.example", title: "Official documentation", url: "https://docs.example/guide", snippet: "Canonical guide with complete details." },
    { position: 3, site_name: "blog.example", title: "Deep practitioner guide", url: "https://blog.example/deep", snippet: "Detailed examples and tradeoffs." },
  ];
}

export function searchResponse(results: SearchResult[] = rawResults()): Record<string, unknown> {
  return { query: "test query", results, total_results: results.length, page: 0 };
}

export function probabilities(level: number, levels = 4): number[] {
  const values = Array.from({ length: levels }, () => 0);
  values[level] = 1;
  return values;
}

export function softProbabilities(high: number, levels = 4): number[] {
  const values = Array.from({ length: levels }, (_, index) => (index === high ? 0.85 : 0.15 / (levels - 1)));
  return values;
}

export function scoreAnswer(values: number[]): Record<string, unknown> {
  const probabilitiesObject: Record<string, number> = {};
  let expected = 0;
  values.forEach((value, index) => {
    probabilitiesObject[String(index)] = value;
    expected += value * index;
  });
  return {
    type: "score",
    score: expected,
    probabilities: probabilitiesObject,
    confidence: Math.max(...values) - 0.5,
  };
}

export function decisionResponse(
  count: number,
  scoreFor: (index: number) => { relevance: number[]; authority: number[] },
  model = MODEL_ID,
): Record<string, unknown> {
  const answers: Record<string, unknown> = {};
  for (let index = 0; index < count; index++) {
    const { relevance, authority } = scoreFor(index);
    answers[`r${index + 1}_relevance`] = scoreAnswer(relevance);
    answers[`r${index + 1}_authority`] = scoreAnswer(authority);
  }
  return {
    model,
    answers,
    usage: { input_tokens: 500, output_tokens: 0, cost: 0.00001 },
  };
}

export function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export interface RecordedCall {
  url: string;
  init?: RequestInit;
}

export function fakeFetch(routes: {
  tinyfish?: (url: string, init?: RequestInit) => Response | Promise<Response>;
  openrouter?: (url: string, init?: RequestInit) => Response | Promise<Response>;
  muse?: (url: string, init?: RequestInit) => Response | Promise<Response>;
  fetch?: (url: string, init?: RequestInit) => Response | Promise<Response>;
}): { fetchImpl: typeof fetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    if (url.startsWith("https://tinyfish.test/search") && routes.tinyfish) return routes.tinyfish(url, init);
    if (url === "https://tinyfish.test/fetch" && routes.fetch) return routes.fetch(url, init);
    if (url === "https://openrouter.test/api/alpha/decisions" && routes.openrouter) return routes.openrouter(url, init);
    if (url === "https://openrouter.ai/api/v1/chat/completions" && routes.muse) return routes.muse(url, init);
    throw new Error(`Unexpected fetch: ${url}`);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

export function handlerWith(fetchImpl: typeof fetch, options: Partial<HandlerOptions> = {}) {
  const logs: Record<string, unknown>[] = [];
  const handler = createHandler({
    config: testConfig(),
    keys: testKeys(),
    fetchImpl,
    now: () => 1000,
    logEvent: (event) => logs.push(event),
    ...options,
  });
  return { handler, logs };
}
