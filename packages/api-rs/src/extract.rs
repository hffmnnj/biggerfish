use serde::{Deserialize, Serialize};
use scraper::{Html, Selector};
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;
use regex::Regex;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct Passage {
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub section: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub score: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub d1_relevance: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct ResultAttachment {
    pub title: String,
    pub url: String,
    pub markdown: String,
    pub passages: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
pub struct ResultLlms {
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub passages: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub d1_relevance: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RawChunk {
    pub text: String,
    pub section: Option<String>,
    #[serde(default)]
    pub score: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LlmsDoc {
    pub url: String,
    pub title: String,
    pub summary: String,
    pub passages: Vec<Passage>,
    pub chars: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ExtractedPage {
    pub url: String,
    pub final_url: Option<String>,
    pub title: String,
    pub site_name: Option<String>,
    pub author: Option<String>,
    pub published_date: Option<String>,
    pub description: Option<String>,
    pub markdown: String,
    pub chunks: Vec<RawChunk>,
    pub passages: Vec<Passage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub llms_txt: Vec<LlmsDoc>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetch_error: Option<String>,
}

static RE_SCRIPT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<script\b[^>]*>.*?</script\s*>").unwrap());
static RE_STYLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<style\b[^>]*>.*?</style\s*>").unwrap());
static RE_COMMENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<!--.*?-->").unwrap());
static RE_IMAGE_MD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"!\[[^\]]*\]\([^)]*\)").unwrap());
static RE_LINK_MD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[([^\]]*)\]\([^)]*\)").unwrap());
static RE_FOOTNOTE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[(?:\d{1,4}|citation needed|edit|note \d+)\]").unwrap());
static RE_HTML_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"<[^>]{1,300}>").unwrap());
static RE_ENTITY_NUM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"&#(x?)([0-9a-fA-F]{1,6});").unwrap());
static RE_WS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\t ]+").unwrap());
static RE_BOT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(checking your browser|just a moment\.\.\.|enable javascript|javascript is required|verify you are human|please enable cookies|access denied|request blocked|captcha challenge|cloudflare ray id|target_http_error|404 not found|page not found|this site can.t be reached)").unwrap());
static RE_JUNK_LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\s*(jump to (content|navigation|main content)|toggle (the )?(table of )?contents|edit (this page|source)|view source|sign in|log in|log in / sign up|create account|subscribe( now)?|newsletter|share( this| on)?.*|cookie (settings|policy|preferences)|privacy policy|terms of (use|service)|accept all( cookies)?|reject all( cookies)?|manage (cookies|consent)|skip to (main )?content|back to top|was this (page|article) helpful.*|report an issue|give feedback|follow us.*|related articles|you may also like|read more|continue reading|advertisement|sponsored|fetch the complete documentation index at:.*|use this file to discover all available pages.*|this documentation is built and hosted on.*)\s*$").unwrap());
static RE_COMPONENT_TAG: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\[(?:card|accordion|!note|!tip|!warning|!info|!important|!callout)\]").unwrap());
static RE_BLOCKQUOTE_MARKER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?m)^[ \t]*(?:>[ \t]*)+").unwrap());
static RE_REF_LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)(retrieved from https?://|this page was last edited|text is available under the creative commons|by using this site, you agree to the terms of use|privacy policy|wikipedia® is a registered trademark|this documentation is built and hosted on)").unwrap());
static RE_SKIP_SECTION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^(references?|external links?|see also|further reading|footnotes?|bibliography|citations?|sources?|navigation|table of contents|contents|reflist|works cited|notes and references)$").unwrap());
fn split_sentences(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let chars: Vec<char> = text.chars().collect();
    for (i, ch) in chars.iter().enumerate() {
        current.push(*ch);
        let end = matches!(ch, '.' | '!' | '?' | '。' | '！' | '？');
        let next_ws = chars.get(i + 1).map(|c| c.is_whitespace()).unwrap_or(true);
        if end && next_ws {
            let trimmed = current.trim();
            if !trimmed.is_empty() { out.push(trimmed.to_string()); }
            current.clear();
        }
    }
    let trimmed = current.trim();
    if !trimmed.is_empty() { out.push(trimmed.to_string()); }
    out
}
static RE_MD_HEADING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^(#{1,6})\s+(.*)$").unwrap());
static RE_LIST_PREFIX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*(?:[-*+]\s+|\d+[.)]\s+)(.*)$").unwrap());

fn tick() -> char { char::from(96) }
fn code_fence() -> String { tick().to_string().repeat(3) }

pub fn decode_entities(text: &str) -> String {
    let mut out = text.replace("&nbsp;", " ").replace("&amp;", "&").replace("&lt;", "<").replace("&gt;", ">")
        .replace("&quot;", "\"").replace("&#39;", "'").replace("&apos;", "'").replace("&mdash;", "—").replace("&ndash;", "–")
        .replace("&hellip;", "…").replace("&rsquo;", "’").replace("&lsquo;", "‘").replace("&ldquo;", "“").replace("&rdquo;", "”");
    out = RE_ENTITY_NUM.replace_all(&out, |caps: &regex::Captures| {
        let hex = !caps[1].is_empty();
        u32::from_str_radix(&caps[2], if hex { 16 } else { 10 }).ok().and_then(char::from_u32).map(|c| c.to_string()).unwrap_or_default()
    }).into_owned();
    out
}

pub fn normalize_ws(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn is_junk_text(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() { return true; }
    let lower = trimmed.to_ascii_lowercase();
    if RE_BOT.is_match(&lower) && trimmed.len() < 1000 { return true; }
    if trimmed.len() < 80 {
        // Tiny pages are junk only when they cannot be real prose (parked
        // domains, counters, lone labels). Short-but-real pages such as
        // example.com carry a full alphabetic sentence and must survive.
        return trimmed.chars().filter(|c| c.is_alphabetic()).count() < 20;
    }
    false
}

fn strip_markdown_inline(text: &str) -> String {
    let mut out = RE_LINK_MD.replace_all(text, "$1").into_owned();
    out = out.replace("**", "").replace("__", "").replace("~~", "");
    out = out.replace(tick(), " ");
    out = out.replace(" * ", " ").replace(" _ ", " ");
    out = RE_FOOTNOTE.replace_all(&out, "").into_owned();
    out = RE_COMPONENT_TAG.replace_all(&out, " ").into_owned();
    out
}

fn strip_frontmatter(text: &str) -> String {
    if !text.starts_with("---\n") { return text.to_string(); }
    let Some(end_rel) = text[4..].find("\n---") else { return text.to_string(); };
    let end = 4 + end_rel + 4;
    let rest = &text[end..];
    if rest.is_empty() { return String::new(); }
    if rest.starts_with('\n') { return rest.trim_start_matches('\n').to_string(); }
    text.to_string()
}

pub fn clean_markdown(raw: &str, keep_links: bool) -> String {
    let mut text = raw.replace("\r\n", "\n").replace('\r', "\n");
    text = text.trim_start_matches('\u{feff}').to_string();
    text = strip_frontmatter(&text);
    text = RE_SCRIPT.replace_all(&text, " ").into_owned();
    text = RE_STYLE.replace_all(&text, " ").into_owned();
    // Protect fenced examples from HTML/Markdown cleanup, while removing script/style above.
    let mut marker = "BIGGERFISHCODELINE".to_string();
    while text.contains(&marker) { marker.push('X'); }
    let mut code_lines = Vec::new();
    let mut in_fence = false;
    text = text.lines().map(|line| {
        let fence = line.trim().starts_with("```");
        if fence || in_fence {
            let replacement = format!("{}{}END", marker, code_lines.len());
            code_lines.push(line.to_string());
            if fence { in_fence = !in_fence; }
            replacement
        } else { line.to_string() }
    }).collect::<Vec<_>>().join("\n");
    text = RE_COMMENT.replace_all(&text, " ").into_owned();
    text = RE_IMAGE_MD.replace_all(&text, " ").into_owned();
    text = RE_BLOCKQUOTE_MARKER.replace_all(&text, "").into_owned();
    text = RE_COMPONENT_TAG.replace_all(&text, " ").into_owned();
    if keep_links {
        text = RE_LINK_MD.replace_all(&text, |caps: &regex::Captures| {
            let label = caps[1].trim();
            if label.is_empty() { String::new() } else { caps[0].to_string() }
        }).into_owned();
    } else {
        text = RE_LINK_MD.replace_all(&text, "$1").into_owned();
    }
    text = RE_HTML_TAG.replace_all(&text, " ").into_owned();
    text = decode_entities(&text);
    let mut counts: HashMap<String, usize> = HashMap::new();
    for line in text.lines() {
        let t = line.trim();
        if t.chars().count() >= 12 && t.chars().count() < 160 { *counts.entry(t.to_string()).or_default() += 1; }
    }
    let mut out_lines: Vec<String> = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(index) = trimmed.strip_prefix(&marker).and_then(|s| s.strip_suffix("END")).and_then(|s| s.parse::<usize>().ok()) {
            if let Some(original) = code_lines.get(index) { out_lines.push(original.clone()); continue; }
        }
        if trimmed.is_empty() {
            if !out_lines.last().map(|l| l.is_empty()).unwrap_or(true) { out_lines.push(String::new()); }
            continue;
        }
        if RE_JUNK_LINE.is_match(trimmed) { continue; }
        if RE_REF_LINE.is_match(trimmed) { continue; }
        if table_separator(trimmed) { out_lines.push(trimmed.to_string()); continue; }
        if trimmed.chars().all(|c| matches!(c, '|' | ':' | '-' | '=' | '+' | ' ' | '\t')) { continue; }
        let no_spaces: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
        if no_spaces.chars().all(|c| matches!(c, '|' | ':' | '-' | '=' | '+' | '*')) { continue; }
        if trimmed.chars().count() < 160 && counts.get(trimmed).copied().unwrap_or(0) >= 4 { continue; }
        let mut cleaned_line = RE_WS.replace_all(trimmed, " ").into_owned();
        if !keep_links { cleaned_line = strip_markdown_inline(&cleaned_line); }
        else { cleaned_line = RE_FOOTNOTE.replace_all(&cleaned_line, "").trim().to_string(); }
        cleaned_line = cleaned_line.trim().to_string();
        if cleaned_line.is_empty() { continue; }
        out_lines.push(cleaned_line);
    }
    while out_lines.last().map(|l| l.is_empty()).unwrap_or(false) { out_lines.pop(); }
    let result = out_lines.join("\n");
    if is_junk_text(&result) { return String::new(); }
    result
}

fn table_cells(line: &str) -> Vec<String> {
    line.trim().trim_matches('|').split('|').map(|s| strip_markdown_inline(s).trim().to_string()).collect()
}

fn table_separator(line: &str) -> bool {
    if !line.contains('|') { return false; }
    let cells = table_cells(line);
    cells.len() >= 2 && cells.iter().all(|c| {
        let dashes = c.trim_matches(':');
        dashes.len() >= 3 && dashes.chars().all(|ch| ch == '-')
    })
}

/// Detect a CSV/TSV data line: 3+ short fields, so prose sentences with
/// commas are not mistaken for rows.
fn tabular_cells(line: &str) -> Option<Vec<String>> {
    let delim = if line.matches('\t').count() >= 2 { '\t' }
        else if line.matches(',').count() >= 2 { ',' }
        else { return None; };
    if line.chars().count() > 320 { return None; }
    let cells: Vec<String> = line.split(delim).map(|c| strip_markdown_inline(c).trim().to_string()).collect();
    if cells.len() < 3 || cells.len() > 16 { return None; }
    if cells.iter().any(|c| c.split_whitespace().count() > 4 || c.chars().count() > 48) { return None; }
    if cells.iter().filter(|c| !c.is_empty()).count() < 3 { return None; }
    Some(cells)
}

fn looks_like_header(cells: &[String]) -> bool {
    let mut alpha = 0usize;
    let mut numeric = 0usize;
    for c in cells {
        if c.chars().any(|ch| ch.is_alphabetic()) { alpha += 1; }
        if !c.is_empty() && c.chars().any(|ch| ch.is_ascii_digit()) && c.chars().all(|ch| ch.is_ascii_digit() || matches!(ch, '.' | '-' | '+' | 'e' | 'E' | ',')) { numeric += 1; }
    }
    alpha >= 1 && numeric < alpha
}

fn heading_level_text(line: &str) -> Option<(usize, String)> {
    let caps = RE_MD_HEADING.captures(line)?;
    Some((caps[1].len(), strip_markdown_inline(&caps[2]).trim().to_string()))
}

fn too_short_chunk(text: &str) -> bool {
    let len = text.chars().count();
    len < 20 || (len < 34 && !text.chars().any(|c| c.is_ascii_digit()))
}

fn push_chunks_from_block(block: &str, section: Option<&str>, max_chars: usize, seen: &mut HashSet<String>, out: &mut Vec<RawChunk>) {
    let text = normalize_ws(&strip_markdown_inline(block));
    if too_short_chunk(&text) { return; }
    if RE_REF_LINE.is_match(&text) || RE_JUNK_LINE.is_match(&text) { return; }
    if text.chars().all(|c| matches!(c, '|' | ':' | '-' | '=' | ' ')) { return; }
    let mut pieces: Vec<String> = Vec::new();
    if text.chars().count() <= max_chars {
        pieces.push(text);
    } else {
        let sentences = split_sentences(&text);
        let mut current = String::new();
        for sentence in sentences {
            let sentence = sentence.trim();
            if sentence.is_empty() { continue; }
            if sentence.chars().count() > max_chars {
                if !current.is_empty() { pieces.push(std::mem::take(&mut current)); }
                let words: Vec<&str> = sentence.split_whitespace().collect();
                let mut part = String::new();
                for word in words {
                    if part.chars().count() + word.chars().count() + 1 > max_chars && !part.is_empty() { pieces.push(std::mem::take(&mut part)); }
                    if word.chars().count() > max_chars {
                        let chars: Vec<char> = word.chars().collect();
                        for slice in chars.chunks(max_chars) { pieces.push(slice.iter().collect()); }
                        continue;
                    }
                    if !part.is_empty() { part.push(' '); }
                    part.push_str(word);
                }
                if !part.is_empty() { pieces.push(part); }
                continue;
            }
            if !current.is_empty() && current.chars().count() + sentence.chars().count() + 1 > max_chars {
                pieces.push(std::mem::take(&mut current));
            }
            if !current.is_empty() { current.push(' '); }
            current.push_str(sentence);
        }
        if !current.is_empty() { pieces.push(current); }
    }
    for piece in pieces {
        let piece = piece.trim().to_string();
        let key = piece.to_lowercase();
        if too_short_chunk(&piece) || piece.chars().count() > max_chars || seen.contains(&key) { continue; }
        seen.insert(key);
        out.push(RawChunk { text: piece, section: section.map(str::to_string), score: 0.0 });
    }
}

pub fn chunk_markdown(markdown: &str, max_chars: usize) -> Vec<RawChunk> {
    let max_chars = max_chars.max(200);
    let mut out: Vec<RawChunk> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut headings: Vec<String> = Vec::new();
    let mut skip_section = false;
    let mut paragraph: Vec<String> = Vec::new();
    let mut table_headers: Option<Vec<String>> = None;
    let mut csv_header: Option<Vec<String>> = None;
    let mut in_code = false;
    let mut code = String::new();
    let current_section = |headings: &Vec<String>| -> Option<String> {
        if headings.is_empty() { None } else {
            let start = headings.len().saturating_sub(3);
            let path: Vec<&str> = headings[start..].iter().map(String::as_str).filter(|s| !s.is_empty()).collect();
            if path.is_empty() { None } else { Some(path.join(" > ")) }
        }
    };
    let mut lines = markdown.lines().peekable();
    while let Some(raw_line) = lines.next() {
        let line = raw_line.trim();
        if line.starts_with("```") {
            if !in_code && !paragraph.is_empty() && !skip_section {
                let section = current_section(&headings);
                push_chunks_from_block(&paragraph.join(" "), section.as_deref(), max_chars, &mut seen, &mut out);
                paragraph.clear();
            }
            if in_code {
                let section = current_section(&headings);
                let chars: Vec<char> = code.chars().collect();
                for part in chars.chunks(max_chars.saturating_sub(8)) {
                    let text = format!("```\n{}\n```", part.iter().collect::<String>());
                    if seen.insert(text.to_lowercase()) { out.push(RawChunk { text, section: section.clone(), score: 0.0 }); }
                }
                code.clear();
            }
            in_code = !in_code;
            continue;
        }
        if in_code {
            if !skip_section { code.push_str(raw_line); code.push('\n'); }
            continue;
        }
        if !line.contains('|') { table_headers = None; }
        if !line.is_empty() && tabular_cells(line).is_none() { csv_header = None; }
        if line.is_empty() {
            if !paragraph.is_empty() && !skip_section {
                let block = paragraph.join(" ");
                paragraph.clear();
                let section = current_section(&headings);
                push_chunks_from_block(&block, section.as_deref(), max_chars, &mut seen, &mut out);
            } else { paragraph.clear(); }
            continue;
        }
        if let Some((level, title)) = heading_level_text(line) {
            if !paragraph.is_empty() && !skip_section {
                let block = paragraph.join(" ");
                paragraph.clear();
                let section = current_section(&headings);
                push_chunks_from_block(&block, section.as_deref(), max_chars, &mut seen, &mut out);
            } else { paragraph.clear(); }
            if headings.len() >= level { headings.truncate(level - 1); }
            while headings.len() < level - 1 { headings.push(String::new()); }
            headings.push(title.clone());
            skip_section = RE_SKIP_SECTION.is_match(title.trim());
            continue;
        }
        if skip_section { continue; }
        if line.contains('|') && lines.peek().map(|next| table_separator(next.trim())).unwrap_or(false) {
            if !paragraph.is_empty() {
                let section = current_section(&headings);
                push_chunks_from_block(&paragraph.join(" "), section.as_deref(), max_chars, &mut seen, &mut out);
                paragraph.clear();
            }
            table_headers = Some(table_cells(line));
            lines.next();
            continue;
        }
        if line.starts_with('|') || (table_headers.is_some() && line.contains('|')) {
            if !paragraph.is_empty() {
                let block = paragraph.join(" ");
                paragraph.clear();
                let section = current_section(&headings);
                push_chunks_from_block(&block, section.as_deref(), max_chars, &mut seen, &mut out);
            }
            if table_separator(line) { continue; }
            let cells = table_cells(line);
            if !cells.is_empty() {
                let row = cells.iter().enumerate().filter(|(_, c)| !c.is_empty()).map(|(i, cell)| {
                    match table_headers.as_ref().and_then(|h| h.get(i)).filter(|h| !h.is_empty()) {
                        Some(header) => format!("{}: {}", header.chars().take(48).collect::<String>(), cell),
                        None => cell.clone(),
                    }
                }).collect::<Vec<_>>().join(" · ");
                let section = current_section(&headings);
                push_chunks_from_block(&row, section.as_deref(), max_chars, &mut seen, &mut out);
            }
            continue;
        }
        if let Some(cells) = tabular_cells(line) {
            if !paragraph.is_empty() {
                let block = paragraph.join(" ");
                paragraph.clear();
                let section = current_section(&headings);
                push_chunks_from_block(&block, section.as_deref(), max_chars, &mut seen, &mut out);
            }
            let section = current_section(&headings);
            if csv_header.is_none() && looks_like_header(&cells) {
                csv_header = Some(cells.clone());
                push_chunks_from_block(&cells.join(" · "), section.as_deref(), max_chars, &mut seen, &mut out);
            } else {
                let row = cells.iter().enumerate().filter(|(_, c)| !c.is_empty()).map(|(i, cell)| {
                    match csv_header.as_ref().and_then(|h| h.get(i)).filter(|h| !h.is_empty()) {
                        Some(header) => format!("{}: {}", header.chars().take(48).collect::<String>(), cell),
                        None => cell.clone(),
                    }
                }).collect::<Vec<_>>().join(" · ");
                push_chunks_from_block(&row, section.as_deref(), max_chars, &mut seen, &mut out);
            }
            continue;
        }
        if let Some(caps) = RE_LIST_PREFIX.captures(line) {
            if !paragraph.is_empty() {
                let block = paragraph.join(" ");
                paragraph.clear();
                let section = current_section(&headings);
                push_chunks_from_block(&block, section.as_deref(), max_chars, &mut seen, &mut out);
            }
            let item = caps.get(1).map(|m| m.as_str()).unwrap_or(line);
            let section = current_section(&headings);
            push_chunks_from_block(item, section.as_deref(), max_chars, &mut seen, &mut out);
            continue;
        }
        paragraph.push(line.to_string());
        if paragraph.iter().map(|x| x.len()).sum::<usize>() > max_chars * 2 {
            let block = paragraph.join(" ");
            paragraph.clear();
            let section = current_section(&headings);
            push_chunks_from_block(&block, section.as_deref(), max_chars, &mut seen, &mut out);
        }
    }
    if !paragraph.is_empty() && !skip_section {
        let block = paragraph.join(" ");
        let section = current_section(&headings);
        push_chunks_from_block(&block, section.as_deref(), max_chars, &mut seen, &mut out);
    }
    if out.is_empty() {
        // Short real pages (app UIs, tiny docs) can lose every block to the
        // minimum-length filter; keep the whole text as chunk(s) instead.
        let joined = normalize_ws(&strip_markdown_inline(markdown));
        if !joined.is_empty() && !is_junk_text(&joined) {
            let mut current = String::new();
            for word in joined.split_whitespace() {
                if !current.is_empty() && current.chars().count() + 1 + word.chars().count() > max_chars {
                    out.push(RawChunk { text: std::mem::take(&mut current), section: None, score: 0.0 });
                }
                if !current.is_empty() { current.push(' '); }
                current.push_str(word);
            }
            if !current.is_empty() { out.push(RawChunk { text: current, section: None, score: 0.0 }); }
        }
    }
    out
}

const STOPWORDS: &[&str] = &[
    "a", "about", "above", "after", "again", "against", "all", "am", "an", "and", "any", "are", "as", "at",
    "be", "because", "been", "before", "being", "below", "between", "both", "but", "by", "can", "could", "did",
    "do", "does", "doing", "down", "during", "each", "few", "for", "from", "further", "had", "has", "have",
    "having", "he", "her", "here", "hers", "herself", "him", "himself", "his", "how", "i", "if", "in", "into",
    "is", "it", "its", "itself", "just", "me", "more", "most", "my", "myself", "no", "nor", "not", "now", "of",
    "off", "on", "once", "only", "or", "other", "our", "ours", "ourselves", "out", "over", "own", "same", "she",
    "should", "so", "some", "such", "than", "that", "the", "their", "theirs", "them", "themselves", "then",
    "there", "these", "they", "this", "those", "through", "to", "too", "under", "until", "up", "very", "was",
    "we", "were", "what", "when", "where", "which", "while", "who", "whom", "why", "will", "with", "would",
    "you", "your", "yours", "yourself", "yourselves", "also", "one", "two", "named", "called", "known",
    "first", "many", "much", "may", "might", "must", "shall", "let", "using", "used", "use", "based",
];

fn stem_simple(word: &str) -> String {
    if word.len() <= 3 || word.chars().any(|c| !c.is_ascii()) { return word.to_string(); }
    if let Some(stem) = word.strip_suffix("ies") { return format!("{stem}y"); }
    if word.ends_with("sses") || word.ends_with("shes") || word.ends_with("ches") || word.ends_with("xes") { return word[..word.len() - 2].to_string(); }
    if word.len() > 4 && word.ends_with('s') && !word.ends_with("ss") && !word.ends_with("us") && !word.ends_with("is") { return word[..word.len() - 1].to_string(); }
    word.to_string()
}

pub fn tokenize(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let lower = text.to_lowercase();
    let mut current = String::new();
    for ch in lower.chars() {
        if ch.is_alphanumeric() { current.push(ch); }
        else if !current.is_empty() { push_token(&mut out, &mut current); }
    }
    if !current.is_empty() { push_token(&mut out, &mut current); }
    out
}

fn push_token(out: &mut Vec<String>, current: &mut String) {
    let word = std::mem::take(current);
    if word.chars().count() < 2 && !word.chars().all(|c| c.is_ascii_digit()) { return; }
    if STOPWORDS.contains(&word.as_str()) { return; }
    out.push(stem_simple(&word));
}

fn term_weights(query: &str, purpose: &str) -> HashMap<String, f64> {
    let mut weights: HashMap<String, f64> = HashMap::new();
    for term in tokenize(query) { *weights.entry(term).or_default() += 1.0; }
    if !purpose.trim().is_empty() {
        for term in tokenize(purpose) { *weights.entry(term).or_default() += 0.35; }
    }
    let max = weights.values().cloned().fold(0.0_f64, f64::max);
    if max > 1.0 { for v in weights.values_mut() { *v /= max.sqrt(); } }
    weights
}

/// Split cleaned Markdown into blocks (headings, fenced code, table runs,
/// paragraphs) without breaking fences or tables apart.
fn markdown_blocks(markdown: &str) -> Vec<String> {
    let mut blocks: Vec<String> = Vec::new();
    let mut current: Vec<&str> = Vec::new();
    let mut in_fence = false;
    let flush = |current: &mut Vec<&str>, blocks: &mut Vec<String>| {
        if !current.is_empty() {
            blocks.push(current.join("\n"));
            current.clear();
        }
    };
    for line in markdown.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("```") {
            if !in_fence { flush(&mut current, &mut blocks); }
            current.push(line);
            in_fence = !in_fence;
            if !in_fence { flush(&mut current, &mut blocks); }
            continue;
        }
        if in_fence { current.push(line); continue; }
        if trimmed.is_empty() { flush(&mut current, &mut blocks); continue; }
        if trimmed.starts_with('#') { flush(&mut current, &mut blocks); blocks.push(line.to_string()); continue; }
        let is_table = trimmed.starts_with('|');
        let prev_table = current.last().map(|l| l.trim_start().starts_with('|')).unwrap_or(false);
        if is_table != prev_table && !current.is_empty() { flush(&mut current, &mut blocks); }
        // Bound block size so one giant table/paragraph cannot exceed the
        // whole selection budget and be dropped wholesale.
        let current_chars: usize = current.iter().map(|l| l.chars().count() + 1).sum();
        if is_table && current.len() >= 20 { flush(&mut current, &mut blocks); }
        else if !is_table && current_chars > 6000 { flush(&mut current, &mut blocks); }
        current.push(line);
    }
    flush(&mut current, &mut blocks);
    blocks
}

