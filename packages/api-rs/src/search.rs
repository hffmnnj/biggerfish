use std::collections::{HashMap, HashSet};
use std::sync::atomic::AtomicUsize;
use std::sync::Arc;
use std::time::{Duration, Instant};
use std::sync::LazyLock;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use crate::answer_check::AnswerChecker;
use crate::config::{EnrichMode, FollowupMode, PlannerMode, ServerConfig};
use crate::error::ApiError;
use crate::extract::{best_passage_text, build_attachment, select_passages, Passage, ResultAttachment, ResultLlms, LlmsDoc, ExtractedPage};
use crate::fetch::{extracted_from_tinyfetch, llms_candidates_for_url, parse_tinyfetch_response, probe_llms_tinyfish};
use crate::followup::{follow_up, followup_receipt, supports_followup, FollowupOptions, FollowupReceipt};
use crate::keys::LoadedKeys;
use crate::ai::{ai_receipt, apply_ai, snippet_answer, snippet_evidence, AiClient, AiInput, AiReceipt, EvidenceQuote, SearchAnswer, Suggestion};
use crate::presets::{AiSettings, SearchProfile};
use crate::rerank::{disabled_receipt, prepare_results, rerank_results, PassageCandidate, RankingReceipt, RerankOutcome};
use crate::tinyfish::{search_tinyfish, tinyfetch_markdown, SearchResult};
use crate::validate::SearchInput;

pub const SERVICE_VERSION: &str = "0.4.0";

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<ServerConfig>,
    pub keys: Arc<LoadedKeys>,
    pub client: reqwest::Client,
    pub ai: AiClient,
    pub answer_checker: AnswerChecker,
    pub followup_active: Arc<AtomicUsize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnrichmentReceipt {
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub pages_requested: usize,
    pub pages_ok: usize,
    pub native_fallback_pages: usize,
    pub llms_candidates: usize,
    pub llms_found: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub llms_urls: Vec<String>,
    pub passages_rated: usize,
    pub latency_ms: u64,
    pub budget_ms: u64,
}

impl EnrichmentReceipt {
    fn disabled(reason: &str) -> Self {
        Self { enabled: false, reason: Some(reason.into()), pages_requested: 0, pages_ok: 0, native_fallback_pages: 0, llms_candidates: 0, llms_found: 0, llms_urls: Vec::new(), passages_rated: 0, latency_ms: 0, budget_ms: 0 }
    }
}

#[derive(Clone)]
struct EnrichSettings { count: usize, page_timeout_ms: u64, budget_ms: u64 }

fn enrich_settings(profile: SearchProfile, preset: Option<&AiSettings>) -> EnrichSettings {
    if let Some(p) = preset {
        return EnrichSettings { count: p.enrich_count, page_timeout_ms: p.page_timeout_ms, budget_ms: p.enrich_budget_ms };
    }
    let _ = profile;
    EnrichSettings { count: 4, page_timeout_ms: 4500, budget_ms: 6000 }
}

#[derive(Clone)]
struct EnrichedData {
    snippet: String,
    passages: Vec<Passage>,
    attachment: Option<ResultAttachment>,
    llms_txt: Option<ResultLlms>,
    enrichment: String,
    page_ok: bool,
}

fn apply_enrichment(results: &mut [SearchResult], enriched: &HashMap<u32, EnrichedData>) {
    for result in results.iter_mut() {
        let Some(original) = result.original_position else { continue; };
        let Some(data) = enriched.get(&original) else { continue; };
        result.snippet = Some(data.snippet.clone());
        result.passages = data.passages.clone();
        result.attachment = data.attachment.clone();
        result.llms_txt = data.llms_txt.clone();
        result.enrichment = Some(data.enrichment.clone());
    }
}

fn merged_attachment_markdown(results: &[SearchResult]) -> Vec<Value> {
    let mut attachments = Vec::new();
    for result in results {
        if let Some(attachment) = &result.attachment {
            attachments.push(json!({
                "position": result.position,
                "title": attachment.title,
                "url": attachment.url,
                "markdown": attachment.markdown,
                "passages": attachment.passages,
            }));
        }
    }
    attachments
}

