use std::collections::HashMap;
use serde_json::{Map, Value};
use crate::error::ApiError;
use crate::presets::{AiReasoning, SearchProfile, MAX_CONTEXT_CHARS, MIN_CONTEXT_CHARS};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DomainType { Web, News, ResearchPaper }
impl DomainType {
    pub fn as_str(&self) -> &'static str { match self { Self::Web => "web", Self::News => "news", Self::ResearchPaper => "research_paper" } }
}

#[derive(Debug, Clone)]
pub struct SearchInput {
    pub query: String,
    pub purpose: Option<String>,
    pub location: Option<String>,
    pub language: Option<String>,
    pub include_domains: Option<String>,
    pub exclude_domains: Option<String>,
    pub domain_type: Option<DomainType>,
    pub after_date: Option<String>,
    pub before_date: Option<String>,
    pub recency_minutes: Option<u64>,
    pub pub_year_min: Option<u32>,
    pub pub_year_max: Option<u32>,
    pub page: u32,
    pub page_set: bool,
    pub include_thumbnail: Option<bool>,
    pub fetch: Option<String>,
    pub rerank: bool,
    pub profile: Option<SearchProfile>,
    pub reasoning: Option<AiReasoning>,
    pub context_chars: Option<usize>,
    pub followup: Option<bool>,
    pub evidence: Option<bool>,
    pub answer: Option<bool>,
    pub verify_answer: Option<bool>,
    pub enrich: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct HighlightsInput {
    pub query: String,
    pub max_passages: Option<u32>,
    pub max_total_characters: Option<u32>,
}

#[derive(Debug, Clone)]
pub struct FetchInput {
    pub urls: Vec<String>,
    pub purpose: Option<String>,
    pub format: Option<String>,
    pub links: Option<bool>,
    pub image_links: Option<bool>,
    pub iframe_links: Option<bool>,
    pub page_metadata: Option<bool>,
    pub ttl: Option<u64>,
    pub per_url_timeout_ms: Option<u64>,
    pub if_none_match: Option<String>,
    pub if_modified_since: Option<String>,
    pub include_etag_and_last_modified: Option<bool>,
    pub include_selectors: Option<Vec<String>>,
    pub exclude_selectors: Option<Vec<String>>,
    pub highlights: Option<HighlightsInput>,
}

#[derive(Debug, Clone)]
pub struct ExtractInput {
    pub url: Option<String>,
    pub urls: Option<Vec<String>>,
    pub html: Option<String>,
    pub query: Option<String>,
    pub purpose: Option<String>,
    pub include_llms_txt: bool,
    pub rate: bool,
    pub max_chars: usize,
}

const SEARCH_KEYS: &[&str] = &[
    "query", "purpose", "location", "language", "include_domains", "exclude_domains", "domain_type",
    "after_date", "before_date", "recency_minutes", "pub_year_min", "pub_year_max", "page",
    "include_thumbnail", "fetch", "rerank", "profile", "reasoning", "context_chars", "followup",
    "evidence", "answer", "verify_answer", "enrich",
];
const FETCH_KEYS: &[&str] = &[
    "urls", "purpose", "format", "links", "image_links", "iframe_links", "page_metadata", "ttl",
    "per_url_timeout_ms", "if_none_match", "if_modified_since", "include_etag_and_last_modified",
    "include_selectors", "exclude_selectors", "highlights",
];
const EXTRACT_KEYS: &[&str] = &["url", "urls", "html", "query", "purpose", "include_llms_txt", "rate", "max_chars"];

fn invalid(message: impl Into<String>, field: Option<&str>) -> ApiError {
    let error = ApiError::invalid("invalid_request", message);
    match field { Some(field) => error.with_details(serde_json::json!({ "field": field })), None => error }
}

fn reject_unknown(map: &Map<String, Value>, allowed: &[&str], kind: &str) -> Result<(), ApiError> {
    if let Some(key) = map.keys().find(|key| !allowed.contains(&key.as_str())) {
        return Err(invalid(format!("Unknown {kind} field: {key}"), Some(key)));
    }
    Ok(())
}

fn string_field(value: Option<&Value>, field: &str, max: usize, required: bool, allow_empty: bool) -> Result<Option<String>, ApiError> {
    let Some(value) = value else {
        if required { return Err(invalid(format!("{field} is required"), Some(field))); }
        return Ok(None);
    };
    if value.is_null() {
        if required { return Err(invalid(format!("{field} is required"), Some(field))); }
        return Ok(None);
    }
    let Some(raw) = value.as_str() else { return Err(invalid(format!("{field} must be a string"), Some(field))); };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        if required { return Err(invalid(format!("{field} must not be empty"), Some(field))); }
        if allow_empty { return Ok(Some(String::new())); }
        return Ok(None);
    }
    if trimmed.chars().count() > max { return Err(invalid(format!("{field} must be at most {max} characters"), Some(field))); }
    Ok(Some(trimmed.to_string()))
}

