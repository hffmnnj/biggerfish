mod answer_check;
mod config;
mod error;
mod extract;
mod extract_service;
mod fetch;
mod followup;
mod keys;
mod ai;
mod presets;
mod rerank;
mod search;
mod tinyfish;
mod validate;

use std::collections::HashMap;
use tokio::sync::Semaphore;
use std::sync::Arc;
use axum::body::to_bytes;
use axum::extract::{Request, State};
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Router;
use serde_json::{json, Map, Value};
use crate::answer_check::AnswerChecker;
use crate::config::{load_config, AUTHORITY_WEIGHT, RELEVANCE_WEIGHT, RERANK_RUBRIC};
use crate::error::ApiError;
use crate::extract_service::handle_extract;
use crate::keys::load_keys;
use crate::ai::AiClient;
use crate::search::{handle_search, AppState, SERVICE_VERSION};
use crate::tinyfish::fetch_tinyfish;
use crate::validate::{parse_extract_input, parse_fetch_input, parse_search_input, query_params_to_map};

fn json_response(body: Value, status: StatusCode) -> Response {
    let mut response = (status, body.to_string()).into_response();
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json; charset=utf-8"));
    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response.headers_mut().insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    response
}

const UI_HTML: &str = include_str!("ui.html");

fn ui_response(method: &Method) -> Response {
    let mut response = if *method == Method::HEAD {
        StatusCode::OK.into_response()
    } else {
        (StatusCode::OK, UI_HTML).into_response()
    };
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("text/html; charset=utf-8"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"));
    response
}

fn parse_env() -> HashMap<String, String> {
    std::env::vars().collect()
}

async fn read_body(request: Request, limit: usize) -> Result<Vec<u8>, ApiError> {
    let (parts, body) = request.into_parts();
    if let Some(value) = parts.headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()) {
        if let Ok(length) = value.trim().parse::<usize>() {
            if length > limit { return Err(ApiError::new(413, "payload_too_large", "Request body is too large")); }
        }
    }
    let bytes = to_bytes(body, limit + 1).await.map_err(|_| ApiError::invalid("invalid_request", "Could not read request body"))?;
    if bytes.len() > limit { return Err(ApiError::new(413, "payload_too_large", "Request body is too large")); }
    Ok(bytes.to_vec())
}

fn parse_json_body(bytes: &[u8]) -> Result<Value, ApiError> {
    if bytes.iter().all(|b| b.is_ascii_whitespace()) { return Err(ApiError::invalid("invalid_json", "Request body must be JSON")); }
    serde_json::from_slice(bytes).map_err(|_| ApiError::invalid("invalid_json", "Request body must be valid JSON"))
}

fn parse_query_map(query: Option<&str>) -> Result<Map<String, Value>, ApiError> {
    let mut map: HashMap<String, String> = HashMap::new();
    if let Some(query) = query {
        for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
            map.insert(key.into_owned(), value.into_owned());
        }
    }
    query_params_to_map(&map)
}

async fn health(state: &AppState) -> Response {
    let ok = state.keys.tinyfish.is_some();
    let body = json!({
        "ok": ok,
        "service": "biggerfish",
        "version": SERVICE_VERSION,
        "runtime": "rust",
        "model": state.config.decision_model,
        "rubric": RERANK_RUBRIC,
        "weights": { "relevance": RELEVANCE_WEIGHT, "authority": AUTHORITY_WEIGHT },
        "rerank_enabled": state.config.rerank_enabled,
        "rerank_available": state.config.rerank_enabled && state.keys.decision.is_some(),
        "followup_mode": match state.config.followup_mode { crate::config::FollowupMode::Off => "off", crate::config::FollowupMode::OptIn => "opt-in", crate::config::FollowupMode::On => "on" },
        "enrich_mode": match state.config.enrich_mode { crate::config::EnrichMode::Off => "off", crate::config::EnrichMode::Auto => "auto", crate::config::EnrichMode::On => "on" },
        "query_planner": state.config.planner_mode.as_str(),
        "search_profile": state.config.search_profile.as_str(),
        "ai": {
            "model": state.config.ai_model,
            "protocol": state.config.ai_protocol.as_str(),
            "configured": state.config.rerank_enabled && state.config.ai_enabled && state.config.ai_model.is_some(),
            "enabled": state.config.ai_enabled,
            "key": if state.keys.ai.is_some() { "loaded" } else { "missing" },
            "timeout_cap_ms": state.config.ai_timeout_ms,
        },
        "decision": {
            "model": state.config.decision_model,
            "configured": state.keys.decision.is_some(),
        },
        "tinyfish_key": if state.keys.tinyfish.is_some() { "loaded" } else { "missing" },
        "tinyfish_key_source": state.keys.tinyfish_source,
        "ai_key": if state.keys.ai.is_some() { "loaded" } else { "missing" },
        "ai_key_source": state.keys.ai_source,
        "decision_key": if state.keys.decision.is_some() { "loaded" } else { "missing" },
        "decision_key_source": state.keys.decision_source,
    });
    json_response(body, if ok { StatusCode::OK } else { StatusCode::SERVICE_UNAVAILABLE })
}

