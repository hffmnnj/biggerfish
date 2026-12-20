export const DEFAULT_API_URL = "http://127.0.0.1:4137";
export const DEFAULT_SEARCH_TIMEOUT_MS = 45_000;
export const DEFAULT_FETCH_TIMEOUT_MS = 125_000;

export const SEARCH_FIELDS = [
  "query", "purpose", "location", "language", "include_domains", "exclude_domains", "domain_type",
  "after_date", "before_date", "recency_minutes", "pub_year_min", "pub_year_max", "page",
  "include_thumbnail", "fetch", "rerank", "profile", "reasoning", "context_chars", "followup",
  "evidence", "answer", "verify_answer", "enrich",
];

export class BiggerfishError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = "BiggerfishError";
    this.code = code;
    this.status = options.status;
    this.retryAfter = options.retryAfter;
  }
}

function isObject(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function timeoutOption(value, name, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isInteger(parsed) || parsed < 1000 || parsed > 300_000) {
    throw new Error(`${name} must be an integer from 1000 to 300000`);
  }
  return parsed;
}

export function parseConfig(env = process.env, overrides = {}) {
  const apiUrlValue = overrides.apiUrl ?? env.BIGGERFISH_URL ?? DEFAULT_API_URL;
  if (typeof apiUrlValue !== "string" || !apiUrlValue.trim()) {
    throw new Error("BIGGERFISH_URL must be a non-empty http(s) URL");
  }
  let parsed;
  try {
    parsed = new URL(apiUrlValue.trim());
  } catch {
    throw new Error("BIGGERFISH_URL must be a valid http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("BIGGERFISH_URL must use http or https");
  }
  if (parsed.username || parsed.password) throw new Error("BIGGERFISH_URL must not contain credentials");
  if (parsed.search || parsed.hash) throw new Error("BIGGERFISH_URL must not contain a query string or fragment");
  return {
    apiUrl: apiUrlValue.trim().replace(/\/+$/, ""),
    searchTimeoutMs: timeoutOption(overrides.searchTimeoutMs ?? env.BIGGERFISH_SEARCH_TIMEOUT_MS, "BIGGERFISH_SEARCH_TIMEOUT_MS", DEFAULT_SEARCH_TIMEOUT_MS),
    fetchTimeoutMs: timeoutOption(overrides.fetchTimeoutMs ?? env.BIGGERFISH_FETCH_TIMEOUT_MS, "BIGGERFISH_FETCH_TIMEOUT_MS", DEFAULT_FETCH_TIMEOUT_MS),
  };
}

function errorMessage(status, body) {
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
  constructor(config, fetchImpl = globalThis.fetch) {
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  async request(path, init, timeoutMs) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.config.apiUrl}${path}`, { ...init, signal: controller.signal, redirect: "error" });
      let body;
      try {
        body = await response.json();
      } catch (error) {
        if (controller.signal.aborted) throw error;
        if (!response.ok) throw new BiggerfishError("http_error", `BiggerFish API request failed (${response.status})`, { status: response.status });
        throw new BiggerfishError("invalid_response", "BiggerFish API returned invalid JSON");
      }
      controller.signal.throwIfAborted();
      if (!response.ok) {
        const parsed = errorMessage(response.status, body);
        const retryAfter = response.headers.get("retry-after") ?? undefined;
        const suffix = response.status === 429 && retryAfter ? ` Retry after ${retryAfter} second(s).` : "";
        throw new BiggerfishError(parsed.code, `${parsed.message}${suffix}`, { status: response.status, retryAfter });
      }
      return body;
    } catch (error) {
      if (timedOut) throw new BiggerfishError("timeout", `BiggerFish API timed out after ${timeoutMs}ms at ${this.config.apiUrl}`);
      if (error instanceof BiggerfishError) throw error;
      throw new BiggerfishError(
        "unreachable",
        `BiggerFish API is unreachable at ${this.config.apiUrl}. Start it with: systemctl --user start biggerfish.service (or run biggerfish-api)`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async search(input) {
    if (!isObject(input) || typeof input.query !== "string" || !input.query.trim()) {
      throw new BiggerfishError("invalid_input", "search requires a non-empty query");
    }
    if (input.query.length > 2000) throw new BiggerfishError("invalid_input", "query must be at most 2000 characters");
    const params = new URLSearchParams();
    for (const field of SEARCH_FIELDS) {
      const value = input[field];
      if (value === undefined || value === null) continue;
      params.set(field, typeof value === "boolean" ? String(value) : String(value));
    }
    const body = await this.request(`/v1/search?${params.toString()}`, { method: "GET", headers: { Accept: "application/json" } }, this.config.searchTimeoutMs);
    if (!isObject(body) || typeof body.query !== "string" || !Array.isArray(body.results) ||
        typeof body.total_results !== "number" || typeof body.page !== "number" || !isObject(body.ranking) ||
        typeof body.ranking.applied !== "boolean") {
      throw new BiggerfishError("invalid_response", "BiggerFish API returned a malformed search response");
    }
    for (const result of body.results) {
      if (!isObject(result) || typeof result.url !== "string" || typeof result.position !== "number") {
        throw new BiggerfishError("invalid_response", "BiggerFish API returned a malformed search result");
      }
    }
    return body;
  }

  async extract(input) {
    if (!isObject(input)) throw new BiggerfishError("invalid_input", "page_markdown requires an object");
    if (typeof input.url !== "string" && !Array.isArray(input.urls) && typeof input.html !== "string") {
      throw new BiggerfishError("invalid_input", "page_markdown requires url, urls, or html");
    }
    if (input.url !== undefined && typeof input.url !== "string") throw new BiggerfishError("invalid_input", "url must be a string");
    if (input.urls !== undefined && (!Array.isArray(input.urls) || input.urls.length < 1 || input.urls.length > 10)) {
      throw new BiggerfishError("invalid_input", "urls must be an array of 1 to 10 URLs");
    }
    if (input.html !== undefined && typeof input.html !== "string") throw new BiggerfishError("invalid_input", "html must be a string");
    const body = await this.request("/v1/extract", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(input),
    }, this.config.fetchTimeoutMs);
    if (!isObject(body) || !Array.isArray(body.pages) || !Array.isArray(body.errors)) {
      throw new BiggerfishError("invalid_response", "BiggerFish API returned a malformed extract response");
    }
    return body;
  }

  async fetchContent(input) {
    if (!isObject(input) || !Array.isArray(input.urls) || input.urls.length < 1 || input.urls.length > 10) {
      throw new BiggerfishError("invalid_input", "fetch_content requires urls with 1 to 10 entries");
    }
    const body = await this.request("/v1/fetch", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(input),
    }, this.config.fetchTimeoutMs);
    if (!isObject(body) || !Array.isArray(body.results) || !Array.isArray(body.errors)) {
      throw new BiggerfishError("invalid_response", "BiggerFish API returned a malformed fetch response");
    }
    return body;
  }

  async health() {
    const body = await this.request("/health", { method: "GET", headers: { Accept: "application/json" } }, 15_000);
    if (!isObject(body) || body.ok !== true) throw new BiggerfishError("invalid_response", "BiggerFish API returned a malformed health response");
    return body;
  }
}
