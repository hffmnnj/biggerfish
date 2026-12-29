use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::time::Duration;
use std::time::Instant;
use std::sync::{LazyLock, Mutex};
use std::collections::HashMap;
use crate::error::ApiError;
use crate::validate::{DomainType, FetchInput, SearchInput};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SearchResult {
    #[serde(default)]
    pub position: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub original_position: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub followup_position: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site_name: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub publisher: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub authors: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub venue: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pub_year: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub citation_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pdf_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub native_snippet: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub passages: Vec<crate::extract::Passage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachment: Option<crate::extract::ResultAttachment>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub llms_txt: Option<crate::extract::ResultLlms>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enrichment: Option<String>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct SearchResponse {
    pub query: String,
    pub results: Vec<SearchResult>,
    pub total_results: usize,
    pub page: u32,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FetchResponse {
    pub results: Vec<Value>,
    pub errors: Vec<Value>,
    #[serde(flatten)]
    pub extra: Map<String, Value>,
}

// Only markdown enrichment calls use this breaker; search and explicit fetch remain independent.
static FETCH_COOLDOWNS: LazyLock<Mutex<HashMap<String, Instant>>> = LazyLock::new(|| Mutex::new(HashMap::new()));
const MIN_COOLDOWN: u64 = 60;
const MAX_COOLDOWN: u64 = 24 * 60 * 60;

fn cooldown_seconds(retry_after: Option<&str>, insufficient_credits: bool) -> u64 {
    retry_after.and_then(|v| v.trim().parse::<u64>().ok())
        .unwrap_or(if insufficient_credits { 3600 } else { 300 })
        .clamp(MIN_COOLDOWN, MAX_COOLDOWN)
}

fn cooldown_remaining(deadline: Option<Instant>, now: Instant) -> Option<Duration> {
    deadline.and_then(|d| d.checked_duration_since(now)).filter(|d| !d.is_zero())
}

fn enrichment_cooldown(endpoint: &str) -> Option<Duration> {
    let now = Instant::now();
    let mut entries = FETCH_COOLDOWNS.lock().unwrap_or_else(|e| e.into_inner());
    entries.retain(|_, deadline| *deadline > now);
    cooldown_remaining(entries.get(endpoint).copied(), now)
}

fn note_enrichment_cooldown(endpoint: &str, error: &ApiError) {
    if error.code != "tinyfish_rate_limited" && error.code != "tinyfish_insufficient_credits" { return; }
    let seconds = cooldown_seconds(error.retry_after.as_deref(), error.code == "tinyfish_insufficient_credits");
    let now = Instant::now();
    let mut entries = FETCH_COOLDOWNS.lock().unwrap_or_else(|e| e.into_inner());
    entries.retain(|_, deadline| *deadline > now);
    // Endpoint configuration is bounded too, even if dynamically supplied.
    if entries.len() >= 64 && !entries.contains_key(endpoint) { return; }
    let deadline = now + Duration::from_secs(seconds);
    entries.entry(endpoint.to_string()).and_modify(|d| *d = (*d).max(deadline)).or_insert(deadline);
}

fn count_u32(value: Option<&Value>, max: u32) -> Option<u32> {
    value.and_then(|v| v.as_u64()).and_then(|n| if n <= max as u64 { Some(n as u32) } else { None })
}
fn count_u64(value: Option<&Value>) -> Option<u64> {
    value.and_then(|v| v.as_u64())
}

fn normalize_result(raw: Value, index: usize, paper: bool) -> Result<SearchResult, ApiError> {
    let Some(mut map) = raw.as_object().cloned() else {
        return Err(ApiError::new(502, "tinyfish_invalid_response", "TinyFish returned a malformed search result"));
    };
    let position = map.get("position").and_then(|v| v.as_f64()).filter(|n| n.is_finite()).map(|n| n as u32).unwrap_or((index + 1) as u32);
    let title = map.remove("title").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
    let url = map.remove("url").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
    let text_field = |map: &mut Map<String, Value>, key: &str| -> Option<String> {
        match map.remove(key) { Some(Value::String(s)) => Some(s), _ => None }
    };
    let snippet = text_field(&mut map, "snippet");
    let site_name = text_field(&mut map, "site_name");
    let date = text_field(&mut map, "date");
    let publisher = text_field(&mut map, "publisher");
    let venue = text_field(&mut map, "venue");
    let pdf_url = text_field(&mut map, "pdf_url");
    let thumbnail_url = text_field(&mut map, "thumbnail_url");
    let authors = match map.remove("authors") {
        Some(Value::Array(items)) => Some(items.into_iter().filter_map(|v| v.as_str().map(str::to_string)).collect()),
        _ => None,
    };
    map.remove("position");
    map.remove("followup_position");
    let mut pub_year = None;
    let mut citation_count = None;
    if paper {
        pub_year = count_u32(map.get("year"), 9999).or_else(|| count_u32(map.get("pub_year"), 9999));
        citation_count = count_u64(map.get("cited_by_count")).or_else(|| count_u64(map.get("citation_count")));
        map.remove("pub_year");
        map.remove("citation_count");
    }
    Ok(SearchResult {
        position,
        original_position: None,
        followup_position: None,
        site_name,
        title,
        url,
        snippet,
        date,
        publisher,
        authors,
        venue,
        pub_year,
        citation_count,
        pdf_url,
        thumbnail_url,
        native_snippet: None,
        passages: Vec::new(),
        attachment: None,
        llms_txt: None,
        enrichment: None,
        extra: map,
    })
}

fn query_string(input: &SearchInput) -> String {
    let mut params: Vec<(&str, String)> = vec![("query", input.query.clone())];
    if let Some(v) = &input.purpose { params.push(("purpose", v.clone())); }
    if let Some(v) = &input.location { params.push(("location", v.clone())); }
    if let Some(v) = &input.language { params.push(("language", v.clone())); }
    if let Some(v) = &input.include_domains { params.push(("include_domains", v.clone())); }
    if let Some(v) = &input.exclude_domains { params.push(("exclude_domains", v.clone())); }
    if let Some(v) = input.domain_type { params.push(("domain_type", v.as_str().to_string())); }
    if let Some(v) = &input.after_date { params.push(("after_date", v.clone())); }
    if let Some(v) = &input.before_date { params.push(("before_date", v.clone())); }
    if let Some(v) = input.recency_minutes { params.push(("recency_minutes", v.to_string())); }
    if let Some(v) = input.pub_year_min { params.push(("pub_year_min", v.to_string())); }
    if let Some(v) = input.pub_year_max { params.push(("pub_year_max", v.to_string())); }
    if input.page_set { params.push(("page", input.page.to_string())); }
    if let Some(v) = input.include_thumbnail { params.push(("include_thumbnail", v.to_string())); }
    if let Some(v) = &input.fetch { params.push(("fetch", v.clone())); }
    let mut url = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in params { url.append_pair(k, &v); }
    url.finish()
}

async fn upstream_error(response: reqwest::Response, label: &str) -> ApiError {
    let status = response.status();
    let retry_after = response.headers().get("retry-after").and_then(|v| v.to_str().ok()).map(str::to_string);
    if status.as_u16() == 403 {
        let body = response.json::<Value>().await.ok();
        let upstream_code = body.as_ref().and_then(|b| b.pointer("/error/code")).and_then(|v| v.as_str());
        if upstream_code == Some("INSUFFICIENT_CREDITS") {
            return ApiError::new(502, "tinyfish_insufficient_credits", "TinyFish wallet balance is insufficient").with_retry_after(retry_after);
        }
        return ApiError::new(502, "tinyfish_forbidden", "TinyFish rejected the request");
    }
    match status.as_u16() {
        429 => ApiError::new(429, "tinyfish_rate_limited", "TinyFish rate limited the request").with_retry_after(retry_after),
        400 | 422 => ApiError::new(400, "tinyfish_invalid_request", "TinyFish rejected the search or fetch parameters"),
        401 => ApiError::new(502, "tinyfish_auth_failed", "TinyFish rejected the configured API key"),
        402 => ApiError::new(502, "tinyfish_insufficient_credits", "TinyFish wallet balance is insufficient").with_retry_after(retry_after),
        503 => ApiError::new(503, "tinyfish_unavailable", "TinyFish is unavailable").with_retry_after(retry_after),
        _ => ApiError::new(502, "tinyfish_upstream_error", format!("TinyFish {label} failed with status {}", status.as_u16())),
    }
}

async fn search_tinyfish_once(client: &reqwest::Client, input: &SearchInput, api_key: &str, endpoint: &str, timeout_ms: u64) -> Result<SearchResponse, ApiError> {
    let url = format!("{}?{}", endpoint, query_string(input));
    let response = client.get(&url)
        .header("X-API-Key", api_key)
        .header("Accept", "application/json")
        .timeout(Duration::from_millis(timeout_ms))
        .send().await.map_err(|e| {
            if e.is_timeout() { ApiError::new(504, "tinyfish_timeout", "TinyFish request timed out") }
            else { ApiError::new(502, "tinyfish_unreachable", "TinyFish request failed") }
        })?;
    if !response.status().is_success() { return Err(upstream_error(response, "search").await); }
    let body: Value = response.json().await.map_err(|_| ApiError::new(502, "tinyfish_invalid_response", "TinyFish returned invalid JSON"))?;
    let Some(object) = body.as_object() else { return Err(ApiError::new(502, "tinyfish_invalid_response", "TinyFish returned a malformed search response")); };
    let Some(array) = object.get("results").and_then(|v| v.as_array()) else { return Err(ApiError::new(502, "tinyfish_invalid_response", "TinyFish response is missing results")); };
    let paper = input.domain_type == Some(DomainType::ResearchPaper);
    let mut normalized: Vec<SearchResult> = Vec::with_capacity(array.len());
    for (index, raw) in array.iter().cloned().enumerate() { normalized.push(normalize_result(raw, index, paper)?); }
    let results = if paper && (input.pub_year_min.is_some() || input.pub_year_max.is_some()) {
        normalized.into_iter().filter(|row| {
            let Some(year) = row.pub_year else { return false; };
            year >= input.pub_year_min.unwrap_or(0) && year <= input.pub_year_max.unwrap_or(9999)
        }).collect()
    } else { normalized };
    Ok(SearchResponse {
        query: object.get("query").and_then(|v| v.as_str()).map(str::to_string).unwrap_or_else(|| input.query.clone()),
        total_results: object.get("total_results").and_then(|v| v.as_f64()).filter(|n| n.is_finite()).map(|n| n as usize).unwrap_or(results.len()),
        page: object.get("page").and_then(|v| v.as_f64()).filter(|n| n.is_finite()).map(|n| n as u32).unwrap_or(input.page),
        results,
        extra: Map::new(),
    })
}

fn retry_wait_ms(retry_after: Option<&str>, attempt: u32) -> u64 {
    retry_after.and_then(|v| v.trim().parse::<u64>().ok()).map(|s| s.saturating_mul(1000))
        .unwrap_or(600 * attempt as u64)
}

/// Search with bounded retries on rate-limit/unavailable responses.
/// The caller's timeout budget covers all attempts plus waits; a retry
/// only starts when the remaining budget fits the wait plus a fresh try.
pub async fn search_tinyfish(client: &reqwest::Client, input: &SearchInput, api_key: &str, endpoint: &str, timeout_ms: u64) -> Result<SearchResponse, ApiError> {
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut attempt = 0u32;
    loop {
        attempt += 1;
        let remaining = deadline.saturating_duration_since(Instant::now());
        match search_tinyfish_once(client, input, api_key, endpoint, remaining.as_millis().max(1) as u64).await {
            Ok(response) => return Ok(response),
            Err(error) => {
                let retryable = matches!(error.code.as_str(), "tinyfish_rate_limited" | "tinyfish_unavailable");
                if !retryable || attempt >= 3 { return Err(error); }
                let wait_ms = retry_wait_ms(error.retry_after.as_deref(), attempt).min(3000);
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining <= Duration::from_millis(wait_ms.saturating_add(250)) { return Err(error); }
                tokio::time::sleep(Duration::from_millis(wait_ms)).await;
            }
        }
    }
}

pub fn fetch_input_to_json(input: &FetchInput) -> Value {
    let mut map = Map::new();
    map.insert("urls".into(), Value::Array(input.urls.iter().cloned().map(Value::String).collect()));
    if let Some(v) = &input.purpose { map.insert("purpose".into(), Value::String(v.clone())); }
    if let Some(v) = &input.format { map.insert("format".into(), Value::String(v.clone())); }
    if let Some(v) = input.links { map.insert("links".into(), Value::Bool(v)); }
    if let Some(v) = input.image_links { map.insert("image_links".into(), Value::Bool(v)); }
    if let Some(v) = input.iframe_links { map.insert("iframe_links".into(), Value::Bool(v)); }
    if let Some(v) = input.page_metadata { map.insert("page_metadata".into(), Value::Bool(v)); }
    if let Some(v) = input.ttl { map.insert("ttl".into(), Value::from(v)); }
    if let Some(v) = input.per_url_timeout_ms { map.insert("per_url_timeout_ms".into(), Value::from(v)); }
    if let Some(v) = &input.if_none_match { map.insert("if_none_match".into(), Value::String(v.clone())); }
    if let Some(v) = &input.if_modified_since { map.insert("if_modified_since".into(), Value::String(v.clone())); }
    if let Some(v) = input.include_etag_and_last_modified { map.insert("include_etag_and_last_modified".into(), Value::Bool(v)); }
    if let Some(v) = &input.include_selectors { map.insert("include_selectors".into(), Value::Array(v.iter().cloned().map(Value::String).collect())); }
    if let Some(v) = &input.exclude_selectors { map.insert("exclude_selectors".into(), Value::Array(v.iter().cloned().map(Value::String).collect())); }
    if let Some(h) = &input.highlights {
        let mut highlights = Map::new();
        highlights.insert("query".into(), Value::String(h.query.clone()));
        if let Some(v) = h.max_passages { highlights.insert("max_passages".into(), Value::from(v)); }
        if let Some(v) = h.max_total_characters { highlights.insert("max_total_characters".into(), Value::from(v)); }
        map.insert("highlights".into(), Value::Object(highlights));
    }
    Value::Object(map)
}

pub async fn fetch_tinyfish_json(client: &reqwest::Client, body: &Value, api_key: &str, endpoint: &str, timeout_ms: u64) -> Result<FetchResponse, ApiError> {
    let response = client.post(endpoint)
        .header("X-API-Key", api_key)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json")
        .timeout(Duration::from_millis(timeout_ms))
        .json(body)
        .send().await.map_err(|e| {
            if e.is_timeout() { ApiError::new(504, "tinyfish_timeout", "TinyFish request timed out") }
            else { ApiError::new(502, "tinyfish_unreachable", "TinyFish request failed") }
        })?;
    if !response.status().is_success() { return Err(upstream_error(response, "fetch").await); }
    let body: Value = response.json().await.map_err(|_| ApiError::new(502, "tinyfish_invalid_response", "TinyFish returned invalid JSON"))?;
    let Some(object) = body.as_object() else { return Err(ApiError::new(502, "tinyfish_invalid_response", "TinyFish returned a malformed fetch response")); };
    let results = object.get("results").and_then(|v| v.as_array()).cloned().ok_or_else(|| ApiError::new(502, "tinyfish_invalid_response", "TinyFish response is missing results or errors"))?;
    let errors = object.get("errors").and_then(|v| v.as_array()).cloned().ok_or_else(|| ApiError::new(502, "tinyfish_invalid_response", "TinyFish response is missing results or errors"))?;
    let mut extra = Map::new();
    for (k, v) in object { if k != "results" && k != "errors" { extra.insert(k.clone(), v.clone()); } }
    Ok(FetchResponse { results, errors, extra })
}

pub async fn fetch_tinyfish(client: &reqwest::Client, input: &FetchInput, api_key: &str, endpoint: &str, timeout_ms: u64) -> Result<FetchResponse, ApiError> {
    let body = fetch_input_to_json(input);
    fetch_tinyfish_json(client, &body, api_key, endpoint, timeout_ms).await
}

pub async fn tinyfetch_markdown(client: &reqwest::Client, urls: &[String], api_key: &str, endpoint: &str, per_url_timeout_ms: u64, outer_timeout_ms: u64) -> Result<FetchResponse, ApiError> {
    if urls.is_empty() { return Ok(FetchResponse::default()); }
    if let Some(remaining) = enrichment_cooldown(endpoint) {
        return Err(ApiError::new(429, "tinyfish_rate_limited", "TinyFish fetch enrichment is cooling down")
            .with_retry_after(Some(remaining.as_secs().saturating_add(1).to_string())));
    }
    let body = serde_json::json!({
        "urls": urls,
        "format": "markdown",
        "page_metadata": true,
        "per_url_timeout_ms": per_url_timeout_ms,
    });
    let result = fetch_tinyfish_json(client, &body, api_key, endpoint, outer_timeout_ms).await;
    if let Err(error) = &result { note_enrichment_cooldown(endpoint, error); }
    result
}

#[cfg(test)]
mod cooldown_tests {
    use super::*;
    #[test]
    fn cooldown_is_bounded_and_expires() {
        assert_eq!(cooldown_seconds(Some("1"), false), 60);
        assert_eq!(cooldown_seconds(Some("9999999"), false), 86400);
        assert_eq!(cooldown_seconds(None, true), 3600);
        let now = Instant::now();
        assert_eq!(cooldown_remaining(Some(now + Duration::from_secs(5)), now), Some(Duration::from_secs(5)));
        assert_eq!(cooldown_remaining(Some(now), now), None);
    }
    #[test]
    fn enrichment_breaker_is_endpoint_scoped_and_ignores_other_errors() {
        let a = "test://cooldown-a";
        let b = "test://cooldown-b";
        note_enrichment_cooldown(a, &ApiError::new(502, "tinyfish_unreachable", "offline"));
        assert!(enrichment_cooldown(a).is_none());
        note_enrichment_cooldown(a, &ApiError::new(429, "tinyfish_rate_limited", "limited").with_retry_after(Some("60".into())));
        assert!(enrichment_cooldown(a).is_some());
        assert!(enrichment_cooldown(b).is_none());
    }
    #[tokio::test]
    async fn rate_limited_enrichment_short_circuits_the_next_request() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/fetch", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut request = [0u8; 4096];
            let _ = stream.read(&mut request).await.unwrap();
            stream.write_all(b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 60\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        });
        let client = reqwest::Client::new();
        let urls = vec!["https://example.com".to_string()];
        let first = tinyfetch_markdown(&client, &urls, "test", &endpoint, 1000, 2000).await.unwrap_err();
        server.await.unwrap();
        let second = tinyfetch_markdown(&client, &urls, "test", &endpoint, 1000, 2000).await.unwrap_err();
        assert_eq!(first.code, "tinyfish_rate_limited");
        assert_eq!(second.code, "tinyfish_rate_limited");
        assert!(second.message.contains("cooling down"));
    }
    fn test_input() -> SearchInput {
        SearchInput { query: "retry probe".to_string(), purpose: None, location: None, language: None, include_domains: None, exclude_domains: None, domain_type: None, after_date: None, before_date: None, recency_minutes: None, pub_year_min: None, pub_year_max: None, page: 0, page_set: false, include_thumbnail: None, fetch: None, rerank: true, profile: None, reasoning: None, context_chars: None, followup: None, evidence: None, answer: None, verify_answer: None, enrich: None }
    }
    #[tokio::test]
    async fn search_retries_once_on_429_then_succeeds() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/search", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            for attempt in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request).await.unwrap();
                if attempt == 0 {
                    stream.write_all(b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
                } else {
                    let body = "{\"query\":\"retry probe\",\"total_results\":1,\"page\":0,\"results\":[{\"position\":1,\"title\":\"Example\",\"url\":\"https://example.com/\",\"snippet\":\"ok\"}]}";
                    let resp = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
                    stream.write_all(resp.as_bytes()).await.unwrap();
                }
            }
        });
        let client = reqwest::Client::new();
        let out = search_tinyfish(&client, &test_input(), "test", &endpoint, 5000).await.unwrap();
        server.await.unwrap();
        assert_eq!(out.results.len(), 1);
        assert_eq!(out.results[0].title, "Example");
    }
    #[tokio::test]
    async fn search_gives_up_after_three_rate_limits() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use std::sync::{Arc, Mutex as StdMutex};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/search", listener.local_addr().unwrap());
        let hits = Arc::new(StdMutex::new(0usize));
        let hits2 = hits.clone();
        let server = tokio::spawn(async move {
            for _ in 0..3 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = [0u8; 4096];
                let _ = stream.read(&mut request).await.unwrap();
                *hits2.lock().unwrap() += 1;
                stream.write_all(b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 0\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
            }
        });
        let client = reqwest::Client::new();
        let err = search_tinyfish(&client, &test_input(), "test", &endpoint, 5000).await.unwrap_err();
        server.await.unwrap();
        assert_eq!(err.code, "tinyfish_rate_limited");
        assert_eq!(*hits.lock().unwrap(), 3);
    }
}
