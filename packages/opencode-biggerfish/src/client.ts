import type { PluginConfig } from "./config.ts";

export type DomainType = "web" | "news" | "research_paper";

export interface SearchInput {
  query: string;
  purpose?: string;
  location?: string;
  language?: string;
  include_domains?: string;
  exclude_domains?: string;
  domain_type?: DomainType;
  after_date?: string;
  before_date?: string;
  recency_minutes?: number;
  pub_year_min?: number;
  pub_year_max?: number;
  page?: number;
  include_thumbnail?: boolean;
  fetch?: string;
  rerank?: boolean;
  profile?: "fast" | "balanced" | "thorough" | "deep";
  reasoning?: "minimal" | "low" | "medium";
  context_chars?: number;
}

export interface SearchResult {
  position: number;
  original_position?: number;
  site_name?: string;
  title?: string;
  url: string;
  snippet?: string;
  date?: string;
  publisher?: string;
  authors?: string[];
  venue?: string;
  pub_year?: number;
  citation_count?: number;
  pdf_url?: string;
  thumbnail_url?: string;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
  total_results: number;
  page: number;
  ranking: {
    applied: boolean;
    reason: string;
    fallback: string | null;
    model?: string;
    rubric?: string;
    latency_ms?: number;
    usage?: { input_tokens?: number | null; output_tokens?: number | null; cost?: number | null };
  };
}

export interface FetchInput {
  urls: string[];
  purpose?: string;
  format?: "markdown" | "html" | "json";
  links?: boolean;
  image_links?: boolean;
  iframe_links?: boolean;
  page_metadata?: boolean;
  ttl?: number;
  per_url_timeout_ms?: number;
  if_none_match?: string;
  if_modified_since?: string;
  include_etag_and_last_modified?: boolean;
  include_selectors?: string[];
  exclude_selectors?: string[];
  highlights?: {
    query: string;
    max_passages?: number;
    max_total_characters?: number;
  };
}

export interface FetchResponse {
  results: Record<string, unknown>[];
  errors: Record<string, unknown>[];
  [key: string]: unknown;
}

export class BiggerfishError extends Error {
  readonly code: string;
  readonly status?: number;
  readonly retryAfter?: string;

  constructor(code: string, message: string, options: { status?: number; retryAfter?: string } = {}) {
    super(message);
    this.name = "BiggerfishError";
    this.code = code;
    this.status = options.status;
    this.retryAfter = options.retryAfter;
  }
}

const SEARCH_FIELDS: (keyof SearchInput)[] = [
  "query", "purpose", "location", "language", "include_domains", "exclude_domains", "domain_type",
  "after_date", "before_date", "recency_minutes", "pub_year_min", "pub_year_max", "page",
  "include_thumbnail", "fetch", "rerank", "profile", "reasoning", "context_chars",
];

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(status: number, body: unknown): { code: string; message: string } {
  if (isObject(body) && isObject(body.error)) {
    const code = typeof body.error.code === "string" && body.error.code ? body.error.code : "http_error";
    const message = typeof body.error.message === "string" && body.error.message
      ? body.error.message
      : `BiggerFish API request failed (${status})`;
    return { code, message: message.slice(0, 500) };
  }
  return { code: "http_error", message: `BiggerFish API request failed (${status})` };
}

export class BiggerfishClient {
  readonly config: PluginConfig;
  readonly fetchImpl: typeof fetch;

  constructor(config: PluginConfig, fetchImpl: typeof fetch = fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  private async request(path: string, init: RequestInit, timeoutMs: number, parentSignal?: AbortSignal): Promise<unknown> {
    if (parentSignal?.aborted) throw new BiggerfishError("aborted", "BiggerFish request was cancelled");
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onAbort = () => controller.abort();
    parentSignal?.addEventListener("abort", onAbort, { once: true });
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.config.apiUrl}${path}`, { ...init, signal: controller.signal, redirect: "error" });
    } catch {
      if (parentSignal?.aborted) throw new BiggerfishError("aborted", "BiggerFish request was cancelled");
      if (timedOut) {
        throw new BiggerfishError("timeout", `BiggerFish API timed out after ${timeoutMs}ms at ${this.config.apiUrl}`);
      }
      throw new BiggerfishError(
        "unreachable",
        `BiggerFish API is unreachable at ${this.config.apiUrl}. Start it with: systemctl --user start biggerfish.service`,
      );
    } finally {
      clearTimeout(timer);
      parentSignal?.removeEventListener("abort", onAbort);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      if (parentSignal?.aborted) throw new BiggerfishError("aborted", "BiggerFish request was cancelled");
      if (!response.ok) throw new BiggerfishError("http_error", `BiggerFish API request failed (${response.status})`, { status: response.status });
      throw new BiggerfishError("invalid_response", "BiggerFish API returned invalid JSON");
    }
    if (!response.ok) {
      const parsed = errorMessage(response.status, body);
      const retryAfter = response.headers.get("retry-after") ?? undefined;
      const suffix = response.status === 429 && retryAfter
        ? ` Retry after ${retryAfter} second(s).`
        : "";
      throw new BiggerfishError(parsed.code, `${parsed.message}${suffix}`, { status: response.status, retryAfter });
    }
    return body;
  }

  async search(input: SearchInput, signal?: AbortSignal): Promise<SearchResponse> {
    const params = new URLSearchParams();
    for (const field of SEARCH_FIELDS) {
      const value = input[field];
      if (value === undefined || value === null) continue;
      params.set(field, typeof value === "boolean" ? String(value) : String(value));
    }
    const body = await this.request(`/v1/search?${params.toString()}`, { method: "GET", headers: { Accept: "application/json" } }, this.config.searchTimeoutMs, signal);
    if (!isObject(body) || typeof body.query !== "string" || !Array.isArray(body.results) ||
        typeof body.total_results !== "number" || typeof body.page !== "number" || !isObject(body.ranking) ||
        typeof body.ranking.applied !== "boolean") {
      throw new BiggerfishError("invalid_response", "BiggerFish API returned a malformed search response");
    }
    const results: SearchResult[] = [];
    for (const raw of body.results) {
      if (!isObject(raw) || typeof raw.url !== "string" || typeof raw.position !== "number") {
        throw new BiggerfishError("invalid_response", "BiggerFish API returned a malformed search result");
      }
      results.push(raw as unknown as SearchResult);
    }
    return {
      query: body.query,
      results,
      total_results: body.total_results,
      page: body.page,
      ranking: {
        applied: body.ranking.applied,
        reason: typeof body.ranking.reason === "string" ? body.ranking.reason : "unknown",
        fallback: typeof body.ranking.fallback === "string" ? body.ranking.fallback : null,
      },
    };
  }

  async fetchContent(input: FetchInput, signal?: AbortSignal): Promise<FetchResponse> {
    const body = await this.request("/v1/fetch", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(input),
    }, this.config.fetchTimeoutMs, signal);
    if (!isObject(body) || !Array.isArray(body.results) || !Array.isArray(body.errors)) {
      throw new BiggerfishError("invalid_response", "BiggerFish API returned a malformed fetch response");
    }
    return body as FetchResponse;
  }
}
