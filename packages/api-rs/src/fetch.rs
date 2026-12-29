use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::time::Duration;
use serde_json::Value;
use crate::extract::{chunk_markdown, clean_markdown, html_to_markdown, normalize_ws, parse_llms_txt, select_passages, ExtractedPage, LlmsDoc};
use crate::tinyfish::{tinyfetch_markdown, FetchResponse};

const PDF_MAX_BYTES: usize = 40 * 1024 * 1024;
const PAGE_MAX_BYTES: usize = 3 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct FetchedRaw {
    pub input_url: String,
    pub final_url: Option<String>,
    pub title: Option<String>,
    pub site_name: Option<String>,
    pub author: Option<String>,
    pub published_date: Option<String>,
    pub description: Option<String>,
    pub text: String,
    pub error: Option<String>,
}

pub fn parse_tinyfetch_response(response: &FetchResponse) -> (Vec<FetchedRaw>, Vec<(String, String)>) {
    let mut pages = Vec::new();
    for item in &response.results {
        let Some(obj) = item.as_object() else { continue; };
        let input_url = obj.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let final_url = obj.get("final_url").and_then(|v| v.as_str()).map(str::to_string);
        let text = obj.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let field = |key: &str| obj.get(key).and_then(|v| v.as_str()).map(str::to_string).filter(|s| !s.trim().is_empty());
        pages.push(FetchedRaw {
            input_url,
            final_url,
            title: field("title"),
            site_name: field("site_name"),
            author: field("author"),
            published_date: field("published_date"),
            description: field("description"),
            text,
            error: obj.get("error").and_then(|v| v.as_str()).map(str::to_string),
        });
    }
    let errors = response.errors.iter().filter_map(|item| {
        let obj = item.as_object()?;
        let url = obj.get("url").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let error = obj.get("error").and_then(|v| v.as_str()).unwrap_or("fetch_error").to_string();
        Some((url, error))
    }).collect();
    (pages, errors)
}

pub fn extracted_from_tinyfetch(raw: &FetchedRaw, query: &str, purpose: &str, max_chars: usize) -> Option<ExtractedPage> {
    if raw.text.trim().is_empty() { return None; }
    let cleaned = clean_markdown(&raw.text, true);
    if cleaned.is_empty() { return None; }
    let cleaned_title = pdf_title(&cleaned);
    let meta_title = raw.title.clone().filter(|s| !s.trim().is_empty());
    let title = if cleaned_title.is_empty() { meta_title.unwrap_or_default() }
        else if meta_title.as_ref().map(|m| m.contains("=>") || m.chars().filter(|c| !c.is_alphanumeric() && !c.is_whitespace()).count() > 4).unwrap_or(false) { cleaned_title }
        else { meta_title.unwrap_or(cleaned_title) };
    let mut chunks = chunk_markdown(&cleaned, 620);
    if chunks.is_empty() { return None; }
    let passages = select_passages(&mut chunks, query, purpose, 4, "page", Some(&raw.input_url));
    Some(ExtractedPage {
        url: raw.input_url.clone(),
        final_url: raw.final_url.clone(),
        title,
        site_name: raw.site_name.clone(),
        author: raw.author.clone(),
        published_date: raw.published_date.clone(),
        description: raw.description.clone(),
        markdown: cleaned.chars().take(400_000).collect(),
        chunks,
        passages,
        llms_txt: Vec::new(),
        fetch_error: None,
    })
}

fn normalize_host(raw: &str) -> String {
    raw.trim().trim_end_matches('.').to_ascii_lowercase()
}

pub fn llms_candidates_for_url(raw_url: &str) -> Vec<String> {
    let Ok(parsed) = url::Url::parse(raw_url) else { return Vec::new(); };
    if parsed.scheme() != "http" && parsed.scheme() != "https" { return Vec::new(); }
    let Some(host) = parsed.host_str() else { return Vec::new(); };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let port = parsed.port().map(|p| format!(":{p}")).unwrap_or_default();
    let origin = format!("{}://{}{}", parsed.scheme(), host, port);
    let mut out = Vec::new();
    out.push(format!("{origin}/llms.txt"));
    let path = parsed.path();
    if path.ends_with('/') {
        if path != "/" { out.push(format!("{origin}{path}llms.txt")); }
    } else if let Some((dir, last)) = path.rsplit_once('/') {
        let base = if dir == "/" { String::new() } else { dir.to_string() };
        if !base.is_empty() { out.push(format!("{origin}{base}/llms.txt")); }
        if !last.contains('.') && !last.is_empty() && !base.is_empty() {
            out.push(format!("{origin}{base}/{last}/llms.txt"));
        }
    }
    out.sort();
    out.dedup();
    out
}

