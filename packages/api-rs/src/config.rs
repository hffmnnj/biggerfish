use std::path::PathBuf;
use crate::presets::{SearchProfile, DEFAULT_SEARCH_PROFILE};

pub const OPENROUTER_DECISIONS_ENDPOINT: &str = "https://openrouter.ai/api/alpha/decisions";
pub const DEFAULT_DECISION_MODEL: &str = "liquid/d1.3-20261210";
pub const TINYFISH_SEARCH_ENDPOINT: &str = "https://api.search.tinyfish.ai";
pub const TINYFISH_FETCH_ENDPOINT: &str = "https://api.fetch.tinyfish.ai";
pub const RERANK_RUBRIC: &str = "biggerfish-rerank-v5";
pub const RELEVANCE_WEIGHT: f64 = 0.25;
pub const AUTHORITY_WEIGHT: f64 = 0.75;
pub const MAX_RERANK_RESULTS: usize = 12;
pub const DEFAULT_HOST: &str = "127.0.0.1";
pub const DEFAULT_PORT: u16 = 4137;
pub const DEFAULT_DECISION_TIMEOUT_MS: u64 = 4000;
pub const DEFAULT_SEARCH_TIMEOUT_MS: u64 = 25000;
pub const DEFAULT_FETCH_TIMEOUT_MS: u64 = 115000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FollowupMode { Off, OptIn, On }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnrichMode { Off, Auto, On }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlannerMode { Off, Auto, On }

