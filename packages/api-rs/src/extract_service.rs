use std::collections::{HashMap, HashSet};
use std::time::Duration;
use serde_json::{json, Map, Value};
use crate::error::ApiError;
use crate::extract::{build_attachment, html_to_markdown, select_passages, ExtractedPage, LlmsDoc, Passage, ResultLlms};
use crate::fetch::{extracted_from_tinyfetch, fetch_native_page, llms_candidates, parse_tinyfetch_response, probe_llms_tinyfish};
use crate::rerank::rate_passages;
use crate::search::AppState;
use crate::tinyfish::tinyfetch_markdown;
use crate::validate::ExtractInput;

fn truncate_page(mut page: ExtractedPage, max_chars: usize, query: &str, purpose: &str) -> ExtractedPage {
    // Keep markdown output bounded; chunks are kept only while they fit a modest attachment budget.
    // With a query, select top-scoring blocks instead of head-only truncation.
    if !query.trim().is_empty() && page.markdown.chars().count() > max_chars {
        page.markdown = crate::extract::select_markdown_blocks(&page.markdown, query, purpose, max_chars);
    } else {
        page.markdown = page.markdown.chars().take(max_chars).collect();
    }
    let mut used = 0usize;
    page.chunks.retain(|chunk| {
        let len = chunk.text.chars().count() + 40;
        if used + len > max_chars.max(4000) { return false; }
        used += len;
        true
    });
    page.passages.truncate(5);
    page
}

fn page_to_json(page: &ExtractedPage, max_chars: usize) -> Value {
    let llms_values: Vec<Value> = page.llms_txt.iter().map(|doc| json!({
        "url": doc.url, "title": doc.title, "summary": doc.summary, "chars": doc.chars,
        "passages": doc.passages.iter().take(3).collect::<Vec<_>>(),
    })).collect();
    let llms_result = page.llms_txt.first().map(|doc| ResultLlms {
        url: doc.url.clone(), title: doc.title.clone(),
        passages: doc.passages.iter().take(2).map(|p| p.text.clone()).collect(),
        d1_relevance: doc.passages.iter().filter_map(|p| p.d1_relevance).fold(None, |acc: Option<f64>, s| Some(acc.map(|a| a.max(s)).unwrap_or(s))),
    });
    let title = if page.title.is_empty() { page.url.clone() } else { page.title.clone() };
    let attachment = build_attachment(&title, &page.url, &page.passages, llms_result.as_ref());
    let mut map = Map::new();
    map.insert("url".into(), Value::String(page.url.clone()));
    if let Some(v) = &page.final_url { map.insert("final_url".into(), Value::String(v.clone())); }
    map.insert("title".into(), Value::String(page.title.clone()));
    if let Some(v) = &page.site_name { map.insert("site_name".into(), Value::String(v.clone())); }
    if let Some(v) = &page.author { map.insert("author".into(), Value::String(v.clone())); }
    if let Some(v) = &page.published_date { map.insert("published_date".into(), Value::String(v.clone())); }
    if let Some(v) = &page.description { map.insert("description".into(), Value::String(v.clone())); }
    map.insert("markdown".into(), Value::String(page.markdown.chars().take(max_chars).collect()));
    map.insert("chunks".into(), serde_json::to_value(&page.chunks).unwrap_or_else(|_| json!([])));
    map.insert("passages".into(), serde_json::to_value(&page.passages).unwrap_or_else(|_| json!([])));
    map.insert("llms_txt".into(), Value::Array(llms_values));
    if let Some(v) = attachment { map.insert("attachment".into(), serde_json::to_value(v).unwrap_or(Value::Null)); }
    Value::Object(map)
}