/// Query-aware Markdown cap: when the full text exceeds the budget, keep the
/// opening blocks plus the highest-scoring blocks for the query (document
/// order) instead of a head-only truncation that drops deep sections.
pub fn select_markdown_blocks(markdown: &str, query: &str, purpose: &str, max_chars: usize) -> String {
    if max_chars == 0 || markdown.chars().count() <= max_chars { return markdown.to_string(); }
    let blocks = markdown_blocks(markdown);
    if blocks.len() <= 1 { return markdown.chars().take(max_chars).collect(); }
    let mut scored: Vec<RawChunk> = blocks.iter().map(|b| RawChunk { text: b.clone(), section: None, score: 0.0 }).collect();
    score_chunks(&mut scored, query, purpose);
    let costs: Vec<usize> = blocks.iter().map(|b| b.chars().count() + 2).collect();
    let mut chosen: Vec<bool> = vec![false; blocks.len()];
    let mut used = 0usize;
    let intro_budget = (max_chars / 5).max(200);
    for (i, cost) in costs.iter().enumerate() {
        if used + cost > intro_budget && i > 0 { break; }
        chosen[i] = true;
        used += cost;
        if used >= intro_budget { break; }
    }
    let mut ranked: Vec<usize> = (0..blocks.len()).filter(|i| !chosen[*i]).collect();
    ranked.sort_by(|a, b| scored[*b].score.partial_cmp(&scored[*a].score).unwrap_or(std::cmp::Ordering::Equal).then(a.cmp(b)));
    for i in ranked {
        if scored[i].score <= 0.0 && used > intro_budget { continue; }
        let cost = costs[i] + 5;
        if used + cost <= max_chars { chosen[i] = true; used += cost; }
    }
    let mut out = String::new();
    let mut prev: Option<usize> = None;
    for (i, block) in blocks.iter().enumerate() {
        if !chosen[i] { continue; }
        if let Some(p) = prev {
            out.push_str("\n\n");
            if i > p + 1 { out.push_str("…\n\n"); }
        }
        out.push_str(block);
        prev = Some(i);
        if out.chars().count() >= max_chars { break; }
    }
    if out.chars().count() > max_chars { out.chars().take(max_chars).collect() } else { out }
}