fn bool_field(value: Option<&Value>, field: &str) -> Result<Option<bool>, ApiError> {
    let Some(value) = value else { return Ok(None); };
    if value.is_null() { return Ok(None); }
    if let Some(v) = value.as_bool() { return Ok(Some(v)); }
    if let Some(v) = value.as_str() {
        if v == "true" { return Ok(Some(true)); }
        if v == "false" { return Ok(Some(false)); }
    }
    Err(invalid(format!("{field} must be true or false"), Some(field)))
}

fn integer_field(value: Option<&Value>, field: &str, min: i64, max: i64) -> Result<Option<i64>, ApiError> {
    let Some(value) = value else { return Ok(None); };
    if value.is_null() { return Ok(None); }
    if let Some(s) = value.as_str() {
        if s.is_empty() { return Ok(None); }
        let trimmed = s.trim();
        if !trimmed.strip_prefix('-').unwrap_or(trimmed).chars().all(|c| c.is_ascii_digit()) || trimmed == "-" {
            return Err(invalid(format!("{field} must be an integer"), Some(field)));
        }
        let parsed: i64 = trimmed.parse().map_err(|_| invalid(format!("{field} must be an integer"), Some(field)))?;
        if parsed < min || parsed > max { return Err(invalid(format!("{field} must be an integer from {min} to {max}"), Some(field))); }
        return Ok(Some(parsed));
    }
    if let Some(n) = value.as_i64() {
        if n < min || n > max { return Err(invalid(format!("{field} must be an integer from {min} to {max}"), Some(field))); }
        return Ok(Some(n));
    }
    Err(invalid(format!("{field} must be an integer"), Some(field)))
}

fn date_field(value: Option<&Value>, field: &str) -> Result<Option<String>, ApiError> {
    let Some(date) = string_field(value, field, 10, false, false)? else { return Ok(None); };
    let bytes = date.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' ||
        !bytes[..4].iter().all(u8::is_ascii_digit) ||
        !bytes[5..7].iter().all(u8::is_ascii_digit) ||
        !bytes[8..].iter().all(u8::is_ascii_digit) {
        return Err(invalid(format!("{field} must be YYYY-MM-DD"), Some(field)));
    }
    let year: i32 = date[..4].parse().unwrap_or(0);
    let month: u32 = date[5..7].parse().unwrap_or(0);
    let day: u32 = date[8..].parse().unwrap_or(0);
    if !(1..=12).contains(&month) || day == 0 || day > days_in_month(year, month) {
        return Err(invalid(format!("{field} must be a real calendar date"), Some(field)));
    }
    Ok(Some(date))
}

fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 { 29 } else { 28 },
        _ => 0,
    }
}