pub fn llms_candidates(urls: &[String], max: usize) -> Vec<String> {
    let mut out = Vec::new();
    for url in urls {
        for candidate in llms_candidates_for_url(url) {
            if !out.contains(&candidate) { out.push(candidate); }
            if out.len() >= max { return out; }
        }
    }
    out
}

fn public_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    let (a, b, c) = (octets[0], octets[1], octets[2]);
    !(a == 0 || a == 10 || a == 127 || a >= 224 ||
        (a == 100 && (64..=127).contains(&b)) || (a == 169 && b == 254) ||
        (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168) ||
        (a == 192 && b == 0 && (c == 0 || c == 2)) ||
        (a == 192 && ((b == 31 && c == 196) || (b == 52 && c == 193) || (b == 175 && c == 48))) ||
        (a == 192 && b == 88 && c == 99) || (a == 198 && (b == 18 || b == 19)) ||
        (a == 198 && b == 51 && c == 100) || (a == 203 && b == 0 && c == 113))
}

pub fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => public_ipv4(v4),
        IpAddr::V6(v6) => public_ipv6(v6),
    }
}

fn public_ipv6(ip: Ipv6Addr) -> bool {
    let segments = ip.segments();
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() { return false; }
    if (segments[0] & 0xfe00) == 0xfc00 { return false; } // unique local
    if (segments[0] & 0xffc0) == 0xfe80 { return false; } // link local
    if segments[0] == 0x2001 && segments[1] == 0x0db8 { return false; } // documentation
    if let Some(v4) = ip.to_ipv4_mapped() { return public_ipv4(v4); }
    true
}

fn validate_public_url(raw: &str) -> Result<(url::Url, String, u16), String> {
    let Ok(parsed) = url::Url::parse(raw) else { return Err("url_denied".into()); };
    if parsed.scheme() != "http" && parsed.scheme() != "https" { return Err("url_denied".into()); }
    if !parsed.username().is_empty() || parsed.password().is_some() { return Err("url_denied".into()); }
    let Some(host) = parsed.host_str() else { return Err("url_denied".into()); };
    let host = normalize_host(host);
    if host.is_empty() || host.parse::<IpAddr>().is_ok() { return Err("url_denied".into()); }
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") || host.ends_with(".internal") || !host.contains('.') {
        return Err("url_denied".into());
    }
    let port = parsed.port().unwrap_or(if parsed.scheme() == "https" { 443 } else { 80 });
    if port != (if parsed.scheme() == "https" { 443 } else { 80 }) { return Err("url_denied".into()); }
    Ok((parsed, host, port))
}

async fn resolve_public(host: &str, port: u16) -> Result<SocketAddr, String> {
    let addrs = match tokio::time::timeout(Duration::from_millis(4000), tokio::net::lookup_host((host, port))).await {
        Ok(Ok(iter)) => iter.collect::<Vec<_>>(),
        Ok(Err(_)) => return Err("dns_failed".into()),
        Err(_) => return Err("dns_failed".into()),
    };
    if addrs.is_empty() { return Err("dns_failed".into()); }
    if addrs.iter().any(|a| !public_ip(a.ip())) { return Err("no_public_ip".into()); }
    let preferred = addrs.iter().find(|a| a.is_ipv4()).or_else(|| addrs.first()).copied().ok_or("dns_failed")?;
    Ok(preferred)
}

pub struct SafeResponse {
    pub final_url: String,
    pub status: u16,
    pub content_type: String,
    pub charset: Option<String>,
    pub body: Vec<u8>,
}

fn append_body_chunk(body: &mut Vec<u8>, chunk: &[u8], limit: usize, reject_oversize: bool) -> Result<bool, String> {
    if chunk.len() > limit.saturating_sub(body.len()) {
        if reject_oversize { return Err("pdf_too_large".into()); }
        body.extend_from_slice(&chunk[..limit.saturating_sub(body.len())]);
        return Ok(false);
    }
    body.extend_from_slice(chunk);
    Ok(true)
}

