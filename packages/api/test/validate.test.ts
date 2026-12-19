import { describe, expect, test } from "bun:test";
import { fetchInputFromJson, parseSearchInput, queryParamsToObject } from "../src/validate.ts";
import { HttpError } from "../src/errors.ts";

function rejects(fn: () => unknown, field?: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(HttpError);
    const http = error as HttpError;
    expect(http.status).toBe(400);
    expect(http.code).toBe("invalid_request");
    if (field) expect(http.details?.field).toBe(field);
    return;
  }
  throw new Error("expected validation to fail");
}

describe("search input validation", () => {
  test("accepts a minimal query and defaults rerank on", () => {
    expect(parseSearchInput({ query: "  bun runtime  " })).toEqual({ query: "bun runtime", rerank: true });
  });

  test("accepts every documented filter and parses query strings", () => {
    const input = parseSearchInput({
      query: "research",
      purpose: " compare sources ",
      location: "US",
      language: "en",
      include_domains: "example.com,example.org",
      exclude_domains: "spam.test",
      domain_type: "research_paper",
      after_date: "2025-01-01",
      before_date: "2026-12-31",
      pub_year_min: 2025,
      pub_year_max: 2026,
      page: 2,
      include_thumbnail: true,
      fetch: '{"format":"markdown"}',
      rerank: false,
    });
    expect(input).toEqual({
      query: "research",
      purpose: "compare sources",
      location: "US",
      language: "en",
      include_domains: "example.com,example.org",
      exclude_domains: "spam.test",
      domain_type: "research_paper",
      after_date: "2025-01-01",
      before_date: "2026-12-31",
      pub_year_min: 2025,
      pub_year_max: 2026,
      page: 2,
      include_thumbnail: true,
      fetch: '{"format":"markdown"}',
      rerank: false,
    });
    expect(parseSearchInput(queryParamsToObject(new URLSearchParams("query=test&recency_minutes=60&include_thumbnail=false")))).toEqual({
      query: "test",
      recency_minutes: 60,
      include_thumbnail: false,
      rerank: true,
    });
  });

  test("rejects missing, empty, non-string, oversized and unknown inputs", () => {
    rejects(() => parseSearchInput({}));
    rejects(() => parseSearchInput({ query: "   " }), "query");
    rejects(() => parseSearchInput({ query: 42 }), "query");
    rejects(() => parseSearchInput({ query: "x".repeat(2001) }), "query");
    rejects(() => parseSearchInput({ query: "x", unknown: true }), "unknown");
    rejects(() => parseSearchInput(null));
    rejects(() => queryParamsToObject(new URLSearchParams("query=x&extra=1")), "extra");
  });

  test("rejects inconsistent dates, years and ranges", () => {
    rejects(() => parseSearchInput({ query: "x", after_date: "2026-02-30" }), "after_date");
    rejects(() => parseSearchInput({ query: "x", after_date: "2026-05-02", before_date: "2026-05-01" }), "after_date");
    rejects(() => parseSearchInput({ query: "x", recency_minutes: 15, after_date: "2026-05-01" }), "recency_minutes");
    rejects(() => parseSearchInput({ query: "x", domain_type: "web", pub_year_min: 2025 }), "pub_year_min");
    rejects(() => parseSearchInput({ query: "x", domain_type: "research_paper", pub_year_min: 2026, pub_year_max: 2025 }), "pub_year_min");
    rejects(() => parseSearchInput({ query: "x", domain_type: "images" }), "domain_type");
    rejects(() => parseSearchInput({ query: "x", page: 11 }), "page");
    rejects(() => parseSearchInput({ query: "x", recency_minutes: 5_256_001 }), "recency_minutes");
    rejects(() => parseSearchInput({ query: "x", fetch: "not json" }), "fetch");
    rejects(() => parseSearchInput({ query: "x", include_domains: "a".repeat(600), exclude_domains: "b".repeat(600) }), "include_domains");
  });
});

describe("fetch input validation", () => {
  test("accepts documented fetch options", () => {
    const input = fetchInputFromJson({
      urls: ["https://example.com/docs", "http://example.org"],
      purpose: "Read docs",
      format: "markdown",
      links: true,
      image_links: false,
      include_etag_and_last_modified: true,
      ttl: 0,
      per_url_timeout_ms: 10000,
      include_selectors: ["main", "article"],
      exclude_selectors: ["nav"],
      highlights: { query: "authentication", max_passages: 3, max_total_characters: 2000 },
    });
    expect(input.urls).toEqual(["https://example.com/docs", "http://example.org"]);
    expect(input.format).toBe("markdown");
    expect(input.highlights?.query).toBe("authentication");
  });

  test("rejects bad URLs, counts, formats, selectors and unknown fields", () => {
    rejects(() => fetchInputFromJson({}));
    rejects(() => fetchInputFromJson({ urls: [] }), "urls");
    rejects(() => fetchInputFromJson({ urls: Array.from({ length: 11 }, (_, i) => `https://example.com/${i}`) }), "urls");
    rejects(() => fetchInputFromJson({ urls: ["file:///etc/passwd"] }), "urls[0]");
    rejects(() => fetchInputFromJson({ urls: ["ftp://example.com"] }), "urls[0]");
    rejects(() => fetchInputFromJson({ urls: ["https://example.com"], format: "xml" }), "format");
    rejects(() => fetchInputFromJson({ urls: ["https://example.com"], extra: true }), "extra");
    rejects(() => fetchInputFromJson({ urls: ["https://a.test", "https://b.test"], if_none_match: "etag" }), "urls");
    rejects(() => fetchInputFromJson({ urls: ["https://a.test"], include_selectors: [] }), "include_selectors");
    rejects(() => fetchInputFromJson({ urls: ["https://a.test"], include_selectors: ["x".repeat(1001)] }), "include_selectors[0]");
    rejects(() => fetchInputFromJson({ urls: ["https://a.test"], per_url_timeout_ms: 110001 }), "per_url_timeout_ms");
    rejects(() => fetchInputFromJson({ urls: ["https://a.test"], highlights: {} }), "highlights.query");
  });
});