static RE_LEAK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?i)(deepsearchqa|browse[\W_]*comp|bcp_eval|browse_comp_test|browsecomp_plus|observation-masking-eval|openresearcher-eval|datasets-server\.huggingface\.co|huggingface\.co/(?:datasets|api/resolve-cache/datasets)|raw\.githubusercontent\.com/[^?#]*(?:benchmark|dataset|eval|bcp_)|github\.com/[^/]+/[^/]+/[^?#]*(?:benchmark|dataset|eval|browsecomp|deepsearch)|r\.jina\.ai/.*(?:huggingface|benchmark|dataset)|"query_id"\s*:|"correct"\s*:\s*(?:true|false))"#).unwrap());
static RE_CLEAN_STOP: LazyLock<HashSet<&'static str>> = LazyLock::new(|| "a an the of in on at to for from by with and or but is are was were be been being am do does did done have has had having can could would should will shall may might must what which who whom whose when where why how this that these those it its his her their our your my me him them us you i he she we they as if then than into about over under after before between during through out up down off again further once here there all any both each few more most other some such no nor not only own same so too very just also".split(' ').collect());

fn leak_text(text: &str) -> bool { RE_LEAK.is_match(text) }

pub(crate) fn is_leak_result(result: &SearchResult) -> bool {
    if leak_text(&result.url) || leak_text(&result.title) { return true; }
    if let Some(snippet) = &result.snippet { if leak_text(snippet) { return true; } }
    false
}

static RE_SPAM_RESULT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(?:^https?://(?:www\.)?wordplays\.com/|facebook\.com/fb-answers|instagram\.com/popular/|linkedin\.com/jobs/|etsy\.com/(?:[a-z]{2}(?:-[a-z]{2})?/)?market/|pinterest\.[a-z.]+/search|allaboutjazz\.com/photos/|lespac\.com/|amazon\.[a-z.]+/s\?|ebay\.[a-z.]+/sch/|youtube\.com/results\?search_query=|google\.[a-z.]+/search\?|bing\.com/search\?|duckduckgo\.com/html|reddit\.com/search/|quora\.com/search|tiktok\.com/search|x\.com/search|twitter\.com/search|[?&](?:q|query)=[^&#]{12,})").unwrap());

pub(crate) fn is_spam_result(result: &SearchResult) -> bool {
    if RE_SPAM_RESULT.is_match(&result.url) { return true; }
    let title = result.title.to_ascii_lowercase();
    if title.starts_with("crossword solver") || title.ends_with(" - facebook") && result.url.contains("fb-answers") { return true; }
    false
}

fn clean_result_list(results: Vec<SearchResult>, dropped_leak: &mut usize, dropped_spam: &mut usize) -> Vec<SearchResult> {
    results.into_iter().filter(|result| {
        if is_leak_result(result) { *dropped_leak += 1; false }
        else if is_spam_result(result) { *dropped_spam += 1; false }
        else { true }
    }).collect()
}

fn merge_sources(sources: &[Vec<SearchResult>], limit: usize) -> Vec<SearchResult> {
    let mut out: Vec<SearchResult> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    if let Some(primary) = sources.first() {
        for result in primary.iter().take(6.min(limit)) {
            if seen.insert(result.url.clone()) { out.push(result.clone()); }
        }
    }
    let mut rank = 0usize;
    while out.len() < limit && rank < 12 {
        let mut progressed = false;
        for source in sources.iter().skip(1).chain(sources.iter().take(1)) {
            if let Some(result) = source.get(rank) {
                progressed = true;
                if out.len() < limit && seen.insert(result.url.clone()) { out.push(result.clone()); }
            }
        }
        if !progressed { break; }
        rank += 1;
    }
    out
}

fn cleaned_fallback_query(query: &str) -> Option<String> {
    let mut tokens: Vec<String> = Vec::new();
    let lower = query.to_lowercase();
    let mut current = String::new();
    let flush = |current: &mut String, tokens: &mut Vec<String>| {
        if current.is_empty() { return; }
        let cleaned = current.trim_matches(|c: char| !c.is_alphanumeric()).to_string();
        if !cleaned.is_empty() && !RE_CLEAN_STOP.contains(cleaned.as_str()) { tokens.push(cleaned); }
        current.clear();
    };
    for ch in lower.chars() {
        if ch.is_alphanumeric() || ch == '-' || matches!(ch, '$' | '.') { current.push(ch); }
        else { flush(&mut current, &mut tokens); }
    }
    flush(&mut current, &mut tokens);
    let mut out = String::new();
    for token in tokens {
        if out.chars().count() + token.chars().count() + 1 > 240 { break; }
        if !out.is_empty() { out.push(' '); }
        out.push_str(&token);
    }
    let out = out.trim().to_string();
    if out.chars().count() < 10 || out.to_lowercase() == query.trim().to_lowercase() { None } else { Some(out) }
}
fn planner_should_fire(word_count: usize, has_site_operator: bool, mode: PlannerMode) -> bool {
    // Auto expands terse queries only: paired A/Bs showed planner-on hurt
    // long answer questions but recovered short-query pool coverage.
    mode == PlannerMode::On || (mode == PlannerMode::Auto && word_count <= 8 && !has_site_operator)
}

pub async fn handle_search(state: &AppState, input: SearchInput) -> Result<Value, ApiError> {
    if input.verify_answer == Some(true) && input.answer != Some(true) {
        return Err(ApiError::invalid("invalid_request", "verify_answer requires answer=true"));
    }
    let profile = input.profile.unwrap_or(state.config.search_profile);
    let preset = profile.ai();
    let config = &state.config;
    let wants_followup = input.followup.unwrap_or(config.followup_mode == FollowupMode::On);
    let allow_followup = wants_followup && config.followup_mode != FollowupMode::Off && preset.is_some() && config.ai_enabled && config.rerank_enabled && supports_followup(&input);
    if (input.reasoning.is_some() || input.context_chars.is_some()) && (preset.is_none() || !input.rerank) {
        return Err(ApiError::invalid("invalid_request", "reasoning and context_chars require an AI-enabled search profile and rerank=true"));
    }
    let Some(tinyfish_key) = state.keys.tinyfish.as_deref() else {
        return Err(ApiError::new(503, "tinyfish_key_missing", "TinyFish API key is not configured for biggerfish"));
    };
    let word_count = input.query.split_whitespace().count();
    let has_site_operator = input.query.to_ascii_lowercase().contains("site:");
    let short_query = word_count <= 8;
    let native_request = !input.rerank;
    let enhanced_enabled = !native_request && config.rerank_enabled;
    let plan_requested = enhanced_enabled && planner_should_fire(word_count, has_site_operator, config.planner_mode);
    let planner_available = config.ai_enabled && state.ai.planner_available();
    let planner_enabled = plan_requested && planner_available;
    let planner_skip_reason = if native_request { "disabled_by_request" }
        else if !config.rerank_enabled { "disabled_by_server" }
        else if !config.ai_enabled || config.planner_mode == PlannerMode::Off { "disabled" }
        else if config.planner_mode == PlannerMode::Auto && has_site_operator { "site_query" }
        else if config.planner_mode == PlannerMode::Auto && !short_query { "long_query" }
        else if !plan_requested { "not_complex" }
        else if !planner_available { "model_missing" }
        else { "requested" };
    let (planned_result, primary_result) = tokio::join!(
        async {
            if planner_enabled {
                state.ai.plan_queries(&input.query, input.purpose.as_deref(), config.ai_timeout_ms.map(|cap| cap.min(3600)).unwrap_or(3600), if profile == SearchProfile::Balanced { 1 } else { 2 }).await
            } else { (Vec::new(), ai_receipt(planner_skip_reason)) }
        },
        search_tinyfish(&state.client, &input, tinyfish_key, &config.tinyfish_search_endpoint, config.search_timeout_ms)
    );
    let (planned_queries, planner_receipt) = planned_result;
    let upstream = primary_result?;
    let mut dropped_leak = 0usize;
    let mut dropped_spam = 0usize;
    let primary_clean = if input.rerank && config.rerank_enabled {
        clean_result_list(upstream.results.clone(), &mut dropped_leak, &mut dropped_spam)
    } else {
        upstream.results.clone()
    };
    let primary_clean_count = primary_clean.len();
    let mut sources: Vec<Vec<SearchResult>> = vec![primary_clean];
    let mut used_queries: Vec<String> = Vec::new();
    let mut failed_queries = 0usize;
    if !planned_queries.is_empty() {
        let planned_results = futures_util::future::join_all(planned_queries.iter().map(|planned_query| {
            let mut planned_input = input.clone();
            planned_input.query = planned_query.clone();
            planned_input.page = 0; planned_input.page_set = true; planned_input.fetch = None;
            async move { search_tinyfish(&state.client, &planned_input, tinyfish_key, &config.tinyfish_search_endpoint, config.search_timeout_ms).await }
        })).await;
        for (planned_query, result) in planned_queries.iter().zip(planned_results) {
            match result {
                Ok(planned_upstream) => {
                    used_queries.push(planned_query.clone());
                    sources.push(clean_result_list(planned_upstream.results, &mut dropped_leak, &mut dropped_spam));
                }
                Err(_) => { failed_queries += 1; }
            }
        }
    }
    let mut merged = merge_sources(&sources, 10);
    let merged_before_fallback = merged.len();
    let mut fallback_added = 0usize;
    let mut query_fallback: Option<Value> = None;
    if input.rerank && config.rerank_enabled && merged.len() < 3 {
        if let Some(clean_query) = cleaned_fallback_query(&input.query) {
            let mut fallback_input = input.clone();
            fallback_input.query = clean_query.clone();
            fallback_input.page = 0; fallback_input.page_set = true; fallback_input.fetch = None;
            if let Ok(fallback_upstream) = search_tinyfish(&state.client, &fallback_input, tinyfish_key, &config.tinyfish_search_endpoint, config.search_timeout_ms).await {
                sources.push(clean_result_list(fallback_upstream.results, &mut dropped_leak, &mut dropped_spam));
                merged = merge_sources(&sources, 10);
                fallback_added = merged.len().saturating_sub(merged_before_fallback);
                query_fallback = Some(json!({ "reason": "weak_primary_results", "added": fallback_added, "query_used": true }));
            }
        }
    }
    let query_plan = json!({
        "enabled": planner_enabled,
        "mode": config.planner_mode.as_str(),
        "reason": planner_receipt.reason,
        "model": planner_receipt.model,
        "latency_ms": planner_receipt.latency_ms,
        "cost_usd": planner_receipt.usage.estimated_cost_usd,
        "planned_queries": used_queries,
        "planned_failed": failed_queries,
        "sources": sources.len(),
        "primary_clean": primary_clean_count,
        "added_over_primary": merged.len().saturating_sub(primary_clean_count.min(merged.len())),
        "dropped_leak": dropped_leak,
        "dropped_spam": dropped_spam,
    });
    let filtered_results = merged;
    let prepared = prepare_results(&filtered_results);
    let single_source = prepared.len() == 1 && (input.answer == Some(true) || input.evidence == Some(true));
    let mut results = prepared.clone();
    let mut receipt: RankingReceipt;
    let mut ai: AiReceipt;
    let mut evidence: Vec<EvidenceQuote> = Vec::new();
    let mut answer = if prepared.is_empty() { SearchAnswer::InsufficientEvidence } else { SearchAnswer::Unavailable };
    let mut followup: Option<FollowupReceipt> = if wants_followup {
        Some(followup_receipt(if config.followup_mode == FollowupMode::Off { "off" } else if allow_followup { "unavailable" } else { "unsupported_request" }))
    } else { None };
    let mut enrichment_receipt = EnrichmentReceipt::disabled("rerank_disabled");
    let mut passage_scores: HashMap<String, f64> = HashMap::new();

    if !input.rerank {
        receipt = disabled_receipt("disabled_by_request", &config.decision_model);
        ai = ai_receipt("disabled_by_request");
    } else if !config.rerank_enabled {
        receipt = disabled_receipt("disabled_by_server", &config.decision_model);
        ai = ai_receipt("disabled_by_server");
    } else {
        let enrich_requested = config.enrich_mode != EnrichMode::Off && input.enrich.unwrap_or_else(|| {
            config.enrich_mode == EnrichMode::On || (profile != SearchProfile::Fast && input.page == 0 && input.fetch.is_none())
        });
        let settings = enrich_settings(profile, preset.as_ref());
        let mut enriched_map: HashMap<u32, EnrichedData> = HashMap::new();
        let mut rating_inputs = prepared.clone();
        let mut passage_candidates: Vec<PassageCandidate> = Vec::new();
        let mut rating_lookup: HashMap<(String, String, String), f64> = HashMap::new();

        if enrich_requested && !prepared.is_empty() {
            let enrich_started = Instant::now();
            let fetch_urls: Vec<String> = prepared.iter().filter(|r| {
                url::Url::parse(&r.url).map(|u| (u.scheme() == "http" || u.scheme() == "https")).unwrap_or(false)
            }).take(settings.count).map(|r| r.url.clone()).collect();
            let llms_candidates_all = crate::fetch::llms_candidates(&fetch_urls, 8);
            let purpose_text = input.purpose.clone().unwrap_or_default();
            // Race native per-URL fetches against chunked TinyFetch: collect the first
            // success per URL and stop at the fetch deadline instead of waiting for
            // every source to finish. A single 10-URL TinyFetch batch is all-or-nothing
            // under its outer timeout, so chunks of five keep partial results alive.
            let llms_cap_ms = settings.budget_ms.min(3600);
            let llms_future = tokio::time::timeout(Duration::from_millis(llms_cap_ms), probe_llms_tinyfish(&state.client, &fetch_urls, &input.query, input.purpose.as_deref().unwrap_or(""), tinyfish_key, &config.tinyfish_fetch_endpoint));
            let native_budget = settings.page_timeout_ms.min(6000);
            let mut native_stream: futures_util::stream::FuturesUnordered<_> = futures_util::stream::FuturesUnordered::new();
            for url in &fetch_urls {
                let url = url.clone();
                let query = input.query.clone();
                let purpose = purpose_text.clone();
                native_stream.push(async move {
                    let result = match tokio::time::timeout(Duration::from_millis(native_budget), crate::fetch::fetch_native_page(&url, &query, &purpose, 4000, native_budget)).await {
                        Ok(result) => result,
                        Err(_) => Err("timeout".to_string()),
                    };
                    (url, result)
                });
            }
            let tiny_client = state.client.clone();
            let tiny_key = tinyfish_key.to_string();
            let tiny_endpoint = config.tinyfish_fetch_endpoint.clone();
            let tiny_page_timeout = settings.page_timeout_ms;
            let tiny_outer = settings.budget_ms;
            let tiny_chunks: Vec<Vec<String>> = fetch_urls.chunks(5).map(|chunk| chunk.to_vec()).collect();
            let tiny_future = async move {
                let futs = tiny_chunks.into_iter().map(|urls| {
                    let client = tiny_client.clone();
                    let key = tiny_key.clone();
                    let endpoint = tiny_endpoint.clone();
                    async move { tinyfetch_markdown(&client, &urls, &key, &endpoint, tiny_page_timeout, tiny_outer).await }
                });
                let results = futures_util::future::join_all(futs).await;
                let mut merged = crate::tinyfish::FetchResponse::default();
                for result in results {
                    if let Ok(response) = result {
                        merged.results.extend(response.results);
                        merged.errors.extend(response.errors);
                    }
                }
                merged
            };
            let fetch_deadline_ms = settings.budget_ms;
            let total_urls = fetch_urls.len();
            let race_future = async move {
                use futures_util::StreamExt;
                tokio::pin!(tiny_future);
                let mut tiny_done = false;
                let mut tiny_response = crate::tinyfish::FetchResponse::default();
                let mut native_by_url: HashMap<String, ExtractedPage> = HashMap::new();
                let mut resolved: HashSet<String> = HashSet::new();
                let deadline = tokio::time::sleep(Duration::from_millis(fetch_deadline_ms));
                tokio::pin!(deadline);
                loop {
                    if resolved.len() >= total_urls || (tiny_done && native_stream.is_empty()) { break; }
                    tokio::select! {
                        biased;
                        _ = &mut deadline => break,
                        item = native_stream.next(), if !native_stream.is_empty() => {
                            if let Some((url, Ok(page))) = item {
                                resolved.insert(url.clone());
                                native_by_url.insert(url, page);
                            }
                        }
                        response = &mut tiny_future, if !tiny_done => {
                            tiny_done = true;
                            tiny_response = response;
                            for item in &tiny_response.results {
                                if let Some(url) = item.as_object().and_then(|obj| obj.get("url")).and_then(|v| v.as_str()) {
                                    resolved.insert(url.to_string());
                                }
                            }
                        }
                    }
                }
                (tiny_response, native_by_url)
            };
            let ((pages_response, native_by_url), llms_result) = tokio::join!(race_future, llms_future);
            let (candidate_urls, llms_docs) = llms_result.ok().unwrap_or_else(|| (llms_candidates_all.clone(), Vec::new()));
            let (raw_pages, _) = parse_tinyfetch_response(&pages_response);
            let raw_by_url: HashMap<String, crate::fetch::FetchedRaw> = raw_pages.into_iter().map(|p| (p.input_url.clone(), p)).collect();
            let llms_found_urls: Vec<String> = llms_docs.iter().map(|d| d.url.clone()).collect();
            let mut per_result_pages: HashMap<usize, ExtractedPage> = HashMap::new();
            let mut per_result_llms: HashMap<usize, Vec<LlmsDoc>> = HashMap::new();
            let mut native_fallback_pages = 0usize;
            for (index, result) in prepared.iter().enumerate().take(settings.count) {
                let tiny_page = raw_by_url.get(&result.url).and_then(|raw| extracted_from_tinyfetch(raw, &input.query, input.purpose.as_deref().unwrap_or(""), 4000));
                let native_page = native_by_url.get(&result.url);
                let use_native = match (&tiny_page, native_page) {
                    (Some(t), Some(n)) => crate::extract::page_richness(n) > crate::extract::page_richness(t),
                    (None, Some(_)) => true,
                    _ => false,
                };
                if use_native {
                    per_result_pages.insert(index, native_page.unwrap().clone());
                    native_fallback_pages += 1;
                } else if let Some(page) = tiny_page {
                    per_result_pages.insert(index, page);
                }
                let normalized = llms_candidates_for_url(&result.url).into_iter().map(|u| u.trim_end_matches('/').to_ascii_lowercase()).collect::<HashSet<_>>();
                let matched: Vec<LlmsDoc> = llms_docs.iter().filter(|d| normalized.contains(&d.url.trim_end_matches('/').to_ascii_lowercase())).cloned().collect();
                if !matched.is_empty() { per_result_llms.insert(index, matched); }
            }
            let pages_ok = per_result_pages.len();
            // Build preliminary snippets and lexical passage candidates before D1.3 rating.
            let mut all_page_samples: Vec<(usize, Passage)> = Vec::new();
            let mut all_llms_samples: Vec<(usize, Passage)> = Vec::new();
            let mut unique_samples: HashMap<(String, String, String), (String, usize, Passage)> = HashMap::new();
            for (index, result) in prepared.iter().enumerate() {
                let page = per_result_pages.get(&index);
                let llms_list = per_result_llms.get(&index);
                let mut page_passages: Vec<Passage> = page.map(|p| p.passages.clone()).unwrap_or_default();
                let mut llms_passages: Vec<Passage> = Vec::new();
                if let Some(list) = llms_list {
                    for doc in list {
                        for p in doc.passages.iter().take(2) { llms_passages.push(p.clone()); }
                    }
                }
                if page_passages.is_empty() && llms_passages.is_empty() { continue; }
                let mut prelim: Vec<Passage> = Vec::new();
                if !page_passages.is_empty() {
                    all_page_samples.extend(page_passages.iter().take(3).cloned().map(|p| (index, p)));
                    prelim.extend(page_passages.iter().take(3).cloned());
                }
                if let Some(best_llms) = llms_passages.iter().max_by(|a, b| a.score.partial_cmp(&b.score).unwrap_or(std::cmp::Ordering::Equal)) {
                    all_llms_samples.push((index, best_llms.clone()));
                    if page_passages.is_empty() || best_llms.score.unwrap_or(0.0) >= 0.35 { prelim.push(best_llms.clone()); }
                }
                let prelim_snippet = best_passage_text(&prelim, 640);
                if let Some(slot) = rating_inputs.get_mut(index) {
                    if let Some(orig) = &slot.snippet { slot.native_snippet = Some(orig.clone()); }
                    if !prelim_snippet.is_empty() { slot.snippet = Some(prelim_snippet); }
                }
                for p in page_passages.iter().take(3) {
                    let key = ("page".to_string(), result.url.clone(), p.text.clone());
                    unique_samples.entry(key).or_insert_with(|| (format!("res-{index}"), index, p.clone()));
                }
                for p in llms_passages.iter().take(1) {
                    let doc_url = p.url.clone().unwrap_or_else(|| result.url.clone());
                    let key = ("llms_txt".to_string(), doc_url, p.text.clone());
                    unique_samples.entry(key).or_insert_with(|| (format!("res-{index}"), index, p.clone()));
                }
                page_passages.clear(); llms_passages.clear();
            }
            // Choose up to four page samples and four llms samples for D1.3 rating, prioritized by lexical relevance.
            let mut page_ranked: Vec<(usize, Passage)> = all_page_samples;
            page_ranked.sort_by(|a, b| b.1.score.unwrap_or(0.0).partial_cmp(&a.1.score.unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal));
            let mut llms_ranked: Vec<(usize, Passage)> = all_llms_samples;
            llms_ranked.sort_by(|a, b| b.1.score.unwrap_or(0.0).partial_cmp(&a.1.score.unwrap_or(0.0)).unwrap_or(std::cmp::Ordering::Equal));
            let mut chosen_keys: Vec<(String, String, String)> = Vec::new();
            let mut sample_meta: Vec<(String, usize, String, String, String)> = Vec::new();
            let mut page_per_result: HashMap<usize, usize> = HashMap::new();
            let mut page_chosen = 0usize;
            for (index, passage) in page_ranked.iter() {
                if page_chosen >= 4 { break; }
                if page_per_result.get(index).copied().unwrap_or(0) >= 2 { continue; }
                let url = prepared.get(*index).map(|r| r.url.clone()).unwrap_or_default();
                let key = ("page".to_string(), url.clone(), passage.text.clone());
                if chosen_keys.contains(&key) { continue; }
                page_per_result.insert(*index, page_per_result.get(index).copied().unwrap_or(0) + 1);
                page_chosen += 1;
                chosen_keys.push(key.clone());
                sample_meta.push((key.0, *index, key.1, key.2, "page".into()));
            }
            for (index, passage) in llms_ranked.iter().take(4) {
                let url = passage.url.clone().unwrap_or_else(|| prepared.get(*index).map(|r| r.url.clone()).unwrap_or_default());
                let key = ("llms_txt".to_string(), url.clone(), passage.text.clone());
                if chosen_keys.contains(&key) { continue; }
                chosen_keys.push(key.clone());
                sample_meta.push((key.0, *index, key.1, key.2, "llms_txt".into()));
            }
            for (i, (source, index, doc_url, text, _)) in sample_meta.iter().enumerate() {
                let id = format!("p{}", i + 1);
                let result_position = prepared.get(*index).map(|r| r.original_position.unwrap_or((*index + 1) as u32)).unwrap_or((*index + 1) as u32);
                passage_candidates.push(PassageCandidate { id, result_index: *index, result_position, source: source.clone(), text: text.clone() });
                rating_lookup.insert((source.clone(), doc_url.clone(), text.clone()), i as f64);
            }
            // Build lookup for unique samples by id order.
            let mut sample_rating_keys: Vec<(String, (String, String, String))> = sample_meta.iter().map(|(source, _, doc_url, text, _)| (String::new(), (source.clone(), doc_url.clone(), text.clone()))).collect();
            for (i, entry) in sample_rating_keys.iter_mut().enumerate() { entry.0 = format!("p{}", i + 1); }
            rating_lookup.clear();
            for (id, key) in &sample_rating_keys { rating_lookup.insert(key.clone(), -1.0); let _ = id; }
            // Run D1.3 with enriched snippets + passage questions.
            let outcome = rerank_results(&state.client, &config.decision_endpoint, state.keys.decision.as_deref(), config.decision_timeout_ms, &input.query, input.purpose.as_deref(), &rating_inputs, &passage_candidates, &config.decision_model).await;
            passage_scores = outcome.passage_scores.clone();
            receipt = outcome.receipt.clone();
            results = outcome.results.clone();
            // Map D1.3 passage scores back by key.
            let mut rating_by_key: HashMap<(String, String, String), f64> = HashMap::new();
            for (id, key) in &sample_rating_keys {
                if let Some(score) = passage_scores.get(id) { rating_by_key.insert(key.clone(), *score); }
            }
            // Build final enrichment data for each page/llms result.
            for (index, result) in prepared.iter().enumerate() {
                let page = per_result_pages.get(&index);
                let llms_list = per_result_llms.get(&index);
                if page.is_none() && llms_list.is_none() { continue; }
                let mut page_passages: Vec<Passage> = page.map(|p| p.passages.clone()).unwrap_or_default();
                for p in page_passages.iter_mut() {
                    let key = ("page".to_string(), result.url.clone(), p.text.clone());
                    if let Some(score) = rating_by_key.get(&key) { p.d1_relevance = Some((score * 100.0).round() / 100.0); }
                    p.url = Some(result.url.clone());
                }
                let mut llms_passages: Vec<Passage> = Vec::new();
                let mut best_doc: Option<LlmsDoc> = None;
                if let Some(list) = llms_list {
                    let mut best_score = -1.0_f64;
                    for doc in list {
                        let mut doc_passages: Vec<Passage> = doc.passages.clone();
                        for p in doc_passages.iter_mut() {
                            let key = ("llms_txt".to_string(), doc.url.clone(), p.text.clone());
                            if let Some(score) = rating_by_key.get(&key) { p.d1_relevance = Some((score * 100.0).round() / 100.0); }
                            p.url = Some(doc.url.clone());
                            llms_passages.push(p.clone());
                        }
                        let doc_score = doc_passages.iter().filter_map(|p| p.d1_relevance).fold(-1.0_f64, f64::max).max(doc.title.chars().count() as f64 * 0.0);
                        if doc_score > best_score { best_score = doc_score; best_doc = Some(doc.clone()); }
                    }
                }
                let mut combined: Vec<Passage> = Vec::new();
                let mut seen_text: HashSet<String> = HashSet::new();
                let mut ranked = page_passages.clone();
                ranked.sort_by(|a, b| {
                    let a_eff = a.d1_relevance.unwrap_or(a.score.unwrap_or(0.0) * 2.5);
                    let b_eff = b.d1_relevance.unwrap_or(b.score.unwrap_or(0.0) * 2.5);
                    b_eff.partial_cmp(&a_eff).unwrap_or(std::cmp::Ordering::Equal)
                });
                for p in ranked.into_iter().take(3) {
                    if seen_text.insert(p.text.clone()) { combined.push(p); }
                }
                let mut llms_ranked = llms_passages.clone();
                llms_ranked.sort_by(|a, b| {
                    let a_eff = a.d1_relevance.unwrap_or(a.score.unwrap_or(0.0) * 2.5);
                    let b_eff = b.d1_relevance.unwrap_or(b.score.unwrap_or(0.0) * 2.5);
                    b_eff.partial_cmp(&a_eff).unwrap_or(std::cmp::Ordering::Equal)
                });
                let best_llms_passage = llms_ranked.iter().max_by(|a, b| {
                    let a_eff = a.d1_relevance.unwrap_or(a.score.unwrap_or(0.0) * 2.5);
                    let b_eff = b.d1_relevance.unwrap_or(b.score.unwrap_or(0.0) * 2.5);
                    a_eff.partial_cmp(&b_eff).unwrap_or(std::cmp::Ordering::Equal)
                }).cloned();
                let llms_relevant = best_llms_passage.as_ref().map(|p| p.d1_relevance.map(|d| d >= 1.5).unwrap_or_else(|| p.score.unwrap_or(0.0) >= 0.35)).unwrap_or(false);
                let mut snippet_passages: Vec<Passage> = combined.clone();
                if let Some(best) = &best_llms_passage {
                    if llms_relevant || combined.is_empty() {
                        if seen_text.insert(best.text.clone()) { snippet_passages.push(best.clone()); }
                    }
                    if llms_relevant || combined.is_empty() {
                        if seen_text.insert(best.text.clone()) { combined.push(best.clone()); }
                    }
                }
                for p in llms_ranked.into_iter().take(2) {
                    if combined.len() < 4 && seen_text.insert(p.text.clone()) { combined.push(p); }
                }
                let final_snippet = best_passage_text(&snippet_passages, 680);
                let llms_result = best_doc.as_ref().map(|doc| ResultLlms {
                    url: doc.url.clone(),
                    title: doc.title.clone(),
                    passages: {
                        let mut ps: Vec<Passage> = llms_passages.clone();
                        ps.sort_by(|a, b| b.d1_relevance.unwrap_or(b.score.unwrap_or(0.0) * 2.5).partial_cmp(&a.d1_relevance.unwrap_or(a.score.unwrap_or(0.0) * 2.5)).unwrap_or(std::cmp::Ordering::Equal));
                        ps.into_iter().take(2).map(|p| p.text).collect()
                    },
                    d1_relevance: llms_passages.iter().filter_map(|p| p.d1_relevance).fold(None, |acc: Option<f64>, s| Some(acc.map(|a| a.max(s)).unwrap_or(s))),
                });
                let title = page.map(|p| p.title.clone()).filter(|t| !t.is_empty()).unwrap_or_else(|| result.title.clone());
                let attachment = build_attachment(&title, &result.url, &combined, llms_result.as_ref());
                let snippet_out = if final_snippet.is_empty() { result.snippet.clone().unwrap_or_default() } else { final_snippet };
                let enrichment_label = match (page.is_some(), llms_result.is_some()) {
                    (true, true) => "page+llms",
                    (true, false) => "page",
                    (false, true) => "llms",
                    _ => "none",
                }.to_string();
                enriched_map.insert(result.original_position.unwrap_or((index + 1) as u32), EnrichedData {
                    snippet: snippet_out, passages: combined, attachment, llms_txt: llms_result, enrichment: enrichment_label, page_ok: page.is_some(),
                });
            }
            let llms_urls = llms_found_urls;
            enrichment_receipt = EnrichmentReceipt {
                enabled: true,
                reason: None,
                pages_requested: fetch_urls.len(),
                pages_ok,
                native_fallback_pages,
                llms_candidates: candidate_urls.len(),
                llms_found: llms_urls.len(),
                llms_urls,
                passages_rated: passage_scores.len(),
                latency_ms: enrich_started.elapsed().as_millis() as u64,
                budget_ms: settings.budget_ms,
            };
            apply_enrichment(&mut results, &enriched_map);
        } else {
            let outcome = rerank_results(&state.client, &config.decision_endpoint, state.keys.decision.as_deref(), config.decision_timeout_ms, &input.query, input.purpose.as_deref(), &prepared, &[], &config.decision_model).await;
            passage_scores = outcome.passage_scores.clone();
            receipt = outcome.receipt;
            results = outcome.results;
            enrichment_receipt = EnrichmentReceipt::disabled(if enrich_requested { "no_results" } else { "profile_or_request" });
        }

        if single_source {
            // Keep the single source unchanged; the AI refiner may still produce an evidence quote or brief.
        }
        let mut suggestion: Option<Suggestion> = None;
        if let Some(p) = preset.as_ref().filter(|_| config.ai_enabled) {
            if receipt.applied || single_source {
                let settings = AiSettings {
                    reasoning: input.reasoning.unwrap_or(p.reasoning),
                    context_chars: input.context_chars.unwrap_or(p.context_chars),
                    max_candidates: p.max_candidates,
                    max_output_tokens: p.max_output_tokens,
                    timeout_ms: config.ai_timeout_ms.map(|cap| cap.min(p.timeout_ms)).unwrap_or(p.timeout_ms),
                    enrich_count: p.enrich_count,
                    page_timeout_ms: p.page_timeout_ms,
                    enrich_budget_ms: p.enrich_budget_ms,
                };
                let plan = state.ai.suggest(AiInput {
                    results: results.clone(), query: input.query.clone(), purpose: input.purpose.clone(), settings,
                    allow_followup: allow_followup && !single_source,
                    allow_evidence: input.evidence.unwrap_or(false),
                    allow_answer: input.answer.unwrap_or(false),
                }).await;
                if single_source {
                    ai = plan.receipt.clone();
                } else {
                    let applied = apply_ai(RerankOutcome { results: results.clone(), receipt: receipt.clone(), passage_scores: passage_scores.clone() }, plan.clone());
                    results = applied.0;
                    ai = applied.1;
                }
                suggestion = Some(plan);
            } else {
                ai = ai_receipt("liquid_unavailable");
            }
        } else {
            ai = ai_receipt(if !config.ai_enabled { "disabled_by_server" } else { "disabled_by_request" });
        }
        if let Some(plan) = &suggestion {
            if allow_followup && !single_source {
                let (expanded, follow_receipt) = follow_up(FollowupOptions {
                    input: &input, first: &results, ranking: &receipt, rewrite: plan.followup.as_deref(),
                    tinyfish_key, decision_key: state.keys.decision.as_deref(),
                    tinyfish_endpoint: &config.tinyfish_search_endpoint, decision_endpoint: &config.decision_endpoint,
                    decision_timeout_ms: config.decision_timeout_ms, decision_model: &config.decision_model, client: &state.client, active: &state.followup_active,
                }).await;
                results = expanded;
                followup = Some(follow_receipt);
            }
            if input.evidence.unwrap_or(false) { evidence = snippet_evidence(&results, &plan.quotes); }
            if input.answer.unwrap_or(false) && (receipt.applied || single_source) { answer = snippet_answer(&results, plan); }
        }
    }
    let mut answer_check_receipt: Option<crate::answer_check::AnswerCheckReceipt> = None;
    if input.verify_answer == Some(true) {
        if let SearchAnswer::Ready { .. } = &answer {
            let target = match &input.purpose { Some(p) => format!("Query: {}\nPurpose: {p}", input.query), None => input.query.clone() };
            let (checked, check_receipt) = state.answer_checker.check(&answer, &target, state.keys.decision.as_deref(), &config.decision_endpoint, &config.decision_model, config.decision_timeout_ms).await;
            answer = checked;
            answer_check_receipt = Some(check_receipt);
        }
    }
    let base = serde_json::to_value(&receipt).unwrap_or_else(|_| json!({}));
    let mut ranking_obj = base.as_object().cloned().unwrap_or_default();
    ranking_obj.insert("profile".into(), Value::String(profile.as_str().into()));
    ranking_obj.insert("ai".into(), serde_json::to_value(&ai).unwrap_or_else(|_| json!({})));
    if let Some(f) = &followup { ranking_obj.insert("followup".into(), serde_json::to_value(f).unwrap_or_else(|_| json!({}))); }
    ranking_obj.insert("enrichment".into(), serde_json::to_value(&enrichment_receipt).unwrap_or_else(|_| json!({})));
    ranking_obj.insert("query_plan".into(), query_plan.clone());
    if let Some(fallback) = &query_fallback { ranking_obj.insert("query_fallback".into(), fallback.clone()); }
    let mut body = Map::new();
    body.insert("query".into(), Value::String(upstream.query));
    body.insert("results".into(), serde_json::to_value(&results).unwrap_or_else(|_| json!([])));
    body.insert("total_results".into(), Value::from(upstream.total_results));
    body.insert("page".into(), Value::from(upstream.page));
    body.insert("ranking".into(), Value::Object(ranking_obj));
    if input.evidence.unwrap_or(false) { body.insert("evidence".into(), serde_json::to_value(&evidence).unwrap_or_else(|_| json!([]))); }
    if input.answer.unwrap_or(false) { body.insert("answer".into(), serde_json::to_value(&answer).unwrap_or_else(|_| json!({"status":"unavailable"}))); }
    if let Some(check) = answer_check_receipt { body.insert("answer_check".into(), serde_json::to_value(&check).unwrap_or_else(|_| json!({}))); }
    let attachments = merged_attachment_markdown(&results);
    if !attachments.is_empty() { body.insert("attachments".into(), Value::Array(attachments)); }
    Ok(Value::Object(body))
}
#[cfg(test)]
mod tests {
    use super::*;

    fn result(url: &str) -> SearchResult {
        SearchResult { title: "Title".into(), url: url.into(), snippet: Some("snippet".into()), ..Default::default() }
    }

    #[test]
    fn filters_leaks_and_query_echo_spam() {
        let mut leak = 0usize;
        let mut spam = 0usize;
        let list = clean_result_list(vec![
            result("https://huggingface.co/datasets/x/browsecomp"),
            result("https://www.wordplays.com/crossword-solver/a-question-slug"),
            result("https://www.etsy.com/market/french_author_failed_university"),
            result("https://example.org/real-page"),
        ], &mut leak, &mut spam);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].url, "https://example.org/real-page");
        assert_eq!(leak, 1);
        assert_eq!(spam, 2);
    }

    #[test]
    fn planner_gate_fires_for_short_queries_in_auto_only() {
        assert!(planner_should_fire(4, false, PlannerMode::Auto));
        assert!(planner_should_fire(8, false, PlannerMode::Auto));
        assert!(!planner_should_fire(9, false, PlannerMode::Auto));
        assert!(!planner_should_fire(4, true, PlannerMode::Auto));
        assert!(planner_should_fire(20, false, PlannerMode::On));
        assert!(!planner_should_fire(2, false, PlannerMode::Off));
    }
    #[test]
    fn merge_reserves_primary_and_adds_planned_results() {
        let primary: Vec<SearchResult> = (0..10).map(|i| result(&format!("https://primary.example/{i}"))).collect();
        let planned_one = vec![result("https://planned-a.example/0"), result("https://planned-a.example/1")];
        let planned_two = vec![result("https://planned-b.example/0"), result("https://planned-b.example/1")];
        let merged = merge_sources(&[primary, planned_one, planned_two], 10);
        assert_eq!(merged.len(), 10);
        assert_eq!(merged[0].url, "https://primary.example/0");
        assert_eq!(merged[5].url, "https://primary.example/5");
        assert_eq!(merged[6].url, "https://planned-a.example/0");
        assert_eq!(merged[7].url, "https://planned-b.example/0");
        assert_eq!(merged[8].url, "https://planned-a.example/1");
        assert_eq!(merged[9].url, "https://planned-b.example/1");
    }
}