fn retryable_fetch_error(error: &str) -> bool {
    matches!(error, "timeout" | "network_error" | "response_error" | "http_429" | "http_500" | "http_502" | "http_503" | "http_504")
}

fn sniff_charset(bytes: &[u8]) -> Option<String> {
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).to_ascii_lowercase();
    let ci = head.find("charset")?;
    let rest = &head[ci + "charset".len()..];
    let eq = rest.find('=')?;
    let rest = rest[eq + 1..].trim_start().trim_start_matches(['"', '\'']);
    let tok: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')).collect();
    if tok.is_empty() { None } else { Some(tok) }
}

pub fn decode_html_bytes(bytes: &[u8], charset: Option<&str>) -> String {
    let label = charset.map(str::to_string).filter(|s| !s.trim().is_empty()).or_else(|| sniff_charset(bytes));
    if let Some(label) = label {
        if let Some(enc) = encoding_rs::Encoding::for_label(label.trim().as_bytes()) {
            return enc.decode(bytes).0.into_owned();
        }
    }
    String::from_utf8_lossy(bytes).into_owned()
}

pub async fn safe_get(raw_url: &str, timeout_ms: u64, max_bytes: usize) -> Result<SafeResponse, String> {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    for attempt in 0..2 {
        match safe_get_once(raw_url, deadline, max_bytes).await {
            Ok(response) => return Ok(response),
            Err(error) => {
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                if attempt == 0 && retryable_fetch_error(&error) && remaining > Duration::from_millis(700) {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    continue;
                }
                return Err(error);
            }
        }
    }
    Err("timeout".into())
}

async fn safe_get_once(raw_url: &str, deadline: tokio::time::Instant, max_bytes: usize) -> Result<SafeResponse, String> {
    let mut current = raw_url.to_string();
    for _hop in 0..5 {
        let (parsed, host, port) = validate_public_url(&current)?;
        let addr = tokio::time::timeout_at(deadline, resolve_public(&host, port)).await.map_err(|_| "timeout".to_string())??;
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() { return Err("timeout".into()); }
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(remaining)
            .resolve(&host, addr)
            .user_agent("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36")
            .build().map_err(|_| "network_error".to_string())?;
        let response = client.get(parsed).header("Accept", "text/html,application/xhtml+xml,application/pdf,text/plain,text/markdown;q=0.9,*/*;q=0.8")
            .header("Accept-Language", "en-US,en;q=0.9")
            .send().await.map_err(|e| if e.is_timeout() { "timeout".to_string() } else { "network_error".to_string() })?;
        let status = response.status();
        if status.is_redirection() {
            let Some(location) = response.headers().get("location").and_then(|v| v.to_str().ok()) else { return Err("redirect_denied".into()); };
            let base = url::Url::parse(&current).map_err(|_| "url_denied".to_string())?;
            let next = base.join(location).map_err(|_| "url_denied".to_string())?;
            current = next.to_string();
            continue;
        }
        if !status.is_success() { return Err(format!("http_{}", status.as_u16())); }
        let raw_content_type = response.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("");
        let content_type = raw_content_type.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        let charset = raw_content_type.split(';').skip(1).find_map(|p| p.trim().strip_prefix("charset=").map(|v| v.trim().trim_matches('"').to_string())).filter(|s| !s.is_empty());
        let mut limit = if max_bytes == PAGE_MAX_BYTES && content_type == "application/pdf" { PDF_MAX_BYTES } else { max_bytes };
        let mut body = Vec::new();
        let mut stream = response.bytes_stream();
        use futures_util::StreamExt;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|e| if e.is_timeout() { "timeout".to_string() } else { "response_error".to_string() })?;
            if max_bytes == PAGE_MAX_BYTES && body.is_empty() && chunk.starts_with(b"%PDF") { limit = PDF_MAX_BYTES; }
            if !append_body_chunk(&mut body, &chunk, limit, limit == PDF_MAX_BYTES)? { break; }
        }
        return Ok(SafeResponse { final_url: current, status: status.as_u16(), content_type, charset, body });
    }
    Err("redirect_denied".into())
}

