//! The user's BYOK API keys live in the OS keychain (macOS Keychain, Windows Credential
//! Manager, Secret Service), stored separately per provider. Keys never cross into the
//! webview: `claude.rs` injects the provider-matched key per request.
use crate::config;
use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf, time::Duration};

pub const PROVIDERS: [&str; 4] = ["anthropic", "openai", "google", "openrouter"];
const LEGACY_ENTRY: &str = "anthropic-api-key";
const MAX_MODELS_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct KeyPrefs {
    active_provider: Option<String>,
    /// Explicit opt-in only: `key_clear` always resets this to false so environment
    /// variables never silently resurrect a cleared API key.
    #[serde(default)]
    use_env_fallback: bool,
}

fn normalize_provider(p: &str) -> Option<&'static str> {
    match p.trim().to_ascii_lowercase().as_str() {
        "anthropic" => Some("anthropic"),
        "openai" => Some("openai"),
        "google" | "gemini" => Some("google"),
        "openrouter" => Some("openrouter"),
        _ => None,
    }
}

fn provider_entry_name(provider: &str) -> String {
    format!("api-key-{provider}")
}

fn entry_for(name: &str) -> Result<keyring::Entry, String> {
    keyring::Entry::new("Oxel", name).map_err(|e| format!("keychain error: {e}"))
}

fn prefs_path() -> Result<PathBuf, String> {
    Ok(config::config_dir()?.join("secrets.json"))
}

fn load_prefs() -> KeyPrefs {
    prefs_path()
        .ok()
        .and_then(|p| fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<KeyPrefs>(&b).ok())
        .unwrap_or_default()
}

fn save_prefs(prefs: &KeyPrefs) -> Result<(), String> {
    let p = prefs_path()?;
    let bytes = serde_json::to_vec_pretty(prefs).map_err(|e| e.to_string())?;
    config::atomic_write_sync(&p, &bytes, true)
}

pub fn detect_provider(key: &str) -> &'static str {
    let k = key.trim();
    if k.starts_with("sk-ant-") {
        "anthropic"
    } else if k.starts_with("AIza") {
        "google"
    } else if k.starts_with("sk-or-") {
        "openrouter"
    } else {
        "openai"
    }
}

