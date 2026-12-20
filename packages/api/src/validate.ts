import { HttpError } from "./errors.ts";
import { isSearchProfile, MAX_CONTEXT_CHARS, MIN_CONTEXT_CHARS, MUSE_REASONING, type MuseReasoning, type SearchProfile } from "./presets.ts";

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
  rerank: boolean;
  profile?: SearchProfile;
  reasoning?: MuseReasoning;
  context_chars?: number;
  followup?: boolean;
  evidence?: boolean;
  answer?: boolean;
  verify_answer?: boolean;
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

const SEARCH_KEYS = new Set([
  "query", "purpose", "location", "language", "include_domains", "exclude_domains", "domain_type",
  "after_date", "before_date", "recency_minutes", "pub_year_min", "pub_year_max", "page",
  "include_thumbnail", "fetch", "rerank", "profile", "reasoning", "context_chars", "followup", "evidence", "answer", "verify_answer",
]);

const FETCH_KEYS = new Set([
  "urls", "purpose", "format", "links", "image_links", "iframe_links", "page_metadata", "ttl",
  "per_url_timeout_ms", "if_none_match", "if_modified_since", "include_etag_and_last_modified",
  "include_selectors", "exclude_selectors", "highlights",
]);

function invalid(message: string, field?: string): never {
  throw new HttpError(400, "invalid_request", message, { details: field ? { field } : undefined });
}

function rejectUnknown(input: Record<string, unknown>, allowed: Set<string>, kind: string): void {
  const unknown = Object.keys(input).filter(key => !allowed.has(key));
  if (unknown.length) invalid(`Unknown ${kind} field: ${unknown[0]}`, unknown[0]);
}

function stringField(value: unknown, field: string, max: number, options: { required?: boolean; allowEmpty?: boolean } = {}): string | undefined {
  if (value === undefined || value === null) {
    if (options.required) invalid(`${field} is required`, field);
    return undefined;
  }
  if (typeof value !== "string") invalid(`${field} must be a string`, field);
  const trimmed = value.trim();
  if (!trimmed && !options.allowEmpty) {
    if (options.required) invalid(`${field} must not be empty`, field);
    return undefined;
  }
  if (trimmed.length > max) invalid(`${field} must be at most ${max} characters`, field);
  return trimmed;
}

function booleanField(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value === "true") return true;
    if (value === "false") return false;
  }
  invalid(`${field} must be true or false`, field);
}

function integerField(value: unknown, field: string, min: number, max: number): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  let parsed: number;
  if (typeof value === "number") parsed = value;
  else if (typeof value === "string" && /^-?\d+$/.test(value.trim())) parsed = Number(value.trim());
  else invalid(`${field} must be an integer`, field);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) invalid(`${field} must be an integer from ${min} to ${max}`, field);
  return parsed;
}

function dateField(value: unknown, field: string): string | undefined {
  const date = stringField(value, field, 10);
  if (date === undefined) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) invalid(`${field} must be YYYY-MM-DD`, field);
  const [year, month, day] = date.split("-").map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    invalid(`${field} must be a real calendar date`, field);
  }
  return date;
}

function urlListField(value: unknown): string[] {
  if (!Array.isArray(value)) invalid("urls must be an array of 1-10 http(s) URLs", "urls");
  if (value.length < 1 || value.length > 10) invalid("urls must contain 1 to 10 URLs", "urls");
  return value.map((item, index) => {
    if (typeof item !== "string") invalid(`urls[${index}] must be a string`, `urls[${index}]`);
    const raw = item.trim();
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      invalid(`urls[${index}] must be a valid URL`, `urls[${index}]`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") invalid(`urls[${index}] must use http or https`, `urls[${index}]`);
    return raw;
  });
}

function selectorListField(value: unknown, field: string): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) invalid(`${field} must be an array of 1-20 CSS selectors`, field);
  if (value.length < 1 || value.length > 20) invalid(`${field} must contain 1 to 20 selectors`, field);
  return value.map((item, index) => {
    if (typeof item !== "string" || !item.trim() || item.length > 1000) {
      invalid(`${field}[${index}] must be a selector string of at most 1000 characters`, `${field}[${index}]`);
    }
    return item;
  });
}