async fn pdf_to_text(bytes: &[u8], timeout: Duration) -> Result<String, String> {
    let unique = format!("biggerfish-{}-{}.pdf", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    let path = std::env::temp_dir().join(unique);
    tokio::fs::write(&path, bytes).await.map_err(|_| "pdf_write_failed".to_string())?;
    let output = tokio::time::timeout(timeout, tokio::process::Command::new("pdftotext").kill_on_drop(true).arg("-q").arg(&path).arg("-").output()).await;
    let _ = tokio::fs::remove_file(&path).await;
    match output {
        Ok(Ok(result)) if result.status.success() => {
            let text = String::from_utf8_lossy(&result.stdout).to_string();
            if text.trim().is_empty() { Err("pdf_empty".into()) } else { Ok(text) }
        }
        Ok(Ok(_)) => Err("pdf_extract_failed".into()),
        Ok(Err(_)) => Err("pdf_extractor_missing".into()),
        Err(_) => Err("pdf_timeout".into()),
    }
}

use std::sync::OnceLock;

static RENDER_BIN: OnceLock<Option<String>> = OnceLock::new();
static RENDER_SEMAPHORE: OnceLock<tokio::sync::Semaphore> = OnceLock::new();

fn is_executable_path(path: &std::path::Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path).map(|m| m.is_file() && m.permissions().mode() & 0o111 != 0).unwrap_or(false)
}

fn render_bin() -> Option<String> {
    RENDER_BIN.get_or_init(|| {
        if let Ok(p) = std::env::var("BIGGERFISH_RENDER_BIN") {
            let p = p.trim().to_string();
            if !p.is_empty() && is_executable_path(std::path::Path::new(&p)) { return Some(p); }
        }
        let path = std::env::var_os("PATH")?;
        for dir in std::env::split_paths(&path) {
            for name in ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable"] {
                let cand = dir.join(name);
                if is_executable_path(&cand) { return Some(cand.to_string_lossy().into_owned()); }
            }
        }
        None
    }).clone()
}

pub fn render_enabled() -> bool {
    if let Ok(v) = std::env::var("BIGGERFISH_RENDER") {
        if matches!(v.trim().to_ascii_lowercase().as_str(), "off" | "false" | "0" | "no") { return false; }
    }
    render_bin().is_some()
}

fn looks_like_bot_wall(markdown: &str) -> bool {
    let head = markdown.get(..markdown.len().min(3000)).unwrap_or(markdown).to_ascii_lowercase();
    ["prove your humanity", "complete the challenge", "are you a robot", "verify you are human", "checking your browser", "attention required", "just a moment", "enable javascript and cookies", "let us know you are a real person", "unusual traffic"].iter().any(|p| head.contains(p))
}

fn looks_like_js_shell(html: &str, markdown_len: usize, chunks_empty: bool) -> bool {
    if !(markdown_len < 500 || chunks_empty) { return false; }
    let head = html.get(..html.len().min(65536)).unwrap_or(html).to_ascii_lowercase();
    head.contains("<script") || head.contains("noscript") || head.contains("id=\"root\"") || head.contains("id=\"app\"") || head.contains("__next_data__") || head.contains("data-reactroot")
}