fn read_keychain_entry(name: &str) -> Option<String> {
    entry_for(name)
        .ok()
        .and_then(|e| e.get_password().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn env_var_for_provider(provider: &str) -> Option<String> {
    let vars: &[&str] = match provider {
        "anthropic" => &["ANTHROPIC_API_KEY"],
        "openai" => &["OPENAI_API_KEY"],
        "google" => &["GEMINI_API_KEY", "GOOGLE_API_KEY"],
        "openrouter" => &["OPENROUTER_API_KEY"],
        _ => &[],
    };
    for v in vars {
        if let Ok(val) = std::env::var(v) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

/// Returns a saved key specifically bound to `provider` (keychain first, legacy migration if
/// provider matches, env var ONLY when `use_env_fallback` was explicitly enabled).
pub fn api_key_for_provider(provider: &str) -> Option<(String, &'static str)> {
    let p = normalize_provider(provider)?;
    if let Some(k) = read_keychain_entry(&provider_entry_name(p)) {
        return Some((k, "keychain"));
    }
    if let Some(legacy) = read_keychain_entry(LEGACY_ENTRY) {
        if detect_provider(&legacy) == p {
            return Some((legacy, "keychain"));
        }
    }
    let prefs = load_prefs();
    if prefs.use_env_fallback {
        if let Some(k) = env_var_for_provider(p) {
            return Some((k, "env"));
        }
    }
    None
}

fn saved_keychain_providers() -> Vec<&'static str> {
    let mut out = Vec::new();
    let legacy_provider = read_keychain_entry(LEGACY_ENTRY).map(|k| detect_provider(&k));
    for &p in &PROVIDERS {
        if read_keychain_entry(&provider_entry_name(p)).is_some() || legacy_provider == Some(p) {
            out.push(p);
        }
    }
    out
}

/// Returns the currently active `(key, provider, source)` tuple.
pub fn active_api_key() -> Option<(String, &'static str, &'static str)> {
    let prefs = load_prefs();
    if let Some(active) = prefs.active_provider.as_deref().and_then(normalize_provider) {
        if let Some((k, src)) = api_key_for_provider(active) {
            return Some((k, active, src));
        }
    }
    for &p in &PROVIDERS {
        if let Some(k) = read_keychain_entry(&provider_entry_name(p)) {
            return Some((k, p, "keychain"));
        }
    }
    if let Some(legacy) = read_keychain_entry(LEGACY_ENTRY) {
        let p = detect_provider(&legacy);
        return Some((legacy, p, "keychain"));
    }
    if prefs.use_env_fallback {
        for &p in &PROVIDERS {
            if let Some(k) = env_var_for_provider(p) {
                return Some((k, p, "env"));
            }
        }
    }
    None
}

/// Scrubs URL query strings and any plaintext API keys or bearer tokens from error messages
/// before returning them across IPC to the webview.
pub fn scrub_error(msg: &str, secrets: &[&str]) -> String {
    // 1. Strip query parameters from any embedded http(s) URLs first (before inserting `[REDACTED]`,
    //    which contains `]` and would otherwise terminate URL scanning early).
    let mut scrubbed = String::with_capacity(msg.len());
    let bytes = msg.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if msg[i..].starts_with("http://") || msg[i..].starts_with("https://") {
            let start = i;
            while i < bytes.len()
                && !bytes[i].is_ascii_whitespace()
                && !matches!(bytes[i], b')' | b']' | b'"' | b'\'' | b'>')
            {
                i += 1;
            }
            let url_slice = &msg[start..i];
            if let Some(q) = url_slice.find('?') {
                scrubbed.push_str(&url_slice[..q]);
                scrubbed.push_str("?[REDACTED]");
            } else {
                scrubbed.push_str(url_slice);
            }
        } else {
            let ch = msg[i..].chars().next().unwrap_or(' ');
            scrubbed.push(ch);
            i += ch.len_utf8();
        }
    }
    // 2. Replace any explicit secret literals.
    for &secret in secrets {
        if !secret.is_empty() {
            scrubbed = scrubbed.replace(secret, "[REDACTED]");
        }
    }
    // 3. Redact common API key prefixes if echoed by an upstream server.
    for prefix in ["sk-ant-", "sk-or-", "sk-proj-", "AIza"] {
        while let Some(pos) = scrubbed.find(prefix) {
            let mut end = pos + prefix.len();
            let sb = scrubbed.as_bytes();
            while end < sb.len() && (sb[end].is_ascii_alphanumeric() || matches!(sb[end], b'-' | b'_')) {
                end += 1;
            }
            scrubbed.replace_range(pos..end, "[REDACTED]");
        }
    }
    scrubbed
}

pub fn sanitize_reqwest_error(err: reqwest::Error, secrets: &[&str]) -> String {
    let cleaned = err.without_url().to_string();
    scrub_error(&cleaned, secrets)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    pub has_key: bool,
    pub provider: Option<&'static str>,
    pub saved_providers: Vec<&'static str>,
    pub env_fallback: bool,
    pub source: Option<&'static str>,
}

#[derive(Serialize)]
pub struct DetectedModel {
    pub id: String,
    pub name: String,
    pub provider: &'static str,
}

fn build_key_info() -> KeyInfo {
    let prefs = load_prefs();
    let saved_providers = saved_keychain_providers();
    match active_api_key() {
        Some((_, provider, source)) => KeyInfo {
            has_key: true,
            provider: Some(provider),
            saved_providers,
            env_fallback: prefs.use_env_fallback,
            source: Some(source),
        },
        None => KeyInfo {
            has_key: false,
            provider: None,
            saved_providers,
            env_fallback: prefs.use_env_fallback,
            source: None,
        },
    }
}

#[tauri::command]
pub fn key_status() -> bool {
    active_api_key().is_some()
}

#[tauri::command]
pub fn key_info() -> KeyInfo {
    build_key_info()
}

#[tauri::command]
pub fn key_set(key: String, provider: Option<String>) -> Result<KeyInfo, String> {
    let k = key.trim();
    if k.len() < 12 || k.chars().any(char::is_whitespace) {
        return Err("Invalid API key format".into());
    }
    let resolved_provider = match provider {
        Some(p) => normalize_provider(&p).ok_or_else(|| format!("Unsupported provider: {p}"))?,
        None => detect_provider(k),
    };
    entry_for(&provider_entry_name(resolved_provider))?
        .set_password(k)
        .map_err(|e| scrub_error(&e.to_string(), &[k]))?;

    let mut prefs = load_prefs();
    prefs.active_provider = Some(resolved_provider.to_string());
    save_prefs(&prefs)?;
    Ok(build_key_info())
}

#[tauri::command]
pub fn key_select_provider(provider: String) -> Result<KeyInfo, String> {
    let p = normalize_provider(&provider).ok_or_else(|| format!("Unsupported provider: {provider}"))?;
    if api_key_for_provider(p).is_none() {
        return Err(format!("No API key saved for {p}"));
    }
    let mut prefs = load_prefs();
    prefs.active_provider = Some(p.to_string());
    save_prefs(&prefs)?;
    Ok(build_key_info())
}

fn delete_keychain_entry(name: &str) -> Result<(), String> {
    match entry_for(name)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("keychain delete error: {e}")),
    }
}

