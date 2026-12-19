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

async function requestWithTimeout(url: string, init: RequestInit, options: CallOptions): Promise<Response> {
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
    return await options.fetchImpl(url, { ...init, signal: controller.signal, redirect: "error" });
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
  let upstreamCode: unknown;
  let upstreamMessage: unknown;
  try {
    const body = await response.json() as { error?: { code?: unknown; message?: unknown } };
    upstreamCode = body?.error?.code;
    upstreamMessage = body?.error?.message;
  } catch {
    // Ignore unparseable upstream error bodies.
  }
  const message = typeof upstreamMessage === "string" && upstreamMessage.trim()
    ? upstreamMessage.trim().slice(0, 400)
    : `${label} request failed with status ${response.status}`;
  const retryAfter = response.headers.get("retry-after") ?? undefined;
  if (response.status === 429) throw new HttpError(429, "tinyfish_rate_limited", message, { retryAfter });
  if (response.status === 400 || response.status === 422) throw new HttpError(400, "tinyfish_invalid_request", message);
  if (response.status === 401) throw new HttpError(502, "tinyfish_auth_failed", "TinyFish rejected the configured API key");
  if (response.status === 402) throw new HttpError(502, "tinyfish_insufficient_credits", "TinyFish wallet balance is insufficient");
  if (response.status === 403) {
    const code = upstreamCode === "INSUFFICIENT_CREDITS" ? "tinyfish_insufficient_credits" : "tinyfish_forbidden";
    throw new HttpError(502, code, message);
  }
  if (response.status === 503) throw new HttpError(503, "tinyfish_unavailable", message, { retryAfter });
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

function normalizeResult(raw: unknown, index: number): SearchResult {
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
  return result;
}

export async function searchTinyfish(
  input: SearchInput,
  apiKey: string,
  endpoint: string,
  options: CallOptions,
): Promise<SearchResponse> {
  const url = `${endpoint}?${searchQueryString(input)}`;
  const response = await requestWithTimeout(url, {
    method: "GET",
    headers: { "X-API-Key": apiKey, Accept: "application/json" },
  }, options);
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    await upstreamError(response, "search");
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish returned invalid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish returned a malformed search response");
  }
  const object = body as Record<string, unknown>;
  if (!Array.isArray(object.results)) {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish response is missing results");
  }
  const results = object.results.map(normalizeResult);
  return {
    query: typeof object.query === "string" ? object.query : input.query,
    results,
    total_results: typeof object.total_results === "number" && Number.isFinite(object.total_results)
      ? object.total_results : results.length,
    page: typeof object.page === "number" && Number.isFinite(object.page) ? object.page : (input.page ?? 0),
  };
}

export async function fetchTinyfish(
  input: FetchInput,
  apiKey: string,
  endpoint: string,
  options: CallOptions,
): Promise<FetchResponse> {
  const response = await requestWithTimeout(endpoint, {
    method: "POST",
    headers: { "X-API-Key": apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(input),
  }, options);
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    await upstreamError(response, "fetch");
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish returned invalid JSON");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish returned a malformed fetch response");
  }
  const object = body as Record<string, unknown>;
  if (!Array.isArray(object.results) || !Array.isArray(object.errors)) {
    throw new HttpError(502, "tinyfish_invalid_response", "TinyFish response is missing results or errors");
  }
  return object as FetchResponse;
}