pub fn score_chunks(chunks: &mut [RawChunk], query: &str, purpose: &str) {
    if chunks.is_empty() { return; }
    let weights = term_weights(query, purpose);
    if weights.is_empty() { for c in chunks { c.score = 0.0; } return; }
    let tokenized: Vec<Vec<String>> = chunks.iter().map(|c| {
        let mut tokens = tokenize(&c.text);
        if let Some(section) = &c.section { tokens.extend(tokenize(section)); }
        tokens
    }).collect();
    let n = tokenized.len() as f64;
    let avg_len = (tokenized.iter().map(|t| t.len() as f64).sum::<f64>() / n).max(1.0);
    let mut df: HashMap<String, usize> = HashMap::new();
    for tokens in &tokenized {
        let unique: HashSet<&str> = tokens.iter().map(String::as_str).collect();
        for term in unique { *df.entry(term.to_string()).or_default() += 1; }
    }
    let mut raw_scores = Vec::with_capacity(chunks.len());
    for (index, tokens) in tokenized.iter().enumerate() {
        let mut tf: HashMap<String, usize> = HashMap::new();
        for token in tokens { *tf.entry(token.clone()).or_default() += 1; }
        let len = tokens.len() as f64;
        let mut score = 0.0;
        for (term, weight) in &weights {
            let Some(&freq) = tf.get(term) else { continue; };
            let df_term = *df.get(term).unwrap_or(&0) as f64;
            let idf = ((n - df_term + 0.5) / (df_term + 0.5) + 1.0).ln().max(0.05);
            let freq = freq as f64;
            let denom = freq + 1.3 * (1.0 - 0.6 + 0.6 * len / avg_len);
            score += weight * idf * freq * 2.3 / denom;
        }
        if let Some(section) = &chunks[index].section {
            let section_tokens: HashSet<String> = tokenize(section).into_iter().collect();
            for (term, weight) in &weights {
                if section_tokens.contains(term) { score += weight * 0.35; }
            }
        }
        if chunks[index].text.chars().count() < 80 { score *= 0.75; }
        raw_scores.push(score.max(0.0));
    }
    let max_score = raw_scores.iter().cloned().fold(0.0_f64, f64::max);
    for (index, chunk) in chunks.iter_mut().enumerate() {
        chunk.score = if max_score > 0.0 { raw_scores[index] / max_score } else { 0.0 };
    }
}

