use std::collections::HashSet;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use serde::{Deserialize, Serialize};
use crate::config::{FollowupMode, MAX_RERANK_RESULTS};
use crate::rerank::{rerank_results, PassageCandidate, RankingReceipt};
use crate::tinyfish::{search_tinyfish, SearchResult};
use crate::search::{is_leak_result, is_spam_result};
use crate::validate::SearchInput;

const MAX_NEW_RESULTS: usize = 3;
const MAX_FOLLOWUP_MS: u64 = 2800;
const MAX_ACTIVE: usize = 4;
const FOLLOWUP_POLICY: &str = "facet-v1";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FollowupReceipt {
    pub policy: String,
    pub reason: String,
    pub attempted: bool,
    pub added: usize,
    pub latency_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub decision_cost_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub novel_candidates: Option<usize>,
}

pub fn followup_receipt(reason: &str) -> FollowupReceipt {
    FollowupReceipt { policy: FOLLOWUP_POLICY.into(), reason: reason.into(), attempted: false, added: 0, latency_ms: 0, query: None, decision_cost_usd: None, novel_candidates: None }
}

pub fn supports_followup(input: &SearchInput) -> bool {
    input.rerank && input.page == 0 && input.fetch.is_none()
}

fn terms(text: &str) -> Vec<String> {
    let stop: HashSet<&str> = "about an and are by did does find for from how in is it of on or that the this to was were what when where which who with".split(' ').collect();
    text.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty() && !stop.contains(*w)).map(str::to_string).collect()
}

fn valid_rewrite(rewrite: &str, input: &SearchInput) -> Option<String> {
    if rewrite.chars().any(|c| c.is_control()) { return None; }
    let query = rewrite.split_whitespace().collect::<Vec<_>>().join(" ");
    let len = query.chars().count();
    if !(5..=200).contains(&len) { return None; }
    let lower = query.to_ascii_lowercase();
    if lower.contains("http://") || lower.contains("https://") || lower.contains("://") || lower.contains("www.") || lower.contains("site:") || lower.contains("inurl:") || lower.contains("intitle:") || lower.contains("filetype:") || lower.contains("link:") || lower.contains("cache:") {
        return None;
    }
    let original = terms(&input.query);
    let rewritten = terms(&query);
    if rewritten.is_empty() { return None; }
    let same_terms = |a: &[String], b: &[String]| {
        let mut sa: Vec<&str> = a.iter().map(String::as_str).collect(); sa.sort(); sa.dedup();
        let mut sb: Vec<&str> = b.iter().map(String::as_str).collect(); sb.sort(); sb.dedup();
        sa == sb
    };
    if same_terms(&original, &rewritten) { return None; }
    let original_set: HashSet<&str> = original.iter().map(String::as_str).collect();
    let overlap: HashSet<&str> = rewritten.iter().map(String::as_str).filter(|w| original_set.contains(*w)).collect();
    let needed = original_set.len().min(2).max(1);
    if overlap.len() < needed { return None; }
    Some(query)
}

fn source_key(raw: &str) -> Option<String> {
    let mut url = url::Url::parse(raw).ok()?;
    if url.scheme() != "http" && url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() { return None; }
    let keep: Vec<(String, String)> = url.query_pairs().filter(|(k, _)| !k.to_ascii_lowercase().starts_with("utm_") && !matches!(k.to_ascii_lowercase().as_str(), "fbclid" | "gclid")).map(|(k, v)| (k.to_string(), v.to_string())).collect();
    url.query_pairs_mut().clear().extend_pairs(keep);
    let host = url.host_str()?.trim_start_matches("www.").to_string();
    let path = url.path().trim_end_matches('/').to_string();
    let query = url.query().map(|q| format!("?{q}")).unwrap_or_default();
    Some(format!("{host}{path}{query}"))
}

fn attempted_receipt(reason: &str, query: &str, latency_ms: u64, cost: Option<f64>) -> FollowupReceipt {
    FollowupReceipt { policy: FOLLOWUP_POLICY.into(), reason: reason.into(), attempted: true, added: 0, latency_ms, query: Some(query.to_string()), decision_cost_usd: cost, novel_candidates: None }
}

fn select_novel(rows: Vec<SearchResult>, seen: &mut HashSet<String>) -> Vec<SearchResult> {
    let mut novel: Vec<SearchResult> = Vec::new();
    for (index, mut row) in rows.into_iter().enumerate() {
        if is_leak_result(&row) || is_spam_result(&row) { continue; }
        let Some(key) = source_key(&row.url) else { continue; };
        if !seen.insert(key) { continue; }
        row.original_position = None;
        row.followup_position = Some((index + 1) as u32);
        novel.push(row);
        if novel.len() >= 5 { break; }
    }
    novel
}

pub struct FollowupOptions<'a> {
    pub input: &'a SearchInput,
    pub first: &'a [SearchResult],
    pub ranking: &'a RankingReceipt,
    pub rewrite: Option<&'a str>,
    pub tinyfish_key: &'a str,
    pub decision_key: Option<&'a str>,
    pub tinyfish_endpoint: &'a str,
    pub decision_endpoint: &'a str,
    pub decision_timeout_ms: u64,
    pub decision_model: &'a str,
    pub client: &'a reqwest::Client,
    pub active: &'a Arc<AtomicUsize>,
}