#[tauri::command]
pub fn key_clear(provider: Option<String>) -> Result<(), String> {
    let mut prefs = load_prefs();
    match provider {
        Some(raw) => {
            let p = normalize_provider(&raw).ok_or_else(|| format!("Unsupported provider: {raw}"))?;
            delete_keychain_entry(&provider_entry_name(p))?;
            if let Some(legacy) = read_keychain_entry(LEGACY_ENTRY) {
                if detect_provider(&legacy) == p {
                    delete_keychain_entry(LEGACY_ENTRY)?;
                }
            }
            if prefs.active_provider.as_deref() == Some(p) {
                let remaining = saved_keychain_providers();
                prefs.active_provider = remaining.first().map(|s| (*s).to_string());
            }
        }
        None => {
            for &p in &PROVIDERS {
                delete_keychain_entry(&provider_entry_name(p))?;
            }
            delete_keychain_entry(LEGACY_ENTRY)?;
            prefs.active_provider = None;
            prefs.use_env_fallback = false;
        }
    }
    save_prefs(&prefs)?;
    Ok(())
}

#[tauri::command]
pub fn key_set_env_fallback(enabled: bool) -> Result<KeyInfo, String> {
    let mut prefs = load_prefs();
    prefs.use_env_fallback = enabled;
    save_prefs(&prefs)?;
    Ok(build_key_info())
}

async fn read_bounded_text(res: reqwest::Response, max_bytes: usize, secret: &str) -> Result<String, String> {
    let bytes = res
        .bytes()
        .await
        .map_err(|e| sanitize_reqwest_error(e, &[secret]))?;
    if bytes.len() > max_bytes {
        return Err("Upstream model list exceeded size limit".into());
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| "Upstream returned non-UTF-8 response".into())
}