/// Richness ordering for choosing between fetch sources: chunk count first,
/// then stored Markdown length. TinyFetch truncates long pages, so a native
/// page with materially more chunks wins; ties keep the TinyFetch page.
pub fn page_richness(page: &ExtractedPage) -> (usize, usize) {
    (page.chunks.len(), page.markdown.chars().count())
}

pub fn select_passages(chunks: &mut Vec<RawChunk>, query: &str, purpose: &str, max_n: usize, source: &str, url: Option<&str>) -> Vec<Passage> {
    score_chunks(chunks, query, purpose);
    let mut indexed: Vec<(usize, &RawChunk)> = chunks.iter().enumerate().collect();
    indexed.sort_by(|a, b| b.1.score.partial_cmp(&a.1.score).unwrap_or(std::cmp::Ordering::Equal).then(a.0.cmp(&b.0)));
    let mut selected: Vec<Passage> = Vec::new();
    let mut section_counts: HashMap<String, usize> = HashMap::new();
    let mut selected_indices = HashSet::new();
    for cap in [1, 3] {
    for (index, chunk) in &indexed {
        if selected.len() >= max_n { break; }
        if selected_indices.contains(index) { continue; }
        let text = chunk.text.trim().to_string();
        if text.is_empty() { continue; }
        let section_key = chunk.section.clone().unwrap_or_default();
        if !section_key.is_empty() && section_counts.get(&section_key).copied().unwrap_or(0) >= cap { continue; }
        *section_counts.entry(section_key).or_default() += 1;
        selected_indices.insert(*index);
        selected.push(Passage {
            text,
            section: chunk.section.clone(),
            source: Some(source.to_string()),
            url: url.map(str::to_string),
            score: Some((chunk.score * 1000.0).round() / 1000.0),
            d1_relevance: None,
        });
    }
    }
    selected
}