fn url_list_field(value: Option<&Value>) -> Result<Vec<String>, ApiError> {
    let Some(value) = value else { return Err(invalid("urls must be an array of 1-10 http(s) URLs", Some("urls"))); };
    let Some(array) = value.as_array() else { return Err(invalid("urls must be an array of 1-10 http(s) URLs", Some("urls"))); };
    if array.is_empty() || array.len() > 10 { return Err(invalid("urls must contain 1 to 10 URLs", Some("urls"))); }
    let mut urls = Vec::with_capacity(array.len());
    for (index, item) in array.iter().enumerate() {
        let Some(raw) = item.as_str() else { return Err(invalid(format!("urls[{index}] must be a string"), Some(&format!("urls[{index}]")))); };
        let raw = raw.trim();
        let parsed = url::Url::parse(raw).map_err(|_| invalid(format!("urls[{index}] must be a valid URL"), Some(&format!("urls[{index}]"))))?;
        if parsed.scheme() != "http" && parsed.scheme() != "https" {
            return Err(invalid(format!("urls[{index}] must use http or https"), Some(&format!("urls[{index}]"))));
        }
        urls.push(raw.to_string());
    }
    Ok(urls)
}

fn selector_list_field(value: Option<&Value>, field: &str) -> Result<Option<Vec<String>>, ApiError> {
    let Some(value) = value else { return Ok(None); };
    if value.is_null() { return Ok(None); }
    let Some(array) = value.as_array() else { return Err(invalid(format!("{field} must be an array of 1-20 CSS selectors"), Some(field))); };
    if array.is_empty() || array.len() > 20 { return Err(invalid(format!("{field} must contain 1 to 20 selectors"), Some(field))); }
    let mut selectors = Vec::with_capacity(array.len());
    for (index, item) in array.iter().enumerate() {
        let Some(text) = item.as_str() else { return Err(invalid(format!("{field}[{index}] must be a selector string of at most 1000 characters"), Some(&format!("{field}[{index}]")))); };
        let text = text.trim();
        if text.is_empty() || text.chars().count() > 1000 {
            return Err(invalid(format!("{field}[{index}] must be a selector string of at most 1000 characters"), Some(&format!("{field}[{index}]"))));
        }
        selectors.push(text.to_string());
    }
    Ok(Some(selectors))
}