impl PlannerMode {
    pub fn as_str(&self) -> &'static str { match self { Self::Off => "off", Self::Auto => "auto", Self::On => "on" } }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiProtocol { OpenAiCompatible, AnthropicCompatible }

impl AiProtocol {
    pub fn as_str(&self) -> &'static str { match self { Self::OpenAiCompatible => "openai", Self::AnthropicCompatible => "anthropic" } }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiReasoningStyle { None, OpenRouter, OpenAi }

#[derive(Debug, Clone, Default)]
pub struct ModelPricing {
    pub input_usd_per_m: Option<f64>,
    pub cached_input_usd_per_m: Option<f64>,
    pub output_usd_per_m: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub rerank_enabled: bool,
    pub ai_enabled: bool,
    pub followup_mode: FollowupMode,
    pub enrich_mode: EnrichMode,
    pub planner_mode: PlannerMode,
    pub search_profile: SearchProfile,
    pub ai_timeout_ms: Option<u64>,
    pub decision_timeout_ms: u64,
    pub search_timeout_ms: u64,
    pub fetch_timeout_ms: u64,
    pub ai_protocol: AiProtocol,
    pub ai_base_url: String,
    pub ai_model: Option<String>,
    pub ai_reasoning_style: AiReasoningStyle,
    pub ai_provider_only: Option<String>,
    pub ai_max_tokens_field: String,
    pub ai_pricing: ModelPricing,
    pub decision_model: String,
    pub decision_endpoint: String,
    pub tinyfish_search_endpoint: String,
    pub tinyfish_fetch_endpoint: String,
    pub tinyfish_key_file: PathBuf,
    pub ai_key_file: PathBuf,
    pub legacy_ai_key_file: PathBuf,
    pub decision_key_file: Option<PathBuf>,
}

fn env_integer(env: &std::collections::HashMap<String, String>, name: &str, fallback: u64, min: u64, max: u64) -> Result<u64, String> {
    let raw = env.get(name).map(|s| s.trim()).unwrap_or("");
    if raw.is_empty() { return Ok(fallback); }
    if !raw.chars().all(|c| c.is_ascii_digit()) { return Err(format!("{name} must be an integer")); }
    let value: u64 = raw.parse().map_err(|_| format!("{name} must be an integer"))?;
    if value < min || value > max { return Err(format!("{name} must be between {min} and {max}")); }
    Ok(value)
}

fn env_float(env: &std::collections::HashMap<String, String>, name: &str) -> Result<Option<f64>, String> {
    match env.get(name).map(|s| s.trim()).filter(|s| !s.is_empty()) {
        None => Ok(None),
        Some(raw) => {
            let value: f64 = raw.parse().map_err(|_| format!("{name} must be a number"))?;
            if !value.is_finite() || value < 0.0 { return Err(format!("{name} must be a non-negative number")); }
            Ok(Some(value))
        }
    }
}

pub fn resolve_config_dir(env: &std::collections::HashMap<String, String>) -> PathBuf {
    if let Some(dir) = env.get("OPENCODE_CONFIG_DIR").filter(|s| !s.trim().is_empty()) {
        return PathBuf::from(dir.trim());
    }
    let base = env.get("XDG_CONFIG_HOME").filter(|s| !s.trim().is_empty()).map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(std::env::var("HOME").unwrap_or_else(|_| ".".into())).join(".config"));
    base.join("opencode-v2")
}

fn env_first(env: &std::collections::HashMap<String, String>, names: &[&str]) -> Option<String> {
    for name in names {
        if let Some(value) = env.get(*name).map(|s| s.trim()).filter(|s| !s.is_empty()) {
            return Some(value.to_string());
        }
    }
    None
}

pub fn load_config(env: &std::collections::HashMap<String, String>) -> Result<ServerConfig, String> {
    let config_dir = resolve_config_dir(env);
    let rerank = env.get("BIGGERFISH_RERANK").map(|s| s.trim().to_ascii_lowercase()).unwrap_or_default();
    if !rerank.is_empty() && rerank != "on" && rerank != "off" { return Err("BIGGERFISH_RERANK must be 'on' or 'off'".into()); }
    let ai_switch = env_first(env, &["BIGGERFISH_AI", "BIGGERFISH_MUSE"]).unwrap_or_else(|| "on".into()).to_ascii_lowercase();
    if ai_switch != "on" && ai_switch != "off" { return Err("BIGGERFISH_AI must be 'on' or 'off'".into()); }
    let followup = env.get("BIGGERFISH_FOLLOWUP").map(|s| s.trim().to_ascii_lowercase()).unwrap_or_else(|| "opt-in".into());
    let followup_mode = match followup.as_str() { "off" => FollowupMode::Off, "on" => FollowupMode::On, "opt-in" | "" => FollowupMode::OptIn, _ => return Err("BIGGERFISH_FOLLOWUP must be 'off', 'opt-in', or 'on'".into()) };
    let enrich = env.get("BIGGERFISH_ENRICH").map(|s| s.trim().to_ascii_lowercase()).unwrap_or_else(|| "auto".into());
    let enrich_mode = match enrich.as_str() { "off" => EnrichMode::Off, "on" => EnrichMode::On, "auto" | "" => EnrichMode::Auto, _ => return Err("BIGGERFISH_ENRICH must be 'off', 'auto', or 'on'".into()) };
    // Default: auto (short-query planner gate, see planner_should_fire).
    let planner = env.get("BIGGERFISH_QUERY_PLANNER").map(|s| s.trim().to_ascii_lowercase()).unwrap_or_else(|| "auto".into());
    let planner_mode = match planner.as_str() { "off" | "false" | "0" => PlannerMode::Off, "on" | "true" | "1" => PlannerMode::On, "auto" | "" => PlannerMode::Auto, _ => return Err("BIGGERFISH_QUERY_PLANNER must be 'off', 'auto', or 'on'".into()) };
    let profile_raw = env.get("BIGGERFISH_SEARCH_PROFILE").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| DEFAULT_SEARCH_PROFILE.as_str().into());
    let search_profile = SearchProfile::parse(&profile_raw).ok_or("BIGGERFISH_SEARCH_PROFILE must be fast, balanced, thorough, or deep")?;
    let timeout_raw = env_first(env, &["BIGGERFISH_AI_TIMEOUT_MS", "BIGGERFISH_MUSE_TIMEOUT_MS"]);
    let ai_timeout_ms = match timeout_raw {
        Some(_) => Some(env_integer(env, if env.contains_key("BIGGERFISH_AI_TIMEOUT_MS") { "BIGGERFISH_AI_TIMEOUT_MS" } else { "BIGGERFISH_MUSE_TIMEOUT_MS" }, 7000, 250, 7000)?),
        None => None,
    };
    let protocol_raw = env.get("BIGGERFISH_AI_PROTOCOL").map(|s| s.trim().to_ascii_lowercase()).unwrap_or_else(|| "openai".into());
    let ai_protocol = match protocol_raw.as_str() {
        "openai" | "openai-compatible" | "openai_compatible" | "" => AiProtocol::OpenAiCompatible,
        "anthropic" | "anthropic-compatible" | "anthropic_compatible" => AiProtocol::AnthropicCompatible,
        _ => return Err("BIGGERFISH_AI_PROTOCOL must be 'openai' or 'anthropic'".into()),
    };
    let default_base = match ai_protocol { AiProtocol::OpenAiCompatible => "https://api.openai.com/v1", AiProtocol::AnthropicCompatible => "https://api.anthropic.com" };
    let ai_base_url = env_first(env, &["BIGGERFISH_AI_BASE_URL"]).unwrap_or_else(|| default_base.into());
    if url::Url::parse(&ai_base_url).map(|u| (u.scheme() == "http" || u.scheme() == "https") && u.username().is_empty() && u.password().is_none()).unwrap_or(false) == false {
        return Err("BIGGERFISH_AI_BASE_URL must be an http(s) URL without credentials".into());
    }
    let ai_model = env_first(env, &["BIGGERFISH_AI_MODEL", "BIGGERFISH_MUSE_MODEL"]);
    let reasoning_raw = env.get("BIGGERFISH_AI_REASONING_STYLE").map(|s| s.trim().to_ascii_lowercase()).unwrap_or_else(|| "auto".into());
    let ai_reasoning_style = match reasoning_raw.as_str() {
        "none" | "off" => AiReasoningStyle::None,
        "openrouter" => AiReasoningStyle::OpenRouter,
        "openai" => AiReasoningStyle::OpenAi,
        "auto" | "" => if ai_base_url.to_ascii_lowercase().contains("openrouter.ai") { AiReasoningStyle::OpenRouter } else { AiReasoningStyle::None },
        _ => return Err("BIGGERFISH_AI_REASONING_STYLE must be auto, none, openrouter, or openai".into()),
    };
    let ai_provider_only = env_first(env, &["BIGGERFISH_AI_PROVIDER_ONLY"]);
    let ai_max_tokens_field = env_first(env, &["BIGGERFISH_AI_MAX_TOKENS_FIELD"]).unwrap_or_else(|| "max_tokens".into());
    if ai_max_tokens_field != "max_tokens" && ai_max_tokens_field != "max_completion_tokens" {
        return Err("BIGGERFISH_AI_MAX_TOKENS_FIELD must be 'max_tokens' or 'max_completion_tokens'".into());
    }
    let ai_pricing = ModelPricing {
        input_usd_per_m: env_float(env, "BIGGERFISH_AI_INPUT_USD_PER_M")?,
        cached_input_usd_per_m: env_float(env, "BIGGERFISH_AI_CACHED_INPUT_USD_PER_M")?,
        output_usd_per_m: env_float(env, "BIGGERFISH_AI_OUTPUT_USD_PER_M")?,
    };
    let decision_model = env_first(env, &["BIGGERFISH_DECISION_MODEL"]).unwrap_or_else(|| DEFAULT_DECISION_MODEL.into());
    let decision_endpoint = env_first(env, &["BIGGERFISH_DECISION_ENDPOINT"]).unwrap_or_else(|| OPENROUTER_DECISIONS_ENDPOINT.into());
    let tinyfish_key_file = env.get("BIGGERFISH_TINYFISH_KEY_FILE").map(|s| s.trim()).filter(|s| !s.is_empty()).map(PathBuf::from).unwrap_or_else(|| config_dir.join("secrets/tinyfish.key"));
    let ai_key_file = env.get("BIGGERFISH_AI_KEY_FILE").or_else(|| env.get("BIGGERFISH_OPENROUTER_KEY_FILE")).map(|s| s.trim()).filter(|s| !s.is_empty()).map(PathBuf::from).unwrap_or_else(|| config_dir.join("secrets/ai.key"));
    let legacy_ai_key_file = config_dir.join("secrets/openrouter-jev-router.key");
    let decision_key_file = env.get("BIGGERFISH_DECISION_KEY_FILE").map(|s| s.trim()).filter(|s| !s.is_empty()).map(PathBuf::from);
    Ok(ServerConfig {
        host: env.get("BIGGERFISH_HOST").map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or_else(|| DEFAULT_HOST.into()),
        port: env_integer(env, "BIGGERFISH_PORT", DEFAULT_PORT as u64, 1, 65535)? as u16,
        rerank_enabled: rerank != "off",
        ai_enabled: ai_switch != "off",
        followup_mode,
        enrich_mode,
        planner_mode,
        search_profile,
        ai_timeout_ms,
        decision_timeout_ms: env_integer(env, "BIGGERFISH_DECISION_TIMEOUT_MS", DEFAULT_DECISION_TIMEOUT_MS, 250, 30000)?,
        search_timeout_ms: env_integer(env, "BIGGERFISH_SEARCH_TIMEOUT_MS", DEFAULT_SEARCH_TIMEOUT_MS, 1000, 120000)?,
        fetch_timeout_ms: env_integer(env, "BIGGERFISH_FETCH_TIMEOUT_MS", DEFAULT_FETCH_TIMEOUT_MS, 1000, 120000)?,
        ai_protocol,
        ai_base_url,
        ai_model,
        ai_reasoning_style,
        ai_provider_only,
        ai_max_tokens_field,
        ai_pricing,
        decision_model,
        decision_endpoint,
        tinyfish_search_endpoint: TINYFISH_SEARCH_ENDPOINT.into(),
        tinyfish_fetch_endpoint: TINYFISH_FETCH_ENDPOINT.into(),
        tinyfish_key_file,
        ai_key_file,
        legacy_ai_key_file,
        decision_key_file,
    })
}