pub fn parse_llms_txt(raw: &str, url: &str, query: &str, purpose: &str, max_chars: usize) -> Option<LlmsDoc> {
    let cleaned = clean_markdown(raw, false);
    if cleaned.is_empty() { return None; }
    let mut title = String::new();
    let mut summary = String::new();
    for line in cleaned.lines() {
        let line = line.trim();
        if line.is_empty() { continue; }
        if title.is_empty() {
            if let Some((_, heading)) = heading_level_text(line) { title = heading; continue; }
            title = strip_markdown_inline(line).trim().to_string();
            continue;
        }
        if summary.is_empty() {
            if line.starts_with('#') { continue; }
            let text = strip_markdown_inline(line);
            let text = normalize_ws(text.trim_start_matches('>'));
            if text.chars().count() >= 20 { summary = text; }
        }
    }
    if title.is_empty() { title = "llms.txt".into(); }
    let mut chunks = chunk_markdown(&cleaned, max_chars.min(480));
    if chunks.is_empty() { return None; }
    let mut passages = select_passages(&mut chunks, query, purpose, 3, "llms_txt", Some(url));
    for p in passages.iter_mut() { p.section = Some("llms.txt".into()); }
    let chars = cleaned.chars().count();
    Some(LlmsDoc { url: url.to_string(), title, summary, passages, chars })
}

pub fn best_passage_text(passages: &[Passage], max_chars: usize) -> String {
    let mut out = String::new();
    for passage in passages {
        let text = normalize_ws(&passage.text);
        if text.is_empty() { continue; }
        let sep_len = if out.is_empty() { 0 } else { 3 };
        let remaining = max_chars.saturating_sub(out.chars().count() + sep_len);
        if remaining < 60 { break; }
        if text.chars().count() <= remaining {
            if sep_len > 0 { out.push_str(" … "); }
            out.push_str(&text);
        } else {
            let cut: String = text.chars().take(remaining.saturating_sub(1)).collect();
            let cut = cut.rsplit_once(' ').map(|(a, _)| a).unwrap_or(&cut);
            // Skip dangling fragments: a short truncated tail repeats verbatim
            // in the displayed passage and adds noise, not information.
            if cut.chars().count() >= 80 && cut.chars().count() * 2 >= text.chars().count() {
                if sep_len > 0 { out.push_str(" … "); }
                out.push_str(cut);
                out.push('…');
            }
            break;
        }
    }
    out
}

pub fn build_attachment(title: &str, url: &str, passages: &[Passage], llms: Option<&ResultLlms>) -> Option<ResultAttachment> {
    if passages.is_empty() && llms.is_none() { return None; }
    let title = title.trim();
    let link_label = if title.is_empty() { url } else { title };
    let mut markdown = format!("## {}\n\n[{}]({})", title, link_label, url);
    for passage in passages.iter().take(3) {
        if let Some(section) = &passage.section {
            if !section.eq_ignore_ascii_case(title) && !section.is_empty() {
                markdown.push_str(&format!("\n\n*{}*", section.replace('|', "·").replace('>', "›")));
            }
        }
        let mut rating = String::new();
        if let Some(score) = passage.d1_relevance { rating = format!(" · D1.3 {:.2}/3", score); }
        else if let Some(score) = passage.score { rating = format!(" · match {:.2}", score); }
        let source = if passage.source.as_deref() == Some("llms_txt") { "llms.txt" } else { "page" };
        markdown.push_str(&format!("\n\n> {}\n>\n> — {} ({}{})", normalize_ws(&passage.text), source, url, rating));
    }
    if let Some(index) = llms {
        if !passages.iter().any(|p| p.source.as_deref() == Some("llms_txt")) && !index.passages.is_empty() {
            let text = normalize_ws(&index.passages[0]);
            markdown.push_str(&format!("\n\n> {}\n>\n> — llms.txt ({})", text, index.url));
        }
    }
    let count = passages.len() + usize::from(llms.is_some());
    Some(ResultAttachment { title: title.to_string(), url: url.to_string(), markdown, passages: count })
}