pub async fn follow_up(options: FollowupOptions<'_>) -> (Vec<SearchResult>, FollowupReceipt) {
    let keep = |receipt: FollowupReceipt| (options.first.to_vec(), receipt);
    if options.ranking.reason == "off" { return keep(followup_receipt("off")); }
    if !options.ranking.applied || options.decision_key.is_none() { return keep(followup_receipt("unavailable")); }
    let relevant: Vec<f64> = options.ranking.scores.as_ref().map(|s| s.iter().map(|x| x.relevance).collect()).unwrap_or_default();
    if relevant.iter().any(|s| *s >= 2.75) && relevant.iter().filter(|s| **s >= 2.4).count() >= 2 {
        return keep(followup_receipt("sufficient_evidence"));
    }
    let Some(rewrite) = options.rewrite else { return keep(followup_receipt("no_plan")); };
    let Some(query) = valid_rewrite(rewrite, options.input) else { return keep(followup_receipt("invalid_plan")); };
    if options.active.load(Ordering::SeqCst) >= MAX_ACTIVE { return keep(followup_receipt("busy")); }
    options.active.fetch_add(1, Ordering::SeqCst);
    let started = std::time::Instant::now();
    let make_receipt = |reason: &str, cost: Option<f64>| attempted_receipt(reason, &query, started.elapsed().as_millis() as u64, cost);
    let mut follow_input = options.input.clone();
    follow_input.query = query.clone();
    follow_input.page = 0; follow_input.page_set = true; follow_input.fetch = None;
    let result = tokio::time::timeout(Duration::from_millis(MAX_FOLLOWUP_MS), async {
        let response = search_tinyfish(options.client, &follow_input, options.tinyfish_key, options.tinyfish_endpoint, MAX_FOLLOWUP_MS).await.ok()?;
        let mut seen: HashSet<String> = options.first.iter().filter_map(|r| source_key(&r.url)).collect();
        let novel = select_novel(response.results, &mut seen);
        if novel.is_empty() { return Some((Vec::new(), make_receipt("no_new_results", None), None::<f64>)); }
        let initial_head_len = options.first.len().min(MAX_RERANK_RESULTS.saturating_sub(novel.len()));
        let mut combined: Vec<SearchResult> = options.first[..initial_head_len].to_vec();
        combined.extend(novel.clone());
        let purpose = [options.input.purpose.clone(), Some("Find credible evidence for the original search. It is useful if a page provides a concrete data point, primary record, or reference needed for one part of the question; it need not give the entire final answer.".into())].into_iter().flatten().collect::<Vec<_>>().join(" ");
        let timeout = options.decision_timeout_ms.min(MAX_FOLLOWUP_MS);
        let compared = rerank_results(options.client, options.decision_endpoint, options.decision_key, timeout, &options.input.query, Some(&purpose), &combined, &[], options.decision_model).await;
        let cost = compared.receipt.usage.cost;
        if !compared.receipt.applied {
            return Some((Vec::new(), make_receipt("ranking_unavailable", cost), None));
        }
        let mut insertions: Vec<(usize, SearchResult)> = Vec::new();
        let mut passed_originals = 0usize;
        for score in compared.receipt.scores.as_ref()? {
            let index = (score.original_position as usize).saturating_sub(1);
            if index < initial_head_len { passed_originals += 1; }
            else if score.relevance >= 1.85 && score.authority >= 1.35 && passed_originals < 7 && insertions.len() < MAX_NEW_RESULTS {
                if let Some(result) = novel.get(index - initial_head_len) {
                    insertions.push((passed_originals, result.clone()));
                }
            }
        }
        if insertions.is_empty() {
            let mut r = make_receipt("no_useful_results", cost);
            r.novel_candidates = Some(novel.len());
            return Some((Vec::new(), r, None));
        }
        let mut results = options.first.to_vec();
        for (i, (at, result)) in insertions.iter().enumerate() { results.insert((at + i).min(results.len()), result.clone()); }
        let limit = options.first.len().max(10);
        results.truncate(limit);
        for (i, result) in results.iter_mut().enumerate() { result.position = (i + 1) as u32; }
        let added = results.iter().filter(|r| r.followup_position.is_some()).count();
        let mut receipt = make_receipt("added", cost);
        receipt.added = added;
        receipt.novel_candidates = Some(novel.len());
        Some((results, receipt, None))
    }).await;
    options.active.fetch_sub(1, Ordering::SeqCst);
    match result {
        Ok(Some((results, receipt, _))) => (if results.is_empty() { options.first.to_vec() } else { results }, receipt),
        Ok(None) => keep(make_receipt("upstream_error", None)),
        Err(_) => keep(make_receipt("timeout", None)),
    }
}

#[cfg(test)]
mod followup_tests {
    use super::*;

    fn row(url: &str) -> SearchResult {
        SearchResult { url: url.into(), title: "t".into(), ..Default::default() }
    }

    #[test]
    fn select_novel_skips_leak_spam_and_seen() {
        let mut seen: HashSet<String> = [source_key("https://example.com/seen").unwrap()].into_iter().collect();
        let rows = vec![
            row("https://huggingface.co/datasets/foo/browsecomp-test"),
            row("https://www.etsy.com/market/widgets"),
            row("https://example.com/seen"),
            row("https://example.com/fresh"),
            row("https://example.org/other"),
        ];
        let novel = select_novel(rows, &mut seen);
        let urls: Vec<&str> = novel.iter().map(|r| r.url.as_str()).collect();
        assert_eq!(urls, vec!["https://example.com/fresh", "https://example.org/other"]);
        assert_eq!(novel[0].followup_position, Some(4));
        assert_eq!(novel[1].followup_position, Some(5));
    }

    #[test]
    fn attempted_receipt_marks_attempt_with_query_and_latency() {
        let receipt = attempted_receipt("no_new_results", "followup query", 1234, Some(0.001));
        assert!(receipt.attempted);
        assert_eq!(receipt.reason, "no_new_results");
        assert_eq!(receipt.query.as_deref(), Some("followup query"));
        assert_eq!(receipt.latency_ms, 1234);
        assert!(!followup_receipt("no_plan").attempted);
    }
}