pub fn parse_search_input(raw: &Value) -> Result<SearchInput, ApiError> {
    let Some(map) = raw.as_object() else { return Err(invalid("Request body must be a JSON object", None)); };
    reject_unknown(map, SEARCH_KEYS, "search")?;
    let query = string_field(map.get("query"), "query", 2000, true, false)?.unwrap_or_default();
    let domain_type_raw = string_field(map.get("domain_type"), "domain_type", 20, false, false)?;
    let domain_type = match domain_type_raw.as_deref() {
        None => None,
        Some("web") => Some(DomainType::Web),
        Some("news") => Some(DomainType::News),
        Some("research_paper") => Some(DomainType::ResearchPaper),
        Some(_) => return Err(invalid("domain_type must be web, news, or research_paper", Some("domain_type"))),
    };
    let include_domains = string_field(map.get("include_domains"), "include_domains", 1000, false, false)?;
    let exclude_domains = string_field(map.get("exclude_domains"), "exclude_domains", 1000, false, false)?;
    if include_domains.as_ref().map(|s| s.chars().count()).unwrap_or(0) + exclude_domains.as_ref().map(|s| s.chars().count()).unwrap_or(0) > 1000 {
        return Err(invalid("include_domains and exclude_domains together must be at most 1000 characters", Some("include_domains")));
    }
    let after_date = date_field(map.get("after_date"), "after_date")?;
    let before_date = date_field(map.get("before_date"), "before_date")?;
    if let (Some(a), Some(b)) = (&after_date, &before_date) {
        if a > b { return Err(invalid("after_date must be on or before before_date", Some("after_date"))); }
    }
    let recency_minutes = integer_field(map.get("recency_minutes"), "recency_minutes", 1, 5_256_000)?.map(|v| v as u64);
    if recency_minutes.is_some() && (after_date.is_some() || before_date.is_some()) {
        return Err(invalid("recency_minutes cannot be combined with after_date or before_date", Some("recency_minutes")));
    }
    let pub_year_min = integer_field(map.get("pub_year_min"), "pub_year_min", 0, 9999)?.map(|v| v as u32);
    let pub_year_max = integer_field(map.get("pub_year_max"), "pub_year_max", 0, 9999)?.map(|v| v as u32);
    if let (Some(a), Some(b)) = (pub_year_min, pub_year_max) {
        if a > b { return Err(invalid("pub_year_min must be at most pub_year_max", Some("pub_year_min"))); }
    }
    if (pub_year_min.is_some() || pub_year_max.is_some()) && domain_type != Some(DomainType::ResearchPaper) {
        return Err(invalid("pub_year_min and pub_year_max are only supported when domain_type is research_paper", Some("pub_year_min")));
    }
    let fetch_config = string_field(map.get("fetch"), "fetch", 256, false, false)?;
    if let Some(text) = &fetch_config {
        match serde_json::from_str::<Value>(text) {
            Ok(Value::Object(_)) => {}
            Ok(_) => return Err(invalid("fetch must be a JSON-encoded object", Some("fetch"))),
            Err(_) => return Err(invalid("fetch must be valid JSON", Some("fetch"))),
        }
    }
    let profile_raw = string_field(map.get("profile"), "profile", 20, false, false)?;
    let profile = match profile_raw.as_deref() {
        None => None,
        Some(v) => Some(SearchProfile::parse(v).ok_or_else(|| invalid("profile must be fast, balanced, thorough, or deep", Some("profile")))?),
    };
    let reasoning_raw = string_field(map.get("reasoning"), "reasoning", 20, false, false)?;
    let reasoning = match reasoning_raw.as_deref() {
        None => None,
        Some(v) => Some(AiReasoning::parse(v).ok_or_else(|| invalid("reasoning must be minimal, low, or medium", Some("reasoning")))?),
    };
    let context_chars = integer_field(map.get("context_chars"), "context_chars", MIN_CONTEXT_CHARS as i64, MAX_CONTEXT_CHARS as i64)?.map(|v| v as usize);
    let page_raw = integer_field(map.get("page"), "page", 0, 10)?;
    Ok(SearchInput {
        query,
        purpose: string_field(map.get("purpose"), "purpose", 2000, false, false)?,
        location: string_field(map.get("location"), "location", 64, false, false)?,
        language: string_field(map.get("language"), "language", 32, false, false)?,
        include_domains,
        exclude_domains,
        domain_type,
        after_date,
        before_date,
        recency_minutes,
        pub_year_min,
        pub_year_max,
        page: page_raw.unwrap_or(0) as u32,
        page_set: page_raw.is_some(),
        include_thumbnail: bool_field(map.get("include_thumbnail"), "include_thumbnail")?,
        fetch: fetch_config,
        rerank: bool_field(map.get("rerank"), "rerank")?.unwrap_or(true),
        profile,
        reasoning,
        context_chars,
        followup: bool_field(map.get("followup"), "followup")?,
        evidence: bool_field(map.get("evidence"), "evidence")?,
        answer: bool_field(map.get("answer"), "answer")?,
        verify_answer: bool_field(map.get("verify_answer"), "verify_answer")?,
        enrich: bool_field(map.get("enrich"), "enrich")?,
    })
}

pub fn query_params_to_map(params: &HashMap<String, String>) -> Result<Map<String, Value>, ApiError> {
    let mut map = Map::new();
    for (key, value) in params {
        if !SEARCH_KEYS.contains(&key.as_str()) {
            return Err(invalid(format!("Unknown query parameter: {key}"), Some(key)));
        }
        map.insert(key.clone(), Value::String(value.clone()));
    }
    Ok(map)
}