fn own_text(node: &scraper::node::Node) -> String {
    match node { scraper::node::Node::Text(t) => t.text.to_string(), _ => String::new() }
}

fn is_hidden_element(el: &scraper::element_ref::ElementRef, include_chrome: bool) -> bool {
    let tag = el.value().name().to_ascii_lowercase();
    if matches!(tag.as_str(), "script" | "style" | "noscript" | "svg" | "iframe" | "form" | "nav" | "aside" | "dialog" | "button" | "select" | "option" | "canvas" | "template") { return true; }
    if !include_chrome && matches!(tag.as_str(), "header" | "footer") { return true; }
    let role = el.value().attr("role").unwrap_or("").to_ascii_lowercase();
    if matches!(role.as_str(), "navigation" | "banner" | "contentinfo" | "dialog" | "alertdialog" | "search") { return true; }
    let attrs = ["class", "id"].iter().filter_map(|a| el.value().attr(a)).collect::<Vec<_>>().join(" ").to_ascii_lowercase();
    if attrs.is_empty() { return false; }
    let tokens: Vec<&str> = attrs.split(|c: char| !c.is_alphanumeric() && c != '-' && c != '_').filter(|s| !s.is_empty()).collect();
    tokens.iter().any(|token| matches!(*token,
        "cookie-banner" | "cookie-consent" | "cookie-notice" | "consent-banner" | "advert" | "advertisement" | "ads" | "sidebar" | "navbar" | "nav-menu" | "site-header" | "site-footer" | "share-buttons" | "social-share" | "newsletter" | "subscribe" | "promo" | "breadcrumb" | "breadcrumbs" | "skip-link" | "modal" | "popup"))
}

fn render_children(el: &scraper::element_ref::ElementRef, out: &mut String, base: &Option<url::Url>, include_chrome: bool) {
    for child in el.children() {
        if let Some(child_el) = scraper::element_ref::ElementRef::wrap(child) {
            render_element(&child_el, out, base, include_chrome);
        } else {
            let text = own_text(child.value());
            if !text.trim().is_empty() { out.push_str(&normalize_ws(&text)); out.push(' '); }
        }
    }
}

fn render_element(el: &scraper::element_ref::ElementRef, out: &mut String, base: &Option<url::Url>, include_chrome: bool) {
    if is_hidden_element(el, include_chrome) { return; }
    let tag = el.value().name().to_ascii_lowercase();
    match tag.as_str() {
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
            let level = tag[1..].parse::<usize>().unwrap_or(2).clamp(1, 6);
            out.push_str("\n\n");
            out.push_str(&"#".repeat(level));
            out.push(' ');
            let mut inner = String::new();
            render_children(el, &mut inner, base, include_chrome);
            out.push_str(inner.trim());
            out.push_str("\n\n");
        }
        "p" => { out.push_str("\n\n"); render_children(el, out, base, include_chrome); out.push_str("\n\n"); }
        "br" => out.push('\n'),
        "hr" => out.push_str("\n\n"),
        "blockquote" => {
            out.push_str("\n\n> ");
            let mut inner = String::new();
            render_children(el, &mut inner, base, include_chrome);
            out.push_str(&normalize_ws(&inner));
            out.push_str("\n\n");
        }
        "li" => { out.push_str("\n- "); render_children(el, out, base, include_chrome); out.push('\n'); }
        "ul" | "ol" => { out.push_str("\n"); render_children(el, out, base, include_chrome); out.push('\n'); }
        "a" => {
            let mut inner = String::new();
            render_children(el, &mut inner, base, include_chrome);
            let label = normalize_ws(&inner);
            let href = el.value().attr("href").unwrap_or("");
            let resolved = base.as_ref().and_then(|b| b.join(href).ok()).map(|u| u.to_string()).unwrap_or_default();
            if !label.is_empty() && (resolved.starts_with("http://") || resolved.starts_with("https://")) {
                out.push_str(&format!("[{}]({})", label, resolved));
            } else { out.push_str(&label); }
        }
        "strong" | "b" => { out.push_str("**"); render_children(el, out, base, include_chrome); out.push_str("**"); }
        "em" | "i" => { out.push('*'); render_children(el, out, base, include_chrome); out.push('*'); }
        "code" => { out.push(tick()); render_children(el, out, base, include_chrome); out.push(tick()); }
        "pre" => {
            out.push_str("\n\n");
            out.push_str(&code_fence());
            out.push('\n');
            render_children(el, out, base, include_chrome);
            out.push('\n');
            out.push_str(&code_fence());
            out.push_str("\n\n");
        }
        "tr" => {
            let mut cells = Vec::new();
            for cell in el.children() {
                if let Some(cell_el) = scraper::element_ref::ElementRef::wrap(cell) {
                    if matches!(cell_el.value().name().to_ascii_lowercase().as_str(), "td" | "th") {
                        let mut inner = String::new();
                        render_children(&cell_el, &mut inner, base, include_chrome);
                        let inner = normalize_ws(&inner.replace("**", "").replace('*', "").replace(tick(), " "));
                        if !inner.is_empty() { cells.push(inner); }
                    }
                }
            }
            if !cells.is_empty() { out.push_str(&format!("\n| {} |\n", cells.join(" | "))); }
        }
        "table" | "tbody" | "thead" | "tfoot" | "div" | "section" | "article" | "main" | "body" | "html" | "figure" | "figcaption" | "details" | "summary" | "dl" | "dt" | "dd" => {
            render_children(el, out, base, include_chrome);
            if matches!(tag.as_str(), "div" | "section" | "article" | "p" | "figure" | "figcaption") { out.push_str("\n"); }
        }
        "img" | "picture" | "source" | "video" | "audio" => {}
        _ => render_children(el, out, base, include_chrome),
    }
}

fn meta_content(doc: &Html, attr: &str, value: &str) -> Option<String> {
    let selector = Selector::parse(&format!("meta[{attr}=\"{value}\"]")).ok()?;
    doc.select(&selector).next().and_then(|el| el.value().attr("content")).map(|s| normalize_ws(s)).filter(|s| !s.is_empty())
}

