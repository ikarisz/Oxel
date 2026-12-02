//! The user's Anthropic API key lives in the OS keychain (macOS Keychain, Windows Credential
//! Manager, Secret Service). It never crosses into the webview: claude.rs injects it per request.

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new("Oxel", "anthropic-api-key").map_err(|e| e.to_string())
}

pub fn api_key() -> Option<String> {
    entry()
        .ok()
        .and_then(|e| e.get_password().ok())
        .or_else(|| std::env::var("ANTHROPIC_API_KEY").ok())
        .filter(|k| !k.trim().is_empty())
}

#[tauri::command]
pub fn key_status() -> bool {
    api_key().is_some()
}

#[tauri::command]
pub fn key_set(key: String) -> Result<(), String> {
    let k = key.trim();
    if !k.starts_with("sk-") {
        return Err("That does not look like an Anthropic API key (it should start with sk-)".into());
    }
    entry()?.set_password(k).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn key_clear() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