pub async fn handle_extract(state: &AppState, input: ExtractInput) -> Result<Value, ApiError> {
    if let Some(html) = input.html.as_deref() {
        let query = input.query.as_deref().unwrap_or("");
        let mut page = html_to_markdown(html, Some("https://input.local/"), input.max_chars);
        page.url = "inline:html".into();
        page.final_url = None;
        if !query.is_empty() {
            let purpose = input.purpose.as_deref().unwrap_or("");
            page.passages = select_passages(&mut page.chunks, query, purpose, 5, "page", Some("inline:html"));
        }
        let page = truncate_page(page, input.max_chars, query, input.purpose.as_deref().unwrap_or(""));
        let attachment = page_to_json(&page, input.max_chars).get("attachment").cloned();
        return Ok(json!({ "pages": [page_to_json(&page, input.max_chars)], "errors": [], "attachments": attachment.map(|a| vec![a]).unwrap_or_default() }));
    }
    let urls: Vec<String> = input.urls.clone().or_else(|| input.url.clone().map(|u| vec![u])).unwrap_or_default();
    if urls.is_empty() { return Err(ApiError::invalid("invalid_request", "Provide a URL or HTML to extract")); }
    let query = input.query.as_deref().unwrap_or("");
    let purpose = input.purpose.as_deref().unwrap_or("");
    let mut pages_by_url: HashMap<String, ExtractedPage> = HashMap::new();
    // Race TinyFetch against native fetches and keep the richer page per URL.
    // TinyFetch truncates long pages (RFC 9110 arrives as ~5k chars with deep
    // sections and tables missing) while native fails on JS/bot-wall sites;
    // the previous sequential fallback also stacked worst-case latency.
    fn richness(page: &ExtractedPage) -> (usize, usize) {
        crate::extract::page_richness(page)
    }
    let tiny_key = state.keys.tinyfish.clone();
    let tiny_client = state.client.clone();
    let tiny_endpoint = state.config.tinyfish_fetch_endpoint.clone();
    let tiny_urls = urls.clone();
    let max_chars_in = input.max_chars;
    let tiny_future = async move {
        let mut by_url: HashMap<String, ExtractedPage> = HashMap::new();
        let mut errs: Vec<Value> = Vec::new();
        if let Some(key) = tiny_key.as_deref() {
            match tinyfetch_markdown(&tiny_client, &tiny_urls, key, &tiny_endpoint, 8000, 9000).await {
                Ok(response) => {
                    let (raw_pages, raw_errors) = parse_tinyfetch_response(&response);
                    for raw in raw_pages {
                        if let Some(page) = extracted_from_tinyfetch(&raw, query, purpose, max_chars_in) {
                            by_url.insert(raw.input_url.clone(), page);
                        } else {
                            errs.push(json!({ "url": raw.input_url, "error": raw.error.unwrap_or_else(|| "empty_content".into()) }));
                        }
                    }
                    for (url, error) in raw_errors {
                        if !by_url.contains_key(&url) && !errs.iter().any(|e| e.get("url").and_then(|v| v.as_str()) == Some(&url)) {
                            errs.push(json!({ "url": url, "error": error }));
                        }
                    }
                }
                Err(error) => {
                    if error.code != "tinyfish_unreachable" { errs.push(json!({ "url": null, "error": error.code })); }
                }
            }
        }
        (by_url, errs)
    };
    let native_future = futures_util::future::join_all(urls.iter().map(|u| fetch_native_page(u, query, purpose, input.max_chars, 9000)));
    let (tiny_result, native_results) = tokio::join!(tiny_future, native_future);
    let (tiny_pages, mut errors) = tiny_result;
    let mut native_pages: HashMap<String, ExtractedPage> = HashMap::new();
    let mut native_errors: HashMap<String, String> = HashMap::new();
    for (r, u) in native_results.into_iter().zip(urls.iter()) {
        match r { Ok(p) => { native_pages.insert(u.clone(), p); } Err(e) => { native_errors.insert(u.clone(), e); } }
    }
    for url in &urls {
        let tiny = tiny_pages.get(url);
        let native = native_pages.get(url);
        let pick_tiny = match (tiny, native) {
            (Some(t), Some(n)) => richness(t) >= richness(n),
            (Some(_), None) => true,
            _ => false,
        };
        if pick_tiny {
            pages_by_url.insert(url.clone(), tiny.unwrap().clone());
        } else if let Some(n) = native {
            pages_by_url.insert(url.clone(), n.clone());
        }
    }
    // Drop per-source errors for URLs that another source served.
    errors.retain(|e| match e.get("url").and_then(|v| v.as_str()) {
        Some(u) => !pages_by_url.contains_key(u),
        None => false,
    });
    for url in &urls {
        if !pages_by_url.contains_key(url) && !errors.iter().any(|e| e.get("url").and_then(|v| v.as_str()) == Some(url.as_str())) {
            let native_error = native_errors.get(url.as_str()).cloned().unwrap_or_else(|| "fetch_failed".to_string());
            errors.push(json!({ "url": url, "error": native_error }));
        }
    }
    if input.include_llms_txt {
        let candidates = llms_candidates(&urls, 8);
        let mut llms_docs: Vec<LlmsDoc> = Vec::new();
        if let Some(key) = state.keys.tinyfish.as_deref() {
            let (_, docs) = probe_llms_tinyfish(&state.client, &urls, query, purpose, key, &state.config.tinyfish_fetch_endpoint).await;
            llms_docs = docs;
        } else if !candidates.is_empty() {
            for candidate in candidates.iter().take(3) {
                if let Ok(response) = crate::fetch::safe_get(candidate, 2200, 256 * 1024).await {
                    if response.status >= 400 { continue; }
                    let text = crate::fetch::decode_html_bytes(&response.body, response.charset.as_deref());
                    if let Some(doc) = crate::extract::parse_llms_txt(&text, candidate, query, purpose, 12000) { llms_docs.push(doc); }
                }
            }
        }
        for url in &urls {
            let Some(page) = pages_by_url.get_mut(url) else { continue; };
            let normalized: HashSet<String> = crate::fetch::llms_candidates_for_url(url).into_iter().map(|u| u.trim_end_matches('/').to_ascii_lowercase()).collect();
            page.llms_txt = llms_docs.iter().filter(|d| normalized.contains(&d.url.trim_end_matches('/').to_ascii_lowercase())).cloned().collect();
        }
    }
    for page in pages_by_url.values_mut() {
        if !query.is_empty() {
            page.passages = select_passages(&mut page.chunks, query, purpose, 5, "page", Some(&page.url));
        } else if page.passages.is_empty() { page.passages = select_passages(&mut page.chunks, "", "", 3, "page", Some(&page.url)); }
    }
    let mut rating_receipt: Option<Value> = None;
    if input.rate && !query.is_empty() {
        let mut samples: Vec<(String, String, String, String, String)> = Vec::new();
        let mut seen: HashSet<(String, String, String)> = HashSet::new();
        for page in pages_by_url.values() {
            for passage in page.passages.iter().take(3) {
                let key = ("page".to_string(), page.url.clone(), passage.text.clone());
                if samples.len() < 8 && seen.insert(key) {
                    samples.push((format!("p{}", samples.len() + 1), page.title.clone(), page.url.clone(), "page".into(), passage.text.clone()));
                }
            }
            for doc in &page.llms_txt {
                for passage in doc.passages.iter().take(2) {
                    let key = ("llms_txt".to_string(), doc.url.clone(), passage.text.clone());
                    if samples.len() < 8 && seen.insert(key) {
                        samples.push((format!("p{}", samples.len() + 1), doc.title.clone(), doc.url.clone(), "llms_txt".into(), passage.text.clone()));
                    }
                }
            }
        }
        let rated = rate_passages(&state.client, &state.config.decision_endpoint, state.keys.decision.as_deref(), state.config.decision_timeout_ms, query, input.purpose.as_deref(), &samples, &state.config.decision_model).await;
        let mut id_to_key: HashMap<String, (String, String, String)> = HashMap::new();
        for (id, _, url, source, text) in &samples { id_to_key.insert(id.clone(), (source.clone(), url.clone(), text.clone())); }
        for page in pages_by_url.values_mut() {
            for passage in page.passages.iter_mut() {
                if let Some(id) = samples.iter().find(|(_, _, url, source, text)| source == "page" && url == &page.url && text == &passage.text).map(|s| s.0.clone()) {
                    if let Some(score) = rated.scores.get(&id) { passage.d1_relevance = Some((score * 100.0).round() / 100.0); }
                }
            }
            for doc in page.llms_txt.iter_mut() {
                for passage in doc.passages.iter_mut() {
                    if let Some(id) = samples.iter().find(|(_, _, url, source, text)| source == "llms_txt" && url == &doc.url && text == &passage.text).map(|s| s.0.clone()) {
                        if let Some(score) = rated.scores.get(&id) { passage.d1_relevance = Some((score * 100.0).round() / 100.0); }
                    }
                }
            }
        }
        rating_receipt = Some(json!({ "model": rated.model, "latency_ms": rated.latency_ms, "usage": rated.usage, "scored": rated.scores.len(), "error": rated.error }));
    }
    let mut pages_json = Vec::new();
    let mut attachments = Vec::new();
    for url in &urls {
        if let Some(page) = pages_by_url.remove(url) {
            let page = truncate_page(page, input.max_chars, query, purpose);
            let value = page_to_json(&page, input.max_chars);
            if let Some(attachment) = value.get("attachment") { attachments.push(attachment.clone()); }
            pages_json.push(value);
        }
    }
    let llms_all: Vec<Value> = pages_json.iter().flat_map(|p| p.get("llms_txt").and_then(|v| v.as_array()).cloned().unwrap_or_default()).collect();
    let mut body = Map::new();
    body.insert("pages".into(), Value::Array(pages_json));
    body.insert("errors".into(), Value::Array(errors));
    body.insert("attachments".into(), Value::Array(attachments));
    body.insert("llms_txt".into(), Value::Array(llms_all));
    if let Some(rating) = rating_receipt { body.insert("rating".into(), rating); }
    Ok(Value::Object(body))
}
