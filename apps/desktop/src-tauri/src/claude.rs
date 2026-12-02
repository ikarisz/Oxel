//! Transport for the Anthropic SDK running in the webview: the SDK's `fetch` is routed here,
//! Rust adds the key from the keychain and streams the response back over a Channel.
use base64::Engine;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use tauri::ipc::Channel;

const ALLOWED_BASES: [&str; 4] = [
    "https://api.anthropic.com/",
    "https://api.openai.com/",
    "https://generativelanguage.googleapis.com/",
    "https://openrouter.ai/api/",
];

#[derive(Deserialize)]
pub struct FetchReq {
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(tag = "k", rename_all = "lowercase")]
pub enum Ev {
    Head { status: u16, headers: Vec<(String, String)> },
    Chunk { b64: String },
    End,
    Error { message: String },
}

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| reqwest::Client::builder().user_agent(concat!("Oxel/", env!("CARGO_PKG_VERSION"))).build().expect("http client"))
}

/// Only official AI provider endpoints are reachable; auth headers from the webview are dropped.
pub fn allowed(url: &str) -> bool {
    ALLOWED_BASES.iter().any(|b| url.starts_with(b))
}

#[tauri::command]
pub async fn claude_fetch(req: FetchReq, on: Channel<Ev>) -> Result<(), String> {
    if !allowed(&req.url) {
        return Err(format!("blocked request to {}", req.url));
    }
    let key = crate::secrets::api_key().ok_or("No API key. Add one in BYOK / Settings")?;
    let method = reqwest::Method::from_bytes(req.method.as_bytes()).map_err(|e| e.to_string())?;
    let mut rb = client().request(method, &req.url);
    for (k, v) in &req.headers {
        let lk = k.to_ascii_lowercase();
        if lk == "x-api-key" || lk == "authorization" || lk == "host" || lk == "content-length" {
            continue;
        }
        rb = rb.header(k, v);
    }
    if req.url.starts_with("https://api.anthropic.com/") {
        rb = rb.header("x-api-key", key);
    } else {
        rb = rb.header("authorization", format!("Bearer {key}"));
    }
    if let Some(b) = req.body {
        rb = rb.body(b);
    }
    let res = match rb.send().await {
        Ok(r) => r,
        Err(e) => {
            let _ = on.send(Ev::Error { message: e.to_string() });
            return Ok(());
        }
    };
    let headers = res.headers().iter().filter_map(|(k, v)| Some((k.to_string(), v.to_str().ok()?.to_string()))).collect();
    on.send(Ev::Head { status: res.status().as_u16(), headers }).map_err(|e| e.to_string())?;
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        match chunk {
            Ok(b) => on.send(Ev::Chunk { b64: base64::engine::general_purpose::STANDARD.encode(&b) }).map_err(|e| e.to_string())?,
            Err(e) => {
                let _ = on.send(Ev::Error { message: e.to_string() });
                return Ok(());
            }
        }
    }
    let _ = on.send(Ev::End);
    Ok(())
}

#[cfg(test)]
mod tests {
    #[test]
    fn only_anthropic_api() {
        assert!(super::allowed("https://api.anthropic.com/v1/messages?beta=true"));
        assert!(!super::allowed("https://api.anthropic.com.evil.test/v1/messages"));
        assert!(!super::allowed("http://api.anthropic.com/v1/messages"));
        assert!(!super::allowed("https://example.com/"));
    }
}
