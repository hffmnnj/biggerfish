use serde::{Deserialize, Serialize};

pub const AI_REASONING_LEVELS: [&str; 3] = ["minimal", "low", "medium"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiReasoning { Minimal, Low, Medium }

impl AiReasoning {
    pub fn parse(value: &str) -> Option<Self> {
        match value { "minimal" => Some(Self::Minimal), "low" => Some(Self::Low), "medium" => Some(Self::Medium), _ => None }
    }
    pub fn as_str(&self) -> &'static str {
        match self { Self::Minimal => "minimal", Self::Low => "low", Self::Medium => "medium" }
    }
}

#[derive(Debug, Clone)]
pub struct AiSettings {
    pub reasoning: AiReasoning,
    pub context_chars: usize,
    pub max_candidates: usize,
    pub max_output_tokens: usize,
    pub timeout_ms: u64,
    pub enrich_count: usize,
    pub page_timeout_ms: u64,
    pub enrich_budget_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SearchProfile { Fast, Balanced, Thorough, Deep }

impl SearchProfile {
    pub fn parse(value: &str) -> Option<Self> {
        match value { "fast" => Some(Self::Fast), "balanced" => Some(Self::Balanced), "thorough" => Some(Self::Thorough), "deep" => Some(Self::Deep), _ => None }
    }
    pub fn as_str(&self) -> &'static str {
        match self { Self::Fast => "fast", Self::Balanced => "balanced", Self::Thorough => "thorough", Self::Deep => "deep" }
    }
    pub fn ai(&self) -> Option<AiSettings> {
        Some(match self {
            Self::Fast => return None,
            Self::Balanced => AiSettings { reasoning: AiReasoning::Minimal, context_chars: 3600, max_candidates: 10, max_output_tokens: 384, timeout_ms: 2300, enrich_count: 10, page_timeout_ms: 6500, enrich_budget_ms: 9000 },
            Self::Thorough => AiSettings { reasoning: AiReasoning::Low, context_chars: 6400, max_candidates: 12, max_output_tokens: 1024, timeout_ms: 3600, enrich_count: 10, page_timeout_ms: 8000, enrich_budget_ms: 10500 },
            Self::Deep => AiSettings { reasoning: AiReasoning::Medium, context_chars: 11000, max_candidates: 12, max_output_tokens: 2048, timeout_ms: 7000, enrich_count: 10, page_timeout_ms: 9000, enrich_budget_ms: 12000 },
        })
    }
    pub fn default_enrich(&self) -> bool { !matches!(self, Self::Fast) }
}

pub const DEFAULT_SEARCH_PROFILE: SearchProfile = SearchProfile::Balanced;
pub const MIN_CONTEXT_CHARS: usize = 1500;
pub const MAX_CONTEXT_CHARS: usize = 14000;