#[tauri::command]
pub async fn detect_models(provider: Option<String>) -> Result<Vec<DetectedModel>, String> {
    let (key, resolved_provider) = match provider {
        Some(raw) => {
            let p = normalize_provider(&raw).ok_or_else(|| format!("Unsupported provider: {raw}"))?;
            let (k, _) = api_key_for_provider(p).ok_or_else(|| format!("No API key saved for {p}"))?;
            (k, p)
        }
        None => {
            let (k, p, _) = active_api_key().ok_or("No API key saved")?;
            (k, p)
        }
    };

    let client = reqwest::Client::builder()
        .user_agent(concat!("Oxel/", env!("CARGO_PKG_VERSION")))
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| sanitize_reqwest_error(e, &[&key]))?;

    let mut out = Vec::new();
    match resolved_provider {
        "anthropic" => {
            let res = client
                .get("https://api.anthropic.com/v1/models?limit=100")
                .header("x-api-key", &key)
                .header("anthropic-version", "2023-06-01")
                .send()
                .await
                .map_err(|e| sanitize_reqwest_error(e, &[&key]))?;
            if !res.status().is_success() {
                return Err(format!("Anthropic API returned {}", res.status()));
            }
            let body = read_bounded_text(res, MAX_MODELS_RESPONSE_BYTES, &key).await?;
            let v: serde_json::Value =
                serde_json::from_str(&body).map_err(|e| scrub_error(&e.to_string(), &[&key]))?;
            if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                for m in arr {
                    if let Some(id) = m.get("id").and_then(|x| x.as_str()) {
                        let name = m.get("display_name").and_then(|x| x.as_str()).unwrap_or(id);
                        out.push(DetectedModel {
                            id: id.to_string(),
                            name: name.to_string(),
                            provider: resolved_provider,
                        });
                    }
                }
            }
        }
        "google" => {
            // Pass Gemini API key via header (`x-goog-api-key`), never in URL query string.
            let res = client
                .get("https://generativelanguage.googleapis.com/v1beta/models?pageSize=100")
                .header("x-goog-api-key", &key)
                .send()
                .await
                .map_err(|e| sanitize_reqwest_error(e, &[&key]))?;
            if !res.status().is_success() {
                return Err(format!("Google API returned {}", res.status()));
            }
            let body = read_bounded_text(res, MAX_MODELS_RESPONSE_BYTES, &key).await?;
            let v: serde_json::Value =
                serde_json::from_str(&body).map_err(|e| scrub_error(&e.to_string(), &[&key]))?;
            if let Some(arr) = v.get("models").and_then(|d| d.as_array()) {
                for m in arr {
                    let methods = m.get("supportedGenerationMethods").and_then(|x| x.as_array());
                    let can_gen = methods
                        .is_some_and(|ms| ms.iter().any(|x| x.as_str() == Some("generateContent")));
                    if !can_gen {
                        continue;
                    }
                    if let Some(raw) = m.get("name").and_then(|x| x.as_str()) {
                        let id = raw.strip_prefix("models/").unwrap_or(raw);
                        if !id.contains("gemini") {
                            continue;
                        }
                        let name = m.get("displayName").and_then(|x| x.as_str()).unwrap_or(id);
                        out.push(DetectedModel {
                            id: id.to_string(),
                            name: name.to_string(),
                            provider: resolved_provider,
                        });
                    }
                }
            }
        }
        "openrouter" => {
            let res = client
                .get("https://openrouter.ai/api/v1/models")
                .header("Authorization", format!("Bearer {key}"))
                .send()
                .await
                .map_err(|e| sanitize_reqwest_error(e, &[&key]))?;
            if !res.status().is_success() {
                return Err(format!("OpenRouter API returned {}", res.status()));
            }
            let body = read_bounded_text(res, MAX_MODELS_RESPONSE_BYTES, &key).await?;
            let v: serde_json::Value =
                serde_json::from_str(&body).map_err(|e| scrub_error(&e.to_string(), &[&key]))?;
            if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                for m in arr {
                    if let Some(id) = m.get("id").and_then(|x| x.as_str()) {
                        let name = m.get("name").and_then(|x| x.as_str()).unwrap_or(id);
                        out.push(DetectedModel {
                            id: id.to_string(),
                            name: name.to_string(),
                            provider: resolved_provider,
                        });
                    }
                }
            }
        }
        _ => {
            let res = client
                .get("https://api.openai.com/v1/models")
                .header("Authorization", format!("Bearer {key}"))
                .send()
                .await
                .map_err(|e| sanitize_reqwest_error(e, &[&key]))?;
            if !res.status().is_success() {
                return Err(format!("OpenAI API returned {}", res.status()));
            }
            let body = read_bounded_text(res, MAX_MODELS_RESPONSE_BYTES, &key).await?;
            let v: serde_json::Value =
                serde_json::from_str(&body).map_err(|e| scrub_error(&e.to_string(), &[&key]))?;
            if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                for m in arr {
                    if let Some(id) = m.get("id").and_then(|x| x.as_str()) {
                        if !(id.starts_with("gpt-")
                            || id.starts_with("o1")
                            || id.starts_with("o3")
                            || id.starts_with("o4")
                            || id.starts_with("chatgpt-"))
                        {
                            continue;
                        }
                        out.push(DetectedModel {
                            id: id.to_string(),
                            name: id.to_string(),
                            provider: resolved_provider,
                        });
                    }
                }
                out.sort_by(|a, b| a.id.cmp(&b.id));
            }
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scrubs_url_queries_and_secrets() {
        let secret = "AIzaSyTestSecretKey123456";
        let raw = format!(
            "error sending request for url (https://generativelanguage.googleapis.com/v1beta/models?key={secret}&pageSize=100): connection reset"
        );
        let cleaned = scrub_error(&raw, &[secret]);
        assert!(!cleaned.contains(secret));
        assert!(!cleaned.contains("pageSize=100"));
        assert!(cleaned.contains("?[REDACTED]"));
    }

    #[test]
    fn scrubs_embedded_provider_tokens_even_without_explicit_list() {
        let raw = "upstream rejected sk-ant-api03-abcdef1234567890 and AIzaSyAbCdEfGhIj1234";
        let cleaned = scrub_error(raw, &[]);
        assert!(!cleaned.contains("sk-ant-"));
        assert!(!cleaned.contains("AIza"));
    }

    #[test]
    fn detects_all_providers() {
        assert_eq!(detect_provider("sk-ant-abc123456789"), "anthropic");
        assert_eq!(detect_provider("AIzaSy1234567890"), "google");
        assert_eq!(detect_provider("sk-or-v1-1234567890"), "openrouter");
        assert_eq!(detect_provider("sk-proj-1234567890"), "openai");
    }
}