async fn render_dom(raw_url: &str, timeout: Duration) -> Option<String> {
    let bin = render_bin()?;
    let (parsed, host, port) = validate_public_url(raw_url).ok()?;
    let addr = tokio::time::timeout(Duration::from_secs(4), resolve_public(&host, port)).await.ok()?.ok()?;
    let sem = RENDER_SEMAPHORE.get_or_init(|| tokio::sync::Semaphore::new(2));
    let _permit = sem.try_acquire().ok()?;
    let unique = format!("biggerfish-render-{}-{}", std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    let profile_dir = std::env::temp_dir().join(unique);
    tokio::fs::create_dir_all(&profile_dir).await.ok()?;
    let ip = addr.ip();
    let host_rule = format!("--host-resolver-rules=MAP {} {}", host, ip);
    let budget = timeout.as_millis().min(8000);
    let mut cmd = tokio::process::Command::new(&bin);
    cmd.args(["--headless=new", "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage", "--disable-extensions", "--mute-audio", "--hide-scrollbars", "--blink-settings=imagesEnabled=false", "--dump-dom"])
        .arg("--virtual-time-budget=".to_string() + &budget.to_string())
        .arg(format!("--user-data-dir={}", profile_dir.display()))
        .arg(&host_rule)
        .arg(parsed.as_str())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let mut child = match cmd.spawn() { Ok(c) => c, Err(e) => { eprintln!("[render] spawn failed for {host}: {e}"); return None; } };
    let mut out: Vec<u8> = Vec::new();
    let mut err_out: Vec<u8> = Vec::new();
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let read_done = tokio::time::timeout(timeout, async {
        use tokio::io::AsyncReadExt;
        match (&mut stdout, &mut stderr) {
            (Some(out_s), Some(err_s)) => { let mut out_take = out_s.take(16 * 1024 * 1024); let mut err_take = err_s.take(65536); let _ = tokio::join!(out_take.read_to_end(&mut out), err_take.read_to_end(&mut err_out)); }
            (Some(out_s), None) => { let _ = out_s.take(16 * 1024 * 1024).read_to_end(&mut out).await; }
            _ => {}
        }
    }).await;
    let _ = child.kill().await;
    let exit_status = child.wait().await.ok();
    let _ = tokio::fs::remove_dir_all(&profile_dir).await;
    if read_done.is_err() { eprintln!("[render] timeout rendering {host} ip={ip} budget_ms={budget} stderr_tail={:?}", &err_out[err_out.len().saturating_sub(400)..]); return None; }
    if out.is_empty() { eprintln!("[render] empty DOM for {host} ip={ip} budget_ms={budget} exit={exit_status:?} stderr_tail={:?}", &err_out[err_out.len().saturating_sub(400)..]); return None; }
    Some(String::from_utf8_lossy(&out).into_owned())
}
pub async fn fetch_native_page(url: &str, query: &str, purpose: &str, max_chars: usize, timeout_ms: u64) -> Result<ExtractedPage, String> {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);
    let is_pdf_url = url.split(['?', '#']).next().unwrap_or(url).to_ascii_lowercase().ends_with(".pdf");
    let fetched = safe_get(url, timeout_ms, if is_pdf_url { PDF_MAX_BYTES } else { PAGE_MAX_BYTES }).await;
    let response = match fetched {
        Ok(r) => r,
        Err(e) => {
            if e == "http_403" && !is_pdf_url && render_enabled() {
                let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
                if !remaining.is_zero() {
                    if let Some(dom) = render_dom(url, remaining).await {
                        let mut page = html_to_markdown(&dom, Some(url), max_chars);
                        if page.markdown.trim().is_empty() || page.chunks.is_empty() || looks_like_bot_wall(&page.markdown) { return Err(e); }
                        let mut chunks = std::mem::take(&mut page.chunks);
                        page.passages = select_passages(&mut chunks, query, purpose, 4, "page", Some(url));
                        page.chunks = chunks;
                        page.url = url.to_string();
                        return Ok(page);
                    }
                }
            }
            return Err(e);
        }
    };
    let content_type = response.content_type.as_str();
    let is_pdf = is_pdf_url || content_type == "application/pdf" || response.body.starts_with(b"%PDF");
    if is_pdf {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if remaining.is_zero() { return Err("pdf_timeout".into()); }
        let text = pdf_to_text(&response.body, remaining).await?;
        let cleaned = clean_markdown(&text, true);
        if cleaned.is_empty() { return Err("empty_content".into()); }
        let title = pdf_title(&cleaned);
        let mut chunks = chunk_markdown(&cleaned, 620);
        let passages = select_passages(&mut chunks, query, purpose, 4, "page", Some(&response.final_url));
        return Ok(ExtractedPage {
            url: url.to_string(),
            final_url: Some(response.final_url),
            title,
            site_name: None, author: None, published_date: None, description: None,
            markdown: cleaned.chars().take(400_000).collect(),
            chunks, passages, llms_txt: Vec::new(), fetch_error: None,
        });
    }
    let text = decode_html_bytes(&response.body, response.charset.as_deref());
    let is_html = content_type == "text/html" || content_type == "application/xhtml+xml" || (content_type.is_empty() && text.trim_start().starts_with('<'));
    let mut page = if is_html {
        html_to_markdown(&text, Some(&response.final_url), max_chars)
    } else {
        let cleaned = clean_markdown(&text, true);
        if cleaned.is_empty() { return Err("empty_content".into()); }
        let mut chunks = chunk_markdown(&cleaned, 620);
        let passages = select_passages(&mut chunks, query, purpose, 4, "page", Some(&response.final_url));
        ExtractedPage {
            url: url.to_string(),
            final_url: Some(response.final_url.clone()),
            title: cleaned.lines().find_map(|l| l.strip_prefix("# ").map(|s| s.trim().to_string())).unwrap_or_default(),
            site_name: None, author: None, published_date: None, description: None,
            markdown: cleaned.chars().take(400_000).collect(),
            chunks, passages, llms_txt: Vec::new(), fetch_error: None,
        }
    };
    if is_html && looks_like_js_shell(&text, page.markdown.chars().count(), page.chunks.is_empty()) && render_enabled() {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        if !remaining.is_zero() {
            if let Some(dom) = render_dom(&response.final_url, remaining).await {
                let rendered = html_to_markdown(&dom, Some(&response.final_url), max_chars);
                let adopt = crate::extract::page_richness(&rendered) > crate::extract::page_richness(&page) && !looks_like_bot_wall(&rendered.markdown);
                eprintln!("[render] shell {} native_md={} native_chunks={} rendered_md={} rendered_chunks={} adopted={adopt} dom_chars={} dom_head={:?}", response.final_url, page.markdown.chars().count(), page.chunks.len(), rendered.markdown.chars().count(), rendered.chunks.len(), dom.len(), dom.chars().take(160).collect::<String>());
                if adopt { page = rendered; }
            }
        }
    }
    if page.markdown.trim().is_empty() || page.chunks.is_empty() { return Err("empty_content".into()); }
    let mut chunks = std::mem::take(&mut page.chunks);
    page.passages = select_passages(&mut chunks, query, purpose, 4, "page", Some(&response.final_url));
    page.chunks = chunks;
    page.url = url.to_string();
    Ok(page)
}

