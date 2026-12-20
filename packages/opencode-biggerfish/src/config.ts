export const DEFAULT_API_URL = "http://127.0.0.1:4137";
export const DEFAULT_SEARCH_TIMEOUT_MS = 45_000;
export const DEFAULT_FETCH_TIMEOUT_MS = 125_000;

export interface PluginConfig {
  apiUrl: string;
  searchTimeoutMs: number;
  fetchTimeoutMs: number;
}

function timeoutOption(value: unknown, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1000 || value > 300_000) {
    throw new Error(`biggerfish: ${name} must be an integer from 1000 to 300000`);
  }
  return value;
}

export function parseConfig(raw: unknown): PluginConfig {
  if (raw !== undefined && raw !== null && (typeof raw !== "object" || Array.isArray(raw))) {
    throw new Error("biggerfish: plugin options must be an object");
  }
  const options = (raw ?? {}) as Record<string, unknown>;
  const apiUrlValue = options.apiUrl ?? DEFAULT_API_URL;
  if (typeof apiUrlValue !== "string" || !apiUrlValue.trim()) {
    throw new Error("biggerfish: apiUrl must be a non-empty http(s) URL");
  }
  let parsed: URL;
  try {
    parsed = new URL(apiUrlValue.trim());
  } catch {
    throw new Error("biggerfish: apiUrl must be a valid http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("biggerfish: apiUrl must use http or https");
  }
  if (parsed.username || parsed.password) throw new Error("biggerfish: apiUrl must not contain credentials");
  if (parsed.search || parsed.hash) throw new Error("biggerfish: apiUrl must not contain a query string or fragment");
  return {
    apiUrl: apiUrlValue.trim().replace(/\/+$/, ""),
    searchTimeoutMs: timeoutOption(options.searchTimeoutMs, "searchTimeoutMs", DEFAULT_SEARCH_TIMEOUT_MS),
    fetchTimeoutMs: timeoutOption(options.fetchTimeoutMs, "fetchTimeoutMs", DEFAULT_FETCH_TIMEOUT_MS),
  };
}