pub fn parse_fetch_input(raw: &Value) -> Result<FetchInput, ApiError> {
    let Some(map) = raw.as_object() else { return Err(invalid("Request body must be a JSON object", None)); };
    reject_unknown(map, FETCH_KEYS, "fetch")?;
    let urls = url_list_field(map.get("urls"))?;
    let format = string_field(map.get("format"), "format", 20, false, false)?;
    if let Some(f) = &format {
        if f != "markdown" && f != "html" && f != "json" { return Err(invalid("format must be markdown, html, or json", Some("format"))); }
    }
    let if_none_match = string_field(map.get("if_none_match"), "if_none_match", 1024, false, false)?;
    let if_modified_since = string_field(map.get("if_modified_since"), "if_modified_since", 1024, false, false)?;
    if (if_none_match.is_some() || if_modified_since.is_some()) && urls.len() != 1 {
        return Err(invalid("if_none_match and if_modified_since are only valid with a single URL", Some("urls")));
    }
    let highlights = match map.get("highlights") {
        None | Some(Value::Null) => None,
        Some(Value::Object(h)) => {
            for key in h.keys() {
                if !["query", "max_passages", "max_total_characters"].contains(&key.as_str()) {
                    return Err(invalid(format!("Unknown highlights field: {key}"), Some(&format!("highlights.{key}"))));
                }
            }
            let query = string_field(h.get("query"), "highlights.query", 2000, true, false)?.unwrap_or_default();
            let max_passages = integer_field(h.get("max_passages"), "highlights.max_passages", 1, 20)?.map(|v| v as u32);
            let max_total_characters = integer_field(h.get("max_total_characters"), "highlights.max_total_characters", 1, 100000)?.map(|v| v as u32);
            Some(HighlightsInput { query, max_passages, max_total_characters })
        }
        Some(_) => return Err(invalid("highlights must be an object", Some("highlights"))),
    };
    Ok(FetchInput {
        urls,
        purpose: string_field(map.get("purpose"), "purpose", 2000, false, false)?,
        format,
        links: bool_field(map.get("links"), "links")?,
        image_links: bool_field(map.get("image_links"), "image_links")?,
        iframe_links: bool_field(map.get("iframe_links"), "iframe_links")?,
        page_metadata: bool_field(map.get("page_metadata"), "page_metadata")?,
        ttl: integer_field(map.get("ttl"), "ttl", 0, i64::MAX)?.map(|v| v as u64),
        per_url_timeout_ms: integer_field(map.get("per_url_timeout_ms"), "per_url_timeout_ms", 1, 110000)?.map(|v| v as u64),
        if_none_match,
        if_modified_since,
        include_etag_and_last_modified: bool_field(map.get("include_etag_and_last_modified"), "include_etag_and_last_modified")?,
        include_selectors: selector_list_field(map.get("include_selectors"), "include_selectors")?,
        exclude_selectors: selector_list_field(map.get("exclude_selectors"), "exclude_selectors")?,
        highlights,
    })
}