export function parseSearchInput(raw: unknown): SearchInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid("Request body must be a JSON object");
  const input = raw as Record<string, unknown>;
  rejectUnknown(input, SEARCH_KEYS, "search");
  const query = stringField(input.query, "query", 2000, { required: true });
  const domainType = stringField(input.domain_type, "domain_type", 20);
  if (domainType !== undefined && domainType !== "web" && domainType !== "news" && domainType !== "research_paper") {
    invalid("domain_type must be web, news, or research_paper", "domain_type");
  }
  const includeDomains = stringField(input.include_domains, "include_domains", 1000);
  const excludeDomains = stringField(input.exclude_domains, "exclude_domains", 1000);
  if ((includeDomains?.length ?? 0) + (excludeDomains?.length ?? 0) > 1000) {
    invalid("include_domains and exclude_domains together must be at most 1000 characters", "include_domains");
  }
  const afterDate = dateField(input.after_date, "after_date");
  const beforeDate = dateField(input.before_date, "before_date");
  if (afterDate && beforeDate && afterDate > beforeDate) invalid("after_date must be on or before before_date", "after_date");
  const recency = integerField(input.recency_minutes, "recency_minutes", 1, 5_256_000);
  if (recency !== undefined && (afterDate || beforeDate)) invalid("recency_minutes cannot be combined with after_date or before_date", "recency_minutes");
  const pubYearMin = integerField(input.pub_year_min, "pub_year_min", 0, 9999);
  const pubYearMax = integerField(input.pub_year_max, "pub_year_max", 0, 9999);
  if (pubYearMin !== undefined && pubYearMax !== undefined && pubYearMin > pubYearMax) invalid("pub_year_min must be at most pub_year_max", "pub_year_min");
  if ((pubYearMin !== undefined || pubYearMax !== undefined) && domainType !== "research_paper") {
    invalid("pub_year_min and pub_year_max are only supported when domain_type is research_paper", "pub_year_min");
  }
  const fetchConfig = stringField(input.fetch, "fetch", 256);
  if (fetchConfig !== undefined) {
    try {
      const parsed = JSON.parse(fetchConfig);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) invalid("fetch must be a JSON-encoded object", "fetch");
    } catch (error) {
      if (error instanceof HttpError) throw error;
      invalid("fetch must be valid JSON", "fetch");
    }
  }
  const profile = stringField(input.profile, "profile", 20);
  if (profile !== undefined && !isSearchProfile(profile)) invalid("profile must be fast, balanced, thorough, or deep", "profile");
  const rawReasoning = stringField(input.reasoning, "reasoning", 20);
  const reasoning = MUSE_REASONING.find(value => value === rawReasoning);
  if (rawReasoning !== undefined && reasoning === undefined) invalid("reasoning must be minimal, low, or medium", "reasoning");
  return {
    query: query!,
    ...(stringField(input.purpose, "purpose", 2000) !== undefined ? { purpose: stringField(input.purpose, "purpose", 2000)! } : {}),
    ...(stringField(input.location, "location", 64) !== undefined ? { location: stringField(input.location, "location", 64)! } : {}),
    ...(stringField(input.language, "language", 32) !== undefined ? { language: stringField(input.language, "language", 32)! } : {}),
    ...(includeDomains !== undefined ? { include_domains: includeDomains } : {}),
    ...(excludeDomains !== undefined ? { exclude_domains: excludeDomains } : {}),
    ...(domainType !== undefined ? { domain_type: domainType as DomainType } : {}),
    ...(afterDate !== undefined ? { after_date: afterDate } : {}),
    ...(beforeDate !== undefined ? { before_date: beforeDate } : {}),
    ...(recency !== undefined ? { recency_minutes: recency } : {}),
    ...(pubYearMin !== undefined ? { pub_year_min: pubYearMin } : {}),
    ...(pubYearMax !== undefined ? { pub_year_max: pubYearMax } : {}),
    ...(integerField(input.page, "page", 0, 10) !== undefined ? { page: integerField(input.page, "page", 0, 10)! } : {}),
    ...(booleanField(input.include_thumbnail, "include_thumbnail") !== undefined ? { include_thumbnail: booleanField(input.include_thumbnail, "include_thumbnail")! } : {}),
    ...(fetchConfig !== undefined ? { fetch: fetchConfig } : {}),
    rerank: booleanField(input.rerank, "rerank") ?? true,
    profile,
    reasoning,
    context_chars: integerField(input.context_chars, "context_chars", MIN_CONTEXT_CHARS, MAX_CONTEXT_CHARS),
    followup: booleanField(input.followup, "followup"),
    evidence: booleanField(input.evidence, "evidence"),
    answer: booleanField(input.answer, "answer"),
    verify_answer: booleanField(input.verify_answer, "verify_answer"),
  };
}