pub fn html_to_markdown(html: &str, base_url: Option<&str>, _max_chars: usize) -> ExtractedPage {
    let document = Html::parse_document(html);
    let title_sel = Selector::parse("title").unwrap();
    let h1_sel = Selector::parse("h1").unwrap();
    let main_sel = Selector::parse("main, article, [role=main]").unwrap();
    let canonical_sel = Selector::parse("link[rel=canonical]").unwrap();
    let base = base_url.and_then(|raw| url::Url::parse(raw).ok());
    let title = document.select(&title_sel).next().map(|e| normalize_ws(&e.text().collect::<Vec<_>>().join(" ")))
        .filter(|s| !s.is_empty())
        .or_else(|| document.select(&h1_sel).next().map(|e| normalize_ws(&e.text().collect::<Vec<_>>().join(" "))))
        .unwrap_or_default();
    let mut markdown = String::new();
    let mut best_root: Option<scraper::element_ref::ElementRef> = None;
    let mut best_len = 0usize;
    for candidate in document.select(&main_sel) {
        let text = candidate.text().collect::<Vec<_>>().join(" ");
        let len = normalize_ws(&text).chars().count();
        let tag_bonus = if candidate.value().name().eq_ignore_ascii_case("main") { 100 } else { 0 };
        if len + tag_bonus > best_len { best_len = len + tag_bonus; best_root = Some(candidate); }
    }
    if let Some(root) = best_root {
        if root.text().collect::<Vec<_>>().join(" ").chars().count() > 80 { render_element(&root, &mut markdown, &base, false); }
    }
    if normalize_ws(&markdown).chars().count() < 80 {
        if let Some(body) = document.select(&Selector::parse("body").unwrap()).next() {
            markdown.clear();
            render_element(&body, &mut markdown, &base, false);
        }
    }
    if normalize_ws(&markdown).chars().count() < 80 {
        // App-style pages keep visible text in header/footer landmarks;
        // accept chrome text only when nothing else extracted.
        if let Some(body) = document.select(&Selector::parse("body").unwrap()).next() {
            markdown.clear();
            render_element(&body, &mut markdown, &base, true);
        }
    }
    let markdown = clean_markdown(&markdown, true);
    let final_url = document.select(&canonical_sel).next().and_then(|e| e.value().attr("href")).and_then(|href| base.as_ref().and_then(|b| b.join(href).ok())).map(|u| u.to_string());
    let site_name = meta_content(&document, "property", "og:site_name").or_else(|| base.as_ref().and_then(|u| u.host_str()).map(str::to_string));
    let description = meta_content(&document, "name", "description").or_else(|| meta_content(&document, "property", "og:description"));
    let author = meta_content(&document, "name", "author");
    let published_date = meta_content(&document, "property", "article:published_time").or_else(|| meta_content(&document, "name", "date"));
    let mut chunks = chunk_markdown(&markdown, 620);
    let mut passages = select_passages(&mut chunks, "", "", 3, "page", base_url);
    let _ = &mut passages;
    ExtractedPage {
        url: base_url.unwrap_or_default().to_string(),
        final_url,
        title,
        site_name,
        author,
        published_date,
        description,
        markdown: markdown.chars().take(400_000).collect(),
        chunks,
        passages,
        llms_txt: Vec::new(),
        fetch_error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_structured_short_lines_and_long_mentions_of_challenges() {
        let rows = (0..40).map(|i| format!("Country {i}  tariff {}", i + 10)).collect::<Vec<_>>().join("\n");
        assert!(!is_junk_text(&rows));
        assert!(!clean_markdown(&rows, true).is_empty());
        let article = format!("{}\nTroubleshooting: enable javascript, access denied, or 404 not found can indicate configuration problems.", "This documentation explains how to configure and maintain a reliable service. ".repeat(30));
        assert!(!is_junk_text(&article));
        assert!(!clean_markdown(&article, true).is_empty());
        assert!(is_junk_text("Access denied. Please enable JavaScript and cookies before accessing this protected website."));
    }

    #[test]
    fn preserves_code_and_table_context_in_bounded_passages() {
        let raw = "# Rates\n\nCountry tariff schedule for international postal delivery and customs charges.\n\n| Country | Tariff |\n| --- | ---: |\n| Canada | 12 dollars |\n| France | 18 dollars |\n| Kenya | 25 dollars |\n\n# Example\n\n```rust\nlet tariff = calculate_rate(12);\nprintln!(\"{tariff}\");\n```\n";
        let cleaned = clean_markdown(raw, true);
        assert!(cleaned.contains("```rust\nlet tariff"));
        assert!(cleaned.contains("| --- | ---: |"));
        let mut chunks = chunk_markdown(&cleaned, 200);
        assert!(chunks.iter().any(|c| c.text.contains("Country: Canada") && c.text.contains("Tariff: 12 dollars")));
        assert!(chunks.iter().any(|c| c.text.contains("Country: France") && c.text.contains("Tariff: 18 dollars")));
        assert!(chunks.iter().any(|c| c.text.contains("```\nlet tariff") && c.text.contains("println!")));
        assert!(chunks.iter().all(|c| c.text.chars().count() <= 200));
        let passages = select_passages(&mut chunks, "country tariff", "", 4, "page", None);
        assert!(passages.iter().filter(|p| p.text.contains("Country:")).count() >= 2);
    }

    #[test]
    fn select_markdown_blocks_keeps_deep_relevant_sections() {
        let fence = String::from_utf8(vec![96u8; 3]).unwrap();
        let filler = "Generic background text about unrelated topics and history. ".repeat(30);
        let mut doc = String::from("# Title\n\nIntroduction paragraph.\n\n");
        for i in 0..12 {
            doc.push_str(&format!("## Section {i}\n\n{filler}\n\n"));
        }
        doc.push_str("## Retry-After\n\nServers SHOULD send Retry-After with delay seconds when throttling clients.\n\n");
        doc.push_str(&format!("{fence}\nlet x = retry_after();\n{fence}\n"));
        let out = select_markdown_blocks(&doc, "Retry-After header delay seconds throttling", "", 1500);
        assert!(out.chars().count() <= 1500, "len {}", out.chars().count());
        assert!(out.contains("Retry-After"), "deep section retained");
        assert!(out.contains("let x = retry_after();"), "code block retained intact");
        assert!(out.starts_with("# Title"), "intro retained first");
        let small = select_markdown_blocks("# A\n\nhello world this is a small doc\n", "anything", "", 1500);
        assert_eq!(small, "# A\n\nhello world this is a small doc\n");
    }
    #[test]
    fn select_markdown_blocks_keeps_deep_table_rows() {
        let mut doc = String::from("# T\n\n| Lang | Paradigm |\n| --- | --- |\n");
        for i in 0..60 { doc.push_str(&format!("| filler{i} | generic row {i} with some text |\n")); }
        doc.push_str("| targetlang | functional typed zzneedle paradigm |\n");
        let out = select_markdown_blocks(&doc, "zzneedle functional typed paradigm", "", 1200);
        assert!(out.chars().count() <= 1200, "len {}", out.chars().count());
        assert!(out.contains("zzneedle"), "deep table row retained: {out}");
    }
    #[test]
    fn best_passage_text_skips_dangling_fragments() {
        let mk = |t: &str| Passage { text: t.to_string(), ..Default::default() };
        let p1 = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega. ".repeat(2);
        let p2 = "zzneedle unique beginning of the second passage with distinctive wording here. ".repeat(4);
        let p1n = p1.split_whitespace().collect::<Vec<_>>().join(" ");
        // Budget fits p1 plus a short fragment of p2: fragment must be skipped.
        let out = best_passage_text(&[mk(&p1), mk(&p2)], p1n.chars().count() + 140);
        assert_eq!(out, p1n);
        assert!(!out.contains("zzneedle"));
        // Generous budget still truncates a long final passage at a word boundary.
        let p3 = "word ".repeat(200);
        let out3 = best_passage_text(&[mk(&p3)], 600);
        assert!(out3.chars().count() <= 600 && out3.ends_with('…'));
        // A budget that only fits a short fragment yields no fragment at all.
        assert_eq!(best_passage_text(&[mk(&p3)], 300), "");
    }
    #[test]
    fn cleans_boilerplate_and_rejects_bot_walls() {
        let html = "<html><head><title>Example Docs</title><meta name='description' content='A guide'></head><body><nav>Home Products Pricing Sign in</nav><main><h1>Install Guide</h1><p>Use the <strong>search</strong> endpoint with a query. It returns clean results.</p><aside class='cookie-banner'>Accept all cookies</aside><img src='x.png'><script>alert(1)</script></main><footer>Privacy Policy</footer></body></html>";
        let page = html_to_markdown(html, Some("https://docs.example.com/guide"), 12000);
        assert_eq!(page.title, "Example Docs");
        assert!(page.markdown.contains("# Install Guide"));
        assert!(page.markdown.contains("search"));
        assert!(!page.markdown.contains("Accept all cookies"));
        assert!(!page.markdown.contains("Products Pricing"));
        assert!(!page.markdown.contains("alert"));
        assert!(!is_junk_text(&page.markdown));
        assert!(is_junk_text("Checking your browser before accessing pmc.ncbi.nlm.nih.gov ... Enable JavaScript and cookies to continue."));
    }

    #[test]
    fn chrome_fallback_keeps_header_footer_content_when_body_is_empty() {
        let html = "<html><head><title>App</title></head><body><div id='root'><header><h1>todos</h1><input placeholder='What needs to be done?'></header><section class='main'></section><footer><p>Double-click to edit a todo. Created by the TodoMVC team.</p></footer></div></body></html>";
        let page = html_to_markdown(html, Some("https://example.com/"), 6000);
        assert!(page.markdown.contains("todos"), "markdown was: {}", page.markdown);
        assert!(page.markdown.contains("Double-click to edit a todo"));
    }
    #[test]
    fn short_pages_still_produce_chunks() {
        let md = "# todos\n\n- Double-click to edit a todo\n- Created by the TodoMVC team\n- Part of TodoMVC";
        let chunks = chunk_markdown(md, 620);
        assert!(!chunks.is_empty());
        assert!(chunks.iter().any(|c| c.text.contains("Double-click to edit a todo")));
        assert!(chunk_markdown("404", 620).is_empty());
        assert!(chunk_markdown("", 620).is_empty());
    }
    #[test]
    fn junk_text_keeps_short_real_pages() {
        assert!(!is_junk_text("Example Domain: this domain is for documentation examples."));
        assert!(is_junk_text("Home | Login"));
        assert!(is_junk_text("404"));
        assert!(is_junk_text(""));
        assert!(is_junk_text("Checking your browser ... Enable JavaScript to continue."));
        // Short real pages flow through clean_markdown instead of vanishing.
        let cleaned = clean_markdown("Example Domain\n\nThis domain is for use in illustrative examples in documents.", true);
        assert!(cleaned.contains("illustrative examples"), "cleaned: {cleaned}");
    }
    #[test]
    fn chunks_tabular_rows_with_header_context() {
        let csv = "Entity,Code,Year,Population\nBrazil,BRA,2020,208660845\nBrazil,BRA,2021,209550291\nCanada,CAN,2020,38000000\nA normal sentence, with commas, in prose here.";
        let mut chunks = chunk_markdown(csv, 400);
        let texts: Vec<&str> = chunks.iter().map(|c| c.text.as_str()).collect();
        assert!(texts.iter().any(|t| t.contains("Entity") && t.contains("Population")), "header chunk: {texts:?}");
        assert!(texts.iter().any(|t| t.contains("Population: 208660845") && t.contains("Year: 2020")), "row chunk: {texts:?}");
        assert!(texts.iter().any(|t| t.contains("normal sentence")), "prose preserved: {texts:?}");
        let passages = select_passages(&mut chunks, "Brazil population 2020", "", 2, "page", Some("https://example.com/data.csv"));
        assert!(passages.iter().any(|p| p.text.contains("208660845")), "passages: {passages:?}");
    }
    #[test]
    fn chunks_sections_skip_references_and_rank_query_passages() {
        let md = "# History\n\nAbia Warriors were founded in Umuahia in 1993 and play in the Nigerian league.\n\n## 2015-16 season\n\nThe team finished with 12 wins, 8 draws and 8 losses and won their last match in October.\n\n## References\n\nRetrieved from https://example.com/references.\n";
        let mut chunks = chunk_markdown(md, 400);
        assert!(chunks.iter().any(|c| c.section.as_deref().unwrap_or("").contains("2015-16 season")));
        assert!(!chunks.iter().any(|c| c.text.to_lowercase().contains("retrieved from")));
        let passages = select_passages(&mut chunks, "wins draws losses October last match", "", 2, "page", Some("https://example.com"));
        assert!(!passages.is_empty());
        assert!(passages[0].text.contains("October"));
        assert!(passages[0].score.unwrap_or(0.0) > 0.5);
    }

    #[test]
    fn parses_llms_txt_into_ranked_site_evidence() {
        let raw = "# Example Docs\n\n> Official documentation and API reference for Example search.\n\n## Search API\n\n- [Search endpoint](https://docs.example.com/search): Run a query and get clean snippets and attachments.\n- [Fetch endpoint](https://docs.example.com/fetch): Convert pages to markdown.\n";
        let doc = parse_llms_txt(raw, "https://docs.example.com/llms.txt", "search endpoint snippets", "", 12000).unwrap();
        assert_eq!(doc.title, "Example Docs");
        assert!(doc.summary.contains("Official documentation"));
        assert!(doc.passages.iter().any(|p| p.text.contains("Search endpoint")));
        assert!(doc.passages[0].score.unwrap_or(0.0) > 0.2);
    }

    #[test]
    fn strips_frontmatter_blockquotes_and_component_tags() {
        let raw = "---\nagent:\n  instructions: internal retrieval metadata\n---\n\n> ## Documentation Index\n> Fetch the complete documentation index at: https://docs.example/llms.txt\n\n# Improve Results\n\n> [!NOTE]\n> Use the purpose field to explain the task.\n\n## Related\n\n> [card] [Search API](https://docs.example/search)\n>\n> Read the pages behind the results.\n\nThis documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.\n";
        let cleaned = clean_markdown(raw, true);
        assert!(!cleaned.contains("internal retrieval metadata"));
        assert!(!cleaned.to_lowercase().contains("fetch the complete documentation index"));
        assert!(!cleaned.contains("[!NOTE]"));
        assert!(!cleaned.contains("[card]"));
        assert!(!cleaned.contains("built and hosted on"));
        assert!(cleaned.contains("# Improve Results"));
        assert!(cleaned.contains("Use the purpose field"));
        assert!(cleaned.contains("[Search API](https://docs.example/search)"));
        let chunks = chunk_markdown(&cleaned, 500);
        assert!(chunks.iter().all(|chunk| !chunk.text.starts_with('>')));
    }

    #[test]
    fn builds_clean_markdown_attachment_with_ratings() {
        let passages = vec![Passage {
            text: "The survey analyzes 134 papers published in 2026.".into(),
            section: Some("Results".into()), source: Some("page".into()),
            url: Some("https://example.com/paper".into()), score: Some(0.9), d1_relevance: Some(2.6),
        }];
        let llms = ResultLlms { url: "https://example.com/llms.txt".into(), title: "Index".into(), passages: vec!["Site index".into()], d1_relevance: Some(2.1) };
        let attachment = build_attachment("Paper", "https://example.com/paper", &passages, Some(&llms)).unwrap();
        assert!(attachment.markdown.contains("## Paper"));
        assert!(attachment.markdown.contains("D1.3 2.60/3"));
        assert!(attachment.markdown.contains("> The survey analyzes 134 papers"));
        assert!(!attachment.markdown.contains("Accept all cookies"));
    }
}
