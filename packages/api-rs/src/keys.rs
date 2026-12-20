use std::fs::OpenOptions;
use std::io::Read;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;

#[derive(Debug, Clone, Default)]
pub struct LoadedKeys {
    pub tinyfish: Option<String>,
    pub ai: Option<String>,
    pub decision: Option<String>,
    pub tinyfish_source: Option<&'static str>,
    pub ai_source: Option<&'static str>,
    pub decision_source: Option<&'static str>,
}

fn valid_key(value: Option<&str>) -> Option<String> {
    let key = value?.trim();
    if key.is_empty() || key.len() > 512 || !key.bytes().all(|b| (0x21..=0x7e).contains(&b)) { return None; }
    Some(key.to_string())
}

enum KeyRead { Ok(String), Missing, Invalid }

fn read_owner_only(path: &Path) -> KeyRead {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return KeyRead::Missing,
        Err(_) => return KeyRead::Invalid,
    };
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > 1024 { return KeyRead::Invalid; }
    if meta.mode() & 0o077 != 0 { return KeyRead::Invalid; }
    let uid = unsafe { libc::getuid() };
    if meta.uid() != uid { return KeyRead::Invalid; }
    let mut options = OpenOptions::new();
    options.read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    let mut file = match options.open(path) { Ok(f) => f, Err(_) => return KeyRead::Invalid };
    match file.metadata() {
        Ok(m) if m.is_file() && m.len() <= 1024 && (m.mode() & 0o077) == 0 && m.uid() == uid => {}
        _ => return KeyRead::Invalid,
    }
    let mut bytes = Vec::with_capacity(1025);
    if file.take(1025).read_to_end(&mut bytes).is_err() || bytes.len() > 1024 { return KeyRead::Invalid; }
    let text = String::from_utf8(bytes).ok();
    match valid_key(text.as_deref()) { Some(v) => KeyRead::Ok(v), None => KeyRead::Invalid }
}

fn env_key(env: &std::collections::HashMap<String, String>, names: &[&str]) -> Option<String> {
    for name in names {
        if let Some(value) = env.get(*name) { if let Some(key) = valid_key(Some(value.as_str())) { return Some(key); } }
    }
    None
}

