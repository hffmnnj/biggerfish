import type { FetchInput, SearchInput } from "./validate.ts";
import { HttpError, RequestAbortedError } from "./errors.ts";

export interface SearchResult {
  position: number;
  site_name?: string;
  snippet?: string;
  title: string;
  url: string;
  date?: string;
  publisher?: string;
  authors?: string[];
  venue?: string;
  pub_year?: number;
  citation_count?: number;
  pdf_url?: string;
  thumbnail_url?: string;
  original_position?: number;
  followup_position?: number;
  [key: string]: unknown;
}

export interface SearchResponse {
  query: string;
  results: SearchResult[];
  total_results: number;
  page: number;
}

export interface FetchResponse {
  results: Record<string, unknown>[];
  errors: Record<string, unknown>[];
  [key: string]: unknown;
}

export interface CallOptions {
  fetchImpl: typeof fetch;
  signal?: AbortSignal;
  timeoutMs: number;
}

function abortedError(): RequestAbortedError {
  return new RequestAbortedError();
}

async function requestJsonWithTimeout(url: string, init: RequestInit, options: CallOptions, label: "search" | "fetch"): Promise<unknown> {
  if (options.signal?.aborted) throw abortedError();
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs);
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await options.fetchImpl(url, { ...init, signal: controller.signal, redirect: "error" });
    if (!response.ok) return await upstreamError(response, label);
    try {
      const body: unknown = await response.json();
      controller.signal.throwIfAborted();
      return body;
    } catch (error) {
      if (controller.signal.aborted) throw error;
      throw new HttpError(502, "tinyfish_invalid_response", "TinyFish returned invalid JSON");
    }
  } catch (error) {
    if (options.signal?.aborted) throw abortedError();
    if (timedOut) throw new HttpError(504, "tinyfish_timeout", "TinyFish request timed out");
    if (error instanceof HttpError) throw error;
    throw new HttpError(502, "tinyfish_unreachable", "TinyFish request failed");
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

async function upstreamError(response: Response, label: string): Promise<never> {
  if (response.status === 403) {
    let upstreamCode: unknown;
    try {
      const body = await response.json() as { error?: { code?: unknown } };
      upstreamCode = body?.error?.code;
    } catch {
      // An unparseable body is still a forbidden response.
    }
    if (upstreamCode === "INSUFFICIENT_CREDITS") {
      throw new HttpError(502, "tinyfish_insufficient_credits", "TinyFish wallet balance is insufficient");
    }
    throw new HttpError(502, "tinyfish_forbidden", "TinyFish rejected the request");
  }
  void response.body?.cancel().catch(() => {});
  const retryAfter = response.headers.get("retry-after") ?? undefined;
  if (response.status === 429) throw new HttpError(429, "tinyfish_rate_limited", "TinyFish rate limited the request", { retryAfter });
  if (response.status === 400 || response.status === 422) throw new HttpError(400, "tinyfish_invalid_request", "TinyFish rejected the search or fetch parameters");
  if (response.status === 401) throw new HttpError(502, "tinyfish_auth_failed", "TinyFish rejected the configured API key");
  if (response.status === 402) throw new HttpError(502, "tinyfish_insufficient_credits", "TinyFish wallet balance is insufficient");
  if (response.status === 503) throw new HttpError(503, "tinyfish_unavailable", "TinyFish is unavailable", { retryAfter });
  throw new HttpError(502, "tinyfish_upstream_error", `TinyFish ${label} failed with status ${response.status}`);
}

function searchQueryString(input: SearchInput): string {
  const params = new URLSearchParams();
  params.set("query", input.query);
  if (input.purpose !== undefined) params.set("purpose", input.purpose);
  if (input.location !== undefined) params.set("location", input.location);
  if (input.language !== undefined) params.set("language", input.language);
  if (input.include_domains !== undefined) params.set("include_domains", input.include_domains);
  if (input.exclude_domains !== undefined) params.set("exclude_domains", input.exclude_domains);
  if (input.domain_type !== undefined) params.set("domain_type", input.domain_type);
  if (input.after_date !== undefined) params.set("after_date", input.after_date);
  if (input.before_date !== undefined) params.set("before_date", input.before_date);
  if (input.recency_minutes !== undefined) params.set("recency_minutes", String(input.recency_minutes));
  if (input.pub_year_min !== undefined) params.set("pub_year_min", String(input.pub_year_min));
  if (input.pub_year_max !== undefined) params.set("pub_year_max", String(input.pub_year_max));
  if (input.page !== undefined) params.set("page", String(input.page));
  if (input.include_thumbnail !== undefined) params.set("include_thumbnail", String(input.include_thumbnail));
  if (input.fetch !== undefined) params.set("fetch", input.fetch);
  return params.toString();
}

function count(value: unknown, max = Number.MAX_SAFE_INTEGER): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max ? value : undefined;
}

function normalizeResult(raw: unknown, index: number, paper: boolean): SearchResult {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish returned a malformed search result");
  }
  const item = raw as Record<string, unknown>;
  const result: SearchResult = {
    ...item,
    position: typeof item.position === "number" && Number.isFinite(item.position) ? item.position : index + 1,
    title: typeof item.title === "string" ? item.title : "",
    url: typeof item.url === "string" ? item.url : "",
  };
  if (typeof item.snippet !== "string") delete result.snippet;
  if (typeof item.site_name !== "string") delete result.site_name;
  delete result.followup_position;
  if (paper) {
    // TinyFish's paper results use year and cited_by_count; expose our public field names as well.
    result.pub_year = count(item.year, 9999) ?? count(item.pub_year, 9999);
    result.citation_count = count(item.cited_by_count) ?? count(item.citation_count);
  }
  return result;
}

export async function searchTinyfish(
  input: SearchInput,
  apiKey: string,
  endpoint: string,
  options: CallOptions,
): Promise<SearchResponse> {
  const url = `${endpoint}?${searchQueryString(input)}`;
  const body = await requestJsonWithTimeout(url, {
    method: "GET",
    headers: { "X-API-Key": apiKey, Accept: "application/json" },
  }, options, "search");
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish returned a malformed search response");
  }
  const object = body as Record<string, unknown>;
  if (!Array.isArray(object.results)) {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish response is missing results");
  }
  const paper = input.domain_type === "research_paper";
  const normalized = object.results.map((row, index) => normalizeResult(row, index, paper));
  const results = paper && (input.pub_year_min !== undefined || input.pub_year_max !== undefined)
    ? normalized.filter(row => row.pub_year !== undefined &&
      row.pub_year >= (input.pub_year_min ?? 0) && row.pub_year <= (input.pub_year_max ?? 9999))
    : normalized;
  return {
    query: typeof object.query === "string" ? object.query : input.query,
    results,
    total_results: typeof object.total_results === "number" && Number.isFinite(object.total_results)
      ? object.total_results : normalized.length,
    page: typeof object.page === "number" && Number.isFinite(object.page) ? object.page : (input.page ?? 0),
  };
}

export async function fetchTinyfish(
  input: FetchInput,
  apiKey: string,
  endpoint: string,
  options: CallOptions,
): Promise<FetchResponse> {
  const body = await requestJsonWithTimeout(endpoint, {
    method: "POST",
    headers: { "X-API-Key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(input),
  }, options, "fetch");
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish returned a malformed fetch response");
  }
  const object = body as Record<string, unknown>;
  if (!Array.isArray(object.results) || !Array.isArray(object.errors)) {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish response is missing results or errors");
  }
  return object as FetchResponse;
}
