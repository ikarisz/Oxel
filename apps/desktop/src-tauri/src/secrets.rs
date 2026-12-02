//! The user's BYOK API key lives in the OS keychain (macOS Keychain, Windows Credential
//! Manager, Secret Service). It never crosses into the webview: claude.rs injects it per request.
use serde::Serialize;

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new("Oxel", "anthropic-api-key").map_err(|e| e.to_string())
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

pub fn api_key() -> Option<String> {
    entry()
        .ok()
        .and_then(|e| e.get_password().ok())
        .or_else(|| std::env::var("ANTHROPIC_API_KEY").ok())
        .or_else(|| std::env::var("OPENAI_API_KEY").ok())
        .or_else(|| std::env::var("GEMINI_API_KEY").ok())
        .filter(|k| !k.trim().is_empty())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyInfo {
    pub has_key: bool,
    pub provider: Option<&'static str>,
}

#[derive(Serialize)]
pub struct DetectedModel {
    pub id: String,
    pub name: String,
    pub provider: &'static str,
}

#[tauri::command]
pub fn key_status() -> bool {
    api_key().is_some()
}

#[tauri::command]
pub fn key_info() -> KeyInfo {
    match api_key() {
        Some(k) => KeyInfo { has_key: true, provider: Some(detect_provider(&k)) },
        None => KeyInfo { has_key: false, provider: None },
    }
}

#[tauri::command]
pub fn key_set(key: String) -> Result<KeyInfo, String> {
    let k = key.trim();
    if k.len() < 12 || k.chars().any(char::is_whitespace) {
        return Err("Invalid API key format".into());
    }
    entry()?.set_password(k).map_err(|e| e.to_string())?;
    Ok(KeyInfo { has_key: true, provider: Some(detect_provider(k)) })
}

#[tauri::command]
pub fn key_clear() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
pub async fn detect_models() -> Result<Vec<DetectedModel>, String> {
    let key = api_key().ok_or("No API key saved")?;
    let provider = detect_provider(&key);
    let client = reqwest::Client::builder()
        .user_agent(concat!("Oxel/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())?;

    let mut out = Vec::new();
    match provider {
        "anthropic" => {
            let res = client
                .get("https://api.anthropic.com/v1/models?limit=100")
                .header("x-api-key", &key)
                .header("anthropic-version", "2023-06-01")
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !res.status().is_success() {
                return Err(format!("Anthropic API returned {}", res.status()));
            }
            let body = res.text().await.map_err(|e| e.to_string())?;
            let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
            if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                for m in arr {
                    if let Some(id) = m.get("id").and_then(|x| x.as_str()) {
                        let name = m.get("display_name").and_then(|x| x.as_str()).unwrap_or(id);
                        out.push(DetectedModel { id: id.to_string(), name: name.to_string(), provider });
                    }
                }
            }
        }
        "google" => {
            let res = client
                .get(format!("https://generativelanguage.googleapis.com/v1beta/models?key={key}&pageSize=100"))
                .send()
                .await
                .map_err(|e| e.to_string())?;
            if !res.status().is_success() {
                return Err(format!("Google API returned {}", res.status()));
            }
            let body = res.text().await.map_err(|e| e.to_string())?;
            let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
            if let Some(arr) = v.get("models").and_then(|d| d.as_array()) {
                for m in arr {
                    let methods = m.get("supportedGenerationMethods").and_then(|x| x.as_array());
                    let can_gen = methods.is_some_and(|ms| ms.iter().any(|x| x.as_str() == Some("generateContent")));
                    if !can_gen {
                        continue;
                    }
                    if let Some(raw) = m.get("name").and_then(|x| x.as_str()) {
                        let id = raw.strip_prefix("models/").unwrap_or(raw);
                        if !id.contains("gemini") {
                            continue;
                        }
                        let name = m.get("displayName").and_then(|x| x.as_str()).unwrap_or(id);
                        out.push(DetectedModel { id: id.to_string(), name: name.to_string(), provider });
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
                .map_err(|e| e.to_string())?;
            if !res.status().is_success() {
                return Err(format!("OpenRouter API returned {}", res.status()));
            }
            let body = res.text().await.map_err(|e| e.to_string())?;
            let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
            if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                for m in arr {
                    if let Some(id) = m.get("id").and_then(|x| x.as_str()) {
                        let name = m.get("name").and_then(|x| x.as_str()).unwrap_or(id);
                        out.push(DetectedModel { id: id.to_string(), name: name.to_string(), provider });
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
                .map_err(|e| e.to_string())?;
            if !res.status().is_success() {
                return Err(format!("OpenAI API returned {}", res.status()));
            }
            let body = res.text().await.map_err(|e| e.to_string())?;
            let v: serde_json::Value = serde_json::from_str(&body).map_err(|e| e.to_string())?;
            if let Some(arr) = v.get("data").and_then(|d| d.as_array()) {
                for m in arr {
                    if let Some(id) = m.get("id").and_then(|x| x.as_str()) {
                        if !(id.starts_with("gpt-") || id.starts_with("o1") || id.starts_with("o3") || id.starts_with("o4") || id.starts_with("chatgpt-")) {
                            continue;
                        }
                        out.push(DetectedModel { id: id.to_string(), name: id.to_string(), provider });
                    }
                }
                out.sort_by(|a, b| a.id.cmp(&b.id));
            }
        }
    }
    Ok(out)
}
