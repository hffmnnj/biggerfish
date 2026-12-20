import { describe, expect, test } from "bun:test";
import { DEFAULT_API_URL, DEFAULT_FETCH_TIMEOUT_MS, DEFAULT_SEARCH_TIMEOUT_MS, parseConfig } from "../src/config.ts";

describe("plugin config", () => {
  test("defaults to the local BiggerFish service", () => {
    expect(parseConfig(undefined)).toEqual({
      apiUrl: DEFAULT_API_URL,
      searchTimeoutMs: DEFAULT_SEARCH_TIMEOUT_MS,
      fetchTimeoutMs: DEFAULT_FETCH_TIMEOUT_MS,
    });
    expect(parseConfig({})).toEqual(parseConfig(undefined));
  });

  test("accepts a custom http(s) URL and timeouts", () => {
    expect(parseConfig({
      apiUrl: "https://biggerfish.example:8443/base/",
      searchTimeoutMs: 30_000,
      fetchTimeoutMs: 200_000,
    })).toEqual({
      apiUrl: "https://biggerfish.example:8443/base",
      searchTimeoutMs: 30_000,
      fetchTimeoutMs: 200_000,
    });
  });

  test("rejects malformed options before setup registers tools", () => {
    const cases: unknown[] = [
      "not-an-object",
      [],
      { apiUrl: "" },
      { apiUrl: "not a url" },
      { apiUrl: "ftp://example.com" },
      { apiUrl: "http://user:pass@example.com" },
      { apiUrl: "http://example.com?x=1" },
      { apiUrl: "http://example.com#frag" },
      { searchTimeoutMs: 999 },
      { fetchTimeoutMs: 300_001 },
      { searchTimeoutMs: 1500.5 },
      { searchTimeoutMs: "1000" },
    ];
    for (const value of cases) expect(() => parseConfig(value)).toThrow();
  });
});