fn pdf_title(cleaned: &str) -> String {
    if let Some(heading) = cleaned.lines().find_map(|l| l.strip_prefix("# ").map(str::trim).filter(|s| !s.is_empty() && !s.contains("=>") && s.chars().filter(|c| c.is_alphabetic()).count() * 2 >= s.chars().count())) {
        return heading.chars().take(200).collect();
    }
    // Best early line: several words, mostly alphabetic, not a field label.
    let mut best: Option<(i32, String)> = None;
    for (idx, raw) in cleaned.lines().map(str::trim).filter(|l| !l.is_empty()).take(25).enumerate() {
        let words = raw.split_whitespace().count();
        if !(3..=14).contains(&words) || raw.chars().count() > 110 || raw.ends_with(':') { continue; }
        let alpha = raw.chars().filter(|c| c.is_alphabetic()).count();
        if alpha * 2 < raw.chars().count() { continue; }
        let score = words as i32 - idx as i32 / 6;
        if best.as_ref().map(|(s, _)| score > *s).unwrap_or(true) { best = Some((score, raw.to_string())); }
    }
    if let Some((_, line)) = best { return line.chars().take(200).collect(); }
    cleaned.lines().map(str::trim).find(|s| s.chars().any(char::is_alphabetic)).unwrap_or("").chars().take(200).collect()
}

fn retry_llms_failure(error: &str) -> bool {
    matches!(error, "network_error" | "dns_failed" | "timeout" | "response_error" | "http_401" | "http_403" | "http_429" | "http_503")
}

pub async fn probe_llms_tinyfish(client: &reqwest::Client, urls: &[String], query: &str, purpose: &str, api_key: &str, endpoint: &str) -> (Vec<String>, Vec<LlmsDoc>) {
    let candidates = llms_candidates(urls, 8);
    if candidates.is_empty() { return (candidates, Vec::new()); }
    let mut docs = Vec::new();
    // Probe with a public-IP-pinned GET so 404 pages and HTML SPA fallbacks are not mistaken for llms.txt.
    let probes = candidates.iter().map(|candidate| safe_get(candidate, 2600, 320 * 1024));
    let results = futures_util::future::join_all(probes).await;
    let mut failed_candidates: Vec<String> = Vec::new();
    for (candidate, result) in candidates.iter().zip(results) {
        match result {
            Ok(response) => {
                let ct = response.content_type.as_str();
                if !(ct.starts_with("text/") || ct.is_empty()) { continue; }
                let text = decode_html_bytes(&response.body, response.charset.as_deref());
                let trimmed = text.trim_start();
                if trimmed.starts_with("<!doctype") || trimmed.starts_with("<html") || trimmed.starts_with("<?xml") { continue; }
                if let Some(doc) = parse_llms_txt(&text, candidate, query, purpose, 12000) { docs.push(doc); }
            }
            Err(error) if retry_llms_failure(&error) => failed_candidates.push(candidate.clone()),
            Err(_) => {},
        }
    }
    if docs.is_empty() && !failed_candidates.is_empty() {
        // TinyFetch can rescue hosts that reject direct requests; require real Markdown links to reject SPA fallbacks.
        if let Ok(resp) = tinyfetch_markdown(client, &failed_candidates, api_key, endpoint, 3500, 5500).await {
            let (pages, _) = parse_tinyfetch_response(&resp);
            for raw in pages {
                if raw.text.trim().is_empty() || !raw.text.contains("](") { continue; }
                if let Some(doc) = parse_llms_txt(&raw.text, &raw.input_url, query, purpose, 12000) { docs.push(doc); }
            }
        }
    }
    (candidates, docs)
}