pub fn parse_extract_input(raw: &Value) -> Result<ExtractInput, ApiError> {
    let Some(map) = raw.as_object() else { return Err(invalid("Request body must be a JSON object", None)); };
    reject_unknown(map, EXTRACT_KEYS, "extract")?;
    let url = string_field(map.get("url"), "url", 4096, false, false)?;
    let html = string_field(map.get("html"), "html", 2_000_000, false, false)?;
    let urls = match map.get("urls") {
        None | Some(Value::Null) => None,
        Some(_) => Some(url_list_field(map.get("urls"))?),
    };
    let present = url.is_some() as u8 + html.is_some() as u8 + urls.is_some() as u8;
    if present != 1 { return Err(invalid("Provide exactly one of url, urls or html", Some("url"))); }
    if let Some(u) = &url {
        let parsed = url::Url::parse(u).map_err(|_| invalid("url must be a valid http(s) URL", Some("url")))?;
        if parsed.scheme() != "http" && parsed.scheme() != "https" { return Err(invalid("url must use http or https", Some("url"))); }
    }
    let query = string_field(map.get("query"), "query", 2000, false, false)?;
    let purpose = string_field(map.get("purpose"), "purpose", 2000, false, false)?;
    let include_llms_txt = bool_field(map.get("include_llms_txt"), "include_llms_txt")?.unwrap_or(true);
    let rate = bool_field(map.get("rate"), "rate")?.unwrap_or(false);
    let max_chars = integer_field(map.get("max_chars"), "max_chars", 500, 50000)?.unwrap_or(12000) as usize;
    Ok(ExtractInput { url, urls, html, query, purpose, include_llms_txt, rate, max_chars })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn accepts_minimal_query_and_defaults_rerank_on() {
        let input = parse_search_input(&json!({"query": "best search api"})).unwrap();
        assert_eq!(input.query, "best search api");
        assert!(input.rerank);
        assert_eq!(input.page, 0);
        assert!(!input.page_set);
        assert!(input.enrich.is_none());
    }

    #[test]
    fn parses_all_documented_filters_from_query_strings() {
        let mut params = HashMap::new();
        params.insert("query".into(), "papers".into());
        params.insert("domain_type".into(), "research_paper".into());
        params.insert("pub_year_min".into(), "2026".into());
        params.insert("pub_year_max".into(), "2026".into());
        params.insert("rerank".into(), "false".into());
        params.insert("enrich".into(), "true".into());
        params.insert("profile".into(), "thorough".into());
        let input = parse_search_input(&Value::Object(query_params_to_map(&params).unwrap())).unwrap();
        assert_eq!(input.domain_type, Some(DomainType::ResearchPaper));
        assert_eq!(input.pub_year_min, Some(2026));
        assert!(!input.rerank);
        assert_eq!(input.enrich, Some(true));
        assert_eq!(input.profile, Some(SearchProfile::Thorough));
    }

    #[test]
    fn rejects_bad_inputs_and_inconsistent_filters() {
        assert!(parse_search_input(&json!({"query": ""})).is_err());
        assert!(parse_search_input(&json!({"query": "x", "extra": 1})).is_err());
        assert!(parse_search_input(&json!({"query": "x", "after_date": "2026-02-30"})).is_err());
        assert!(parse_search_input(&json!({"query": "x", "after_date": "2026-05-01", "before_date": "2026-01-01"})).is_err());
        assert!(parse_search_input(&json!({"query": "x", "recency_minutes": 60, "after_date": "2026-01-01"})).is_err());
        assert!(parse_search_input(&json!({"query": "x", "pub_year_min": 2026})).is_err());
        assert!(parse_search_input(&json!({"query": "x", "domain_type": "research_paper", "pub_year_min": 2027, "pub_year_max": 2026})).is_err());
        assert!(parse_search_input(&json!({"query": "x", "context_chars": 100})).is_err());
        assert!(parse_search_input(&json!({"query": "x", "fetch": "[1]"})).is_err());
        assert!(parse_search_input(&json!({"query": "x", "reasoning": "high"})).is_err());
    }

    #[test]
    fn validates_fetch_and_extract_contracts() {
        let fetch = parse_fetch_input(&json!({"urls": ["https://example.com"], "format": "markdown", "highlights": {"query": "foo", "max_passages": 3}})).unwrap();
        assert_eq!(fetch.urls.len(), 1);
        assert_eq!(fetch.highlights.unwrap().max_passages, Some(3));
        assert!(parse_fetch_input(&json!({"urls": []})).is_err());
        assert!(parse_fetch_input(&json!({"urls": ["ftp://example.com"]})).is_err());
        assert!(parse_fetch_input(&json!({"urls": ["https://a.com", "https://b.com"], "ttl": 1, "if_none_match": "x"})).is_err());
        assert!(parse_fetch_input(&json!({"urls": ["https://a.com"], "highlights": {"query": "x", "extra": 1}})).is_err());
        let extract = parse_extract_input(&json!({"url": "https://example.com/docs/page", "query": "how to install"})).unwrap();
        assert!(extract.include_llms_txt);
        assert!(!extract.rate);
        assert!(parse_extract_input(&json!({"url": "https://a.com", "html": "<p>x</p>"})).is_err());
    }
}