export function fetchInputFromJson(raw: unknown): FetchInput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) invalid("Request body must be a JSON object");
  const input = raw as Record<string, unknown>;
  rejectUnknown(input, FETCH_KEYS, "fetch");
  const urls = urlListField(input.urls);
  const format = stringField(input.format, "format", 20);
  if (format !== undefined && format !== "markdown" && format !== "html" && format !== "json") {
    invalid("format must be markdown, html, or json", "format");
  }
  const ifNoneMatch = stringField(input.if_none_match, "if_none_match", 1024);
  const ifModifiedSince = stringField(input.if_modified_since, "if_modified_since", 1024);
  if ((ifNoneMatch !== undefined || ifModifiedSince !== undefined) && urls.length !== 1) {
    invalid("if_none_match and if_modified_since are only valid with a single URL", "urls");
  }
  let highlights: FetchInput["highlights"];
  if (input.highlights !== undefined && input.highlights !== null) {
    if (typeof input.highlights !== "object" || Array.isArray(input.highlights)) invalid("highlights must be an object", "highlights");
    const h = input.highlights as Record<string, unknown>;
    const unknown = Object.keys(h).filter(key => !["query", "max_passages", "max_total_characters"].includes(key));
    if (unknown.length) invalid(`Unknown highlights field: ${unknown[0]}`, "highlights");
    const query = stringField(h.query, "highlights.query", 2000, { required: true });
    highlights = {
      query: query!,
      ...(integerField(h.max_passages, "highlights.max_passages", 1, 20) !== undefined ? { max_passages: integerField(h.max_passages, "highlights.max_passages", 1, 20)! } : {}),
      ...(integerField(h.max_total_characters, "highlights.max_total_characters", 1, 100_000) !== undefined ? { max_total_characters: integerField(h.max_total_characters, "highlights.max_total_characters", 1, 100_000)! } : {}),
    };
  }
  const purpose = stringField(input.purpose, "purpose", 2000);
  return {
    urls,
    ...(purpose !== undefined ? { purpose } : {}),
    ...(format !== undefined ? { format: format as FetchInput["format"] } : {}),
    ...(booleanField(input.links, "links") !== undefined ? { links: booleanField(input.links, "links")! } : {}),
    ...(booleanField(input.image_links, "image_links") !== undefined ? { image_links: booleanField(input.image_links, "image_links")! } : {}),
    ...(booleanField(input.iframe_links, "iframe_links") !== undefined ? { iframe_links: booleanField(input.iframe_links, "iframe_links")! } : {}),
    ...(booleanField(input.page_metadata, "page_metadata") !== undefined ? { page_metadata: booleanField(input.page_metadata, "page_metadata")! } : {}),
    ...(integerField(input.ttl, "ttl", 0, Number.MAX_SAFE_INTEGER) !== undefined ? { ttl: integerField(input.ttl, "ttl", 0, Number.MAX_SAFE_INTEGER)! } : {}),
    ...(integerField(input.per_url_timeout_ms, "per_url_timeout_ms", 1, 110_000) !== undefined ? { per_url_timeout_ms: integerField(input.per_url_timeout_ms, "per_url_timeout_ms", 1, 110_000)! } : {}),
    ...(ifNoneMatch !== undefined ? { if_none_match: ifNoneMatch } : {}),
    ...(ifModifiedSince !== undefined ? { if_modified_since: ifModifiedSince } : {}),
    ...(booleanField(input.include_etag_and_last_modified, "include_etag_and_last_modified") !== undefined ? { include_etag_and_last_modified: booleanField(input.include_etag_and_last_modified, "include_etag_and_last_modified")! } : {}),
    ...(selectorListField(input.include_selectors, "include_selectors") !== undefined ? { include_selectors: selectorListField(input.include_selectors, "include_selectors")! } : {}),
    ...(selectorListField(input.exclude_selectors, "exclude_selectors") !== undefined ? { exclude_selectors: selectorListField(input.exclude_selectors, "exclude_selectors")! } : {}),
    ...(highlights !== undefined ? { highlights } : {}),
  };
}

export function queryParamsToObject(params: URLSearchParams): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of SEARCH_KEYS) {
    if (params.has(key)) result[key] = params.get(key);
  }
  const unknown = [...params.keys()].filter(key => !SEARCH_KEYS.has(key));
  if (unknown.length) invalid(`Unknown query parameter: ${unknown[0]}`, unknown[0]);
  return result;
}