#[cfg(test)]
mod reliability_tests {
    use super::*;
    #[test]
    fn llms_retry_only_transient_or_challenge_failures() {
        for error in ["network_error", "dns_failed", "timeout", "http_401", "http_403", "http_429", "http_503"] { assert!(retry_llms_failure(error), "{error}"); }
        for error in ["http_400", "http_404", "http_410", "url_denied", "no_public_ip", "redirect_denied"] { assert!(!retry_llms_failure(error), "{error}"); }
    }
    #[test]
    fn pdf_title_and_cap() {
        assert_eq!(PDF_MAX_BYTES, 40 * 1024 * 1024);
        assert_eq!(pdf_title("\n2024 Annual Financial Report\nMore content"), "2024 Annual Financial Report");
        assert_eq!(pdf_title("first line\n# Actual title"), "Actual title");
        assert_eq!(pdf_title("Stream:\nRFC:\nInternet Engineering Task Force (IETF)\n9110\nJune 2022\nR. Fielding, Ed."), "Internet Engineering Task Force (IETF)");
        let mut pdf = Vec::new();
        assert!(append_body_chunk(&mut pdf, b"1234", 4, true).unwrap());
        assert_eq!(append_body_chunk(&mut pdf, b"5", 4, true), Err("pdf_too_large".into()));
        assert_eq!(pdf, b"1234");
        let mut html = Vec::new();
        assert!(!append_body_chunk(&mut html, b"12345", 4, false).unwrap());
        assert_eq!(html, b"1234");
    }
    #[test]
    fn retryable_fetch_errors_are_transient_only() {
        for error in ["timeout", "network_error", "response_error", "http_429", "http_500", "http_502", "http_503", "http_504"] { assert!(retryable_fetch_error(error), "{error}"); }
        for error in ["http_403", "http_404", "http_410", "dns_failed", "url_denied", "empty_content", "redirect_denied"] { assert!(!retryable_fetch_error(error), "{error}"); }
    }
    #[test]
    fn decodes_declared_and_sniffed_charsets() {
        assert_eq!(decode_html_bytes(&[0xE9], Some("windows-1252")), "é");
        let doc = b"<html><head><meta charset=iso-8859-1></head><body>caf\xE9</body></html>";
        assert!(decode_html_bytes(doc, None).contains("café"));
        assert_eq!(decode_html_bytes("héllo".as_bytes(), None), "héllo");
    }
    #[test]
    fn js_shell_detection_needs_thin_markdown_and_markers() {
        let tiny_shell = "<html><body><div id=\"root\"></div><script src=\"bundle.js\"></script></body></html>";
        assert!(looks_like_js_shell(tiny_shell, 10, false));
        assert!(looks_like_js_shell(tiny_shell, 5000, true));
        assert!(!looks_like_js_shell(tiny_shell, 5000, false));
        assert!(!looks_like_js_shell("<p>hi</p>", 10, false));
    }
    #[test]
    fn bot_wall_challenge_text_is_rejected() {
        assert!(looks_like_bot_wall("# Prove your humanity\nWe\u{2019}re committed to safety. Complete the challenge below and let us know you are a real person."));
        assert!(looks_like_bot_wall("Attention Required! | Cloudflare"));
        assert!(!looks_like_bot_wall("## Results\nRust programming books for beginners"));
    }
}