pub fn load_keys(tinyfish_file: &Path, ai_file: &Path, legacy_ai_file: &Path, decision_file: Option<&Path>, env: &std::collections::HashMap<String, String>) -> LoadedKeys {
    let tf_file = read_owner_only(tinyfish_file);
    let tf_env = match tf_file { KeyRead::Missing => env_key(env, &["TINYFISH_API_KEY"]), _ => None };
    let (tinyfish, tinyfish_source) = match tf_file {
        KeyRead::Ok(v) => (Some(v), Some("file")),
        _ if tf_env.is_some() => (tf_env, Some("env")),
        KeyRead::Invalid => (None, None),
        _ => (None, None),
    };

    let mut ai_file_result = read_owner_only(ai_file);
    if matches!(ai_file_result, KeyRead::Missing) && legacy_ai_file != ai_file {
        ai_file_result = read_owner_only(legacy_ai_file);
    }
    let ai_env = match ai_file_result { KeyRead::Missing => env_key(env, &["BIGGERFISH_AI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY"]), _ => None };
    let (ai, ai_source) = match ai_file_result {
        KeyRead::Ok(v) => (Some(v), Some("file")),
        _ if ai_env.is_some() => (ai_env, Some("env")),
        _ => (None, None),
    };

    let decision_result = match decision_file {
        Some(path) => read_owner_only(path),
        None => {
            // Default: reuse the legacy OpenRouter key for the Liquid decisions endpoint when present,
            // otherwise fall back to the generic AI key.
            let legacy = if legacy_ai_file != ai_file { read_owner_only(legacy_ai_file) } else { KeyRead::Missing };
            if matches!(legacy, KeyRead::Ok(_)) { legacy } else { KeyRead::Missing }
        }
    };
    let decision_env = match decision_result { KeyRead::Missing => env_key(env, &["BIGGERFISH_DECISION_API_KEY", "OPENROUTER_API_KEY"]), _ => None };
    let (decision, decision_source) = match decision_result {
        KeyRead::Ok(v) => (Some(v), Some("file")),
        _ if decision_env.is_some() => (decision_env, Some("env")),
        KeyRead::Invalid => (None, None),
        _ => match (&ai, ai_source) {
            (Some(key), Some(source)) => (Some(key.clone()), Some(source)),
            _ => (None, None),
        },
    };
    LoadedKeys { tinyfish, ai, decision, tinyfish_source, ai_source, decision_source }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn temp_file(name: &str, content: &str, mode: u32) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("bf-keys-test-{}-{}", std::process::id(), name));
        let _ = std::fs::create_dir_all(&dir);
        let path = dir.join("key");
        std::fs::write(&path, content).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode)).unwrap();
        path
    }

    #[test]
    fn loads_owner_only_files_and_supports_any_key_format() {
        let tf = temp_file("tf", "tf_test_key_123\n", 0o600);
        let ai = temp_file("ai", "sk-ant-or-openai-any-format-123\n", 0o600);
        let legacy = temp_file("legacy", "sk-or-v1-legacy12345\n", 0o600);
        let decision = temp_file("decision", "decision_key_123\n", 0o600);
        let mut env = std::collections::HashMap::new();
        env.insert("TINYFISH_API_KEY".into(), "env_key".into());
        let keys = load_keys(&tf, &ai, &legacy, Some(&decision), &env);
        assert_eq!(keys.tinyfish.as_deref(), Some("tf_test_key_123"));
        assert_eq!(keys.ai.as_deref(), Some("sk-ant-or-openai-any-format-123"));
        assert_eq!(keys.decision.as_deref(), Some("decision_key_123"));
        assert_eq!(keys.ai_source, Some("file"));
        let missing = std::env::temp_dir().join("bf-missing-key-file");
        let _ = std::fs::remove_file(&missing);
        let keys = load_keys(&missing, &missing, &missing, None, &env);
        assert_eq!(keys.tinyfish.as_deref(), Some("env_key"));
        assert_eq!(keys.tinyfish_source, Some("env"));
        assert!(keys.ai.is_none());
    }

    #[test]
    fn falls_back_from_ai_key_to_legacy_openrouter_file_and_env() {
        let missing = std::env::temp_dir().join("bf-missing-ai-key-file");
        let _ = std::fs::remove_file(&missing);
        let legacy = temp_file("legacy-fallback", "sk-or-v1-oldkey123\n", 0o600);
        let keys = load_keys(&missing, &missing, &legacy, None, &std::collections::HashMap::new());
        assert_eq!(keys.ai.as_deref(), Some("sk-or-v1-oldkey123"));
        assert_eq!(keys.decision.as_deref(), Some("sk-or-v1-oldkey123"));
        let mut env = std::collections::HashMap::new();
        env.insert("OPENAI_API_KEY".into(), "sk-proj-env-key".into());
        let keys = load_keys(&missing, &missing, &missing, None, &env);
        assert_eq!(keys.ai.as_deref(), Some("sk-proj-env-key"));
    }

    #[test]
    fn rejects_insecure_or_malformed_files_without_env_fallback() {
        let tf = temp_file("tf-bad-mode", "tf_test_key", 0o644);
        let or = temp_file("ai-bad", "bad key with spaces", 0o600);
        let mut env = std::collections::HashMap::new();
        env.insert("TINYFISH_API_KEY".into(), "env_key".into());
        env.insert("OPENAI_API_KEY".into(), "env_ai".into());
        let keys = load_keys(&tf, &or, &or, Some(&or), &env);
        assert!(keys.tinyfish.is_none());
        assert!(keys.ai.is_none());
        assert!(keys.tinyfish_source.is_none());
    }
}