async fn dispatch(State(state): State<Arc<AppState>>, request: Request) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    let query = request.uri().query().map(str::to_string);
    let result: Result<Response, ApiError> = async {
        match path.as_str() {
            "/health" => {
                if method != Method::GET && method != Method::HEAD {
                    let mut response = ApiError::new(405, "method_not_allowed", "Use GET /health").into_response();
                    response.headers_mut().insert(header::ALLOW, HeaderValue::from_static("GET, HEAD"));
                    return Ok(response);
                }
                Ok(health(&state).await)
            }
            "/" => {
                if method != Method::GET && method != Method::HEAD {
                    let mut response = ApiError::new(405, "method_not_allowed", "Use GET /").into_response();
                    response.headers_mut().insert(header::ALLOW, HeaderValue::from_static("GET, HEAD"));
                    return Ok(response);
                }
                Ok(json_response(json!({
                    "service": "biggerfish",
                    "version": SERVICE_VERSION,
                    "runtime": "rust",
                    "endpoints": ["GET /health", "GET|POST /v1/search", "POST /v1/fetch", "POST /v1/extract"],
                    "ui": "/ui",
                }), StatusCode::OK))
            }
            "/ui" => {
                if method != Method::GET && method != Method::HEAD {
                    let mut response = ApiError::new(405, "method_not_allowed", "Use GET /ui").into_response();
                    response.headers_mut().insert(header::ALLOW, HeaderValue::from_static("GET, HEAD"));
                    return Ok(response);
                }
                Ok(ui_response(&method))
            }
            "/v1/search" => {
                let input = match method {
                    Method::GET => {
                        let map = parse_query_map(query.as_deref())?;
                        parse_search_input(&Value::Object(map))?
                    }
                    Method::POST => {
                        let bytes = read_body(request, 128 * 1024).await?;
                        let raw = parse_json_body(&bytes)?;
                        parse_search_input(&raw)?
                    }
                    _ => {
                        let mut response = ApiError::new(405, "method_not_allowed", "Use GET or POST /v1/search").into_response();
                        response.headers_mut().insert(header::ALLOW, HeaderValue::from_static("GET, POST"));
                        return Ok(response);
                    }
                };
                let body = handle_search(&state, input).await?;
                Ok(json_response(body, StatusCode::OK))
            }
            "/v1/fetch" => {
                if method != Method::POST {
                    let mut response = ApiError::new(405, "method_not_allowed", "Use POST /v1/fetch").into_response();
                    response.headers_mut().insert(header::ALLOW, HeaderValue::from_static("POST"));
                    return Ok(response);
                }
                let bytes = read_body(request, 128 * 1024).await?;
                let raw = parse_json_body(&bytes)?;
                let input = parse_fetch_input(&raw)?;
                let Some(key) = state.keys.tinyfish.as_deref() else {
                    return Err(ApiError::new(503, "tinyfish_key_missing", "TinyFish API key is not configured for biggerfish"));
                };
                let upstream = fetch_tinyfish(&state.client, &input, key, &state.config.tinyfish_fetch_endpoint, state.config.fetch_timeout_ms).await?;
                Ok(json_response(serde_json::to_value(upstream).unwrap_or_else(|_| json!({"results":[],"errors":[]})), StatusCode::OK))
            }
            "/v1/extract" => {
                if method != Method::POST {
                    let mut response = ApiError::new(405, "method_not_allowed", "Use POST /v1/extract").into_response();
                    response.headers_mut().insert(header::ALLOW, HeaderValue::from_static("POST"));
                    return Ok(response);
                }
                let bytes = read_body(request, 2_500_000).await?;
                let raw = parse_json_body(&bytes)?;
                let input = parse_extract_input(&raw)?;
                let body = handle_extract(&state, input).await?;
                Ok(json_response(body, StatusCode::OK))
            }
            _ => Err(ApiError::new(404, "not_found", "No such endpoint")),
        }
    }.await;
    match result {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

#[tokio::main]
async fn main() {
    let env = parse_env();
    let config = match load_config(&env) {
        Ok(c) => c,
        Err(message) => { eprintln!("biggerfish config error: {message}"); std::process::exit(2); }
    };
    let keys = load_keys(&config.tinyfish_key_file, &config.ai_key_file, &config.legacy_ai_key_file, config.decision_key_file.as_deref(), &env);
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_millis(5000))
        .pool_idle_timeout(std::time::Duration::from_secs(30))
        .build()
        .expect("build HTTP client");
    let ai_client = AiClient::from_config(client.clone(), &config, &keys);
    let state = Arc::new(AppState {
        config: Arc::new(config.clone()),
        keys: Arc::new(keys),
        client: client.clone(),
        ai: ai_client,
        answer_checker: AnswerChecker::new(client),
        followup_active: Arc::new(Semaphore::new(crate::followup::MAX_ACTIVE)),
    });
    let app = Router::new().fallback(dispatch).with_state(state);
    let address = format!("{}:{}", config.host, config.port);
    let listener = match tokio::net::TcpListener::bind(&address).await {
        Ok(l) => l,
        Err(e) => { eprintln!("biggerfish bind error on {address}: {e}"); std::process::exit(1); }
    };
    eprintln!("biggerfish-api {SERVICE_VERSION} (Rust) listening on http://{address}");
    let shutdown = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    if let Err(e) = axum::serve(listener, app).with_graceful_shutdown(shutdown).await {
        eprintln!("biggerfish server error: {e}");
        std::process::exit(1);
    }
}
