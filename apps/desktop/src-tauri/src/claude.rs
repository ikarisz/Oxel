//! Transport for the AI SDK running in the webview: the SDK's `fetch` is routed here,
//! Rust validates the endpoint & method, injects ONLY the provider-matched key from the
//! OS keychain, disables redirects, enforces timeouts, supports abort/cancellation, and
//! streams the response back over a Tauri Channel.
use crate::secrets;
use base64::Engine;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::ipc::Channel;
use tokio::sync::oneshot;

const MAX_REQUEST_BODY_BYTES: usize = 32 * 1024 * 1024; // 32 MiB (base64 reference images)
const MAX_TOTAL_STREAM_SECS: u64 = 15 * 60; // 15 minutes absolute cap

#[derive(Default)]
pub struct ClaudeAbortRegistry {
    inflight: Mutex<HashMap<String, oneshot::Sender<()>>>,
}

impl ClaudeAbortRegistry {
    fn lock_map(&self) -> std::sync::MutexGuard<'_, HashMap<String, oneshot::Sender<()>>> {
        self.inflight.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn register(&self, id: String) -> oneshot::Receiver<()> {
        let (tx, rx) = oneshot::channel();
        let mut map = self.lock_map();
        if let Some(prev) = map.insert(id, tx) {
            let _ = prev.send(());
        }
        rx
    }

    fn remove(&self, id: &str) {
        self.lock_map().remove(id);
    }

    pub fn abort(&self, id: &str) -> bool {
        if let Some(tx) = self.lock_map().remove(id) {
            let _ = tx.send(());
            true
        } else {
            false
        }
    }

    pub fn abort_all(&self) -> usize {
        let mut map = self.lock_map();
        let count = map.len();
        for (_, tx) in map.drain() {
            let _ = tx.send(());
        }
        count
    }
}

struct AbortGuard<'a> {
    registry: &'a ClaudeAbortRegistry,
    id: String,
}

impl Drop for AbortGuard<'_> {
    fn drop(&mut self) {
        self.registry.remove(&self.id);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchReq {
    url: String,
    method: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
    #[serde(default, alias = "request_id")]
    request_id: Option<String>,
}

#[derive(Serialize, Clone)]
#[serde(tag = "k", rename_all = "lowercase")]
pub enum Ev {
    Head { status: u16, headers: Vec<(String, String)> },
    Chunk { b64: String },
    End,
    Error { message: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthMode {
    AnthropicKey,
    Bearer,
    GoogleApiKey,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedEndpoint {
    pub provider: &'static str,
    pub auth_mode: AuthMode,
}

fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(concat!("Oxel/", env!("CARGO_PKG_VERSION")))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(120))
            .build()
            .expect("http client")
    })
}

/// Validates target URL + HTTP method against the strict official AI provider endpoint
/// allowlist and binds it to the owning provider to prevent cross-provider key exfiltration.
pub fn validate_request(url_str: &str, method_str: &str) -> Result<ResolvedEndpoint, String> {
    if url_str.contains("..") {
        return Err("blocked request with path traversal".into());
    }
    let url = reqwest::Url::parse(url_str).map_err(|_| "invalid request URL".to_string())?;
    if url.scheme() != "https" {
        return Err("only HTTPS AI provider endpoints are allowed".into());
    }
    if !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return Err("blocked request with non-standard URL authority".into());
    }
    let method = method_str.trim().to_ascii_uppercase();
    if method != "POST" && method != "GET" {
        return Err(format!("blocked HTTP method: {method}"));
    }
    let host = url.host_str().ok_or("missing host")?;
    let path = url.path();

    // Prevent webview from sneaking an API key in query parameters.
    if url.query_pairs().any(|(k, _)| {
        let lk = k.to_ascii_lowercase();
        lk == "key" || lk == "api_key" || lk == "apikey" || lk == "token"
    }) {
        return Err("blocked API key in query string".into());
    }

    match host {
        "api.anthropic.com" => {
            let ok = (method == "POST" && (path == "/v1/messages" || path == "/v1/messages/count_tokens"))
                || (method == "GET" && path == "/v1/models");
            if ok {
                Ok(ResolvedEndpoint {
                    provider: "anthropic",
                    auth_mode: AuthMode::AnthropicKey,
                })
            } else {
                Err("blocked Anthropic endpoint path".into())
            }
        }
        "api.openai.com" => {
            let ok = (method == "POST" && (path == "/v1/chat/completions" || path == "/v1/responses"))
                || (method == "GET" && path == "/v1/models");
            if ok {
                Ok(ResolvedEndpoint {
                    provider: "openai",
                    auth_mode: AuthMode::Bearer,
                })
            } else {
                Err("blocked OpenAI endpoint path".into())
            }
        }
        "generativelanguage.googleapis.com" => {
            if method == "POST" && path == "/v1beta/openai/chat/completions" {
                Ok(ResolvedEndpoint {
                    provider: "google",
                    auth_mode: AuthMode::Bearer,
                })
            } else if (method == "POST"
                && path.starts_with("/v1beta/models/")
                && (path.ends_with(":generateContent") || path.ends_with(":streamGenerateContent")))
                || (method == "GET" && path == "/v1beta/models")
            {
                Ok(ResolvedEndpoint {
                    provider: "google",
                    auth_mode: AuthMode::GoogleApiKey,
                })
            } else {
                Err("blocked Google Gemini endpoint path".into())
            }
        }
        "openrouter.ai" => {
            let ok = (method == "POST" && path == "/api/v1/chat/completions")
                || (method == "GET" && path == "/api/v1/models");
            if ok {
                Ok(ResolvedEndpoint {
                    provider: "openrouter",
                    auth_mode: AuthMode::Bearer,
                })
            } else {
                Err("blocked OpenRouter endpoint path".into())
            }
        }
        _ => Err("blocked request to disallowed host".into()),
    }
}

fn is_forbidden_request_header(name_lower: &str) -> bool {
    matches!(
        name_lower,
        "x-api-key"
            | "x-goog-api-key"
            | "authorization"
            | "proxy-authorization"
            | "host"
            | "content-length"
            | "cookie"
            | "connection"
            | "transfer-encoding"
    )
}

#[tauri::command]
pub fn abort_claude_fetch(
    state: tauri::State<'_, ClaudeAbortRegistry>,
    request_id: String,
) -> bool {
    state.abort(&request_id)
}

#[tauri::command]
pub fn abort_all_claude_fetches(state: tauri::State<'_, ClaudeAbortRegistry>) -> usize {
    state.abort_all()
}

#[tauri::command]
pub async fn claude_fetch(
    state: tauri::State<'_, ClaudeAbortRegistry>,
    req: FetchReq,
    on: Channel<Ev>,
) -> Result<(), String> {
    let endpoint = validate_request(&req.url, &req.method)?;
    if let Some(ref b) = req.body {
        if b.len() > MAX_REQUEST_BODY_BYTES {
            return Err("request body exceeds 32 MiB limit".into());
        }
    }

    // Bind key strictly to the URL's provider so a saved Anthropic key can NEVER be sent
    // to OpenAI/Google/OpenRouter (or vice versa).
    let (key, _) = secrets::api_key_for_provider(endpoint.provider).ok_or_else(|| {
        format!(
            "No {} API key saved. Add one in BYOK / Settings",
            endpoint.provider
        )
    })?;

    let method = reqwest::Method::from_bytes(req.method.trim().as_bytes())
        .map_err(|e| secrets::scrub_error(&e.to_string(), &[&key]))?;

    let mut rb = client().request(method, &req.url);
    for (k, v) in &req.headers {
        let lk = k.to_ascii_lowercase();
        if is_forbidden_request_header(&lk) {
            continue;
        }
        rb = rb.header(k, v);
    }

    rb = match endpoint.auth_mode {
        AuthMode::AnthropicKey => rb.header("x-api-key", &key),
        AuthMode::Bearer => rb.header("authorization", format!("Bearer {key}")),
        AuthMode::GoogleApiKey => rb.header("x-goog-api-key", &key),
    };

    if let Some(b) = req.body {
        rb = rb.body(b);
    }

    let req_id = req
        .request_id
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("req_{}", uuid::Uuid::new_v4().simple()));
    let mut abort_rx = state.register(req_id.clone());
    let _guard = AbortGuard {
        registry: &state,
        id: req_id,
    };

    let deadline = tokio::time::Instant::now() + Duration::from_secs(MAX_TOTAL_STREAM_SECS);

    let res = tokio::select! {
        biased;
        _ = &mut abort_rx => {
            let _ = on.send(Ev::Error { message: "AbortError: Request cancelled".into() });
            return Ok(());
        }
        r = tokio::time::timeout_at(deadline, rb.send()) => match r {
            Ok(Ok(resp)) => resp,
            Ok(Err(e)) => {
                let _ = on.send(Ev::Error { message: secrets::sanitize_reqwest_error(e, &[&key]) });
                return Ok(());
            }
            Err(_) => {
                let _ = on.send(Ev::Error { message: "Request timed out".into() });
                return Ok(());
            }
        }
    };

    let headers = res
        .headers()
        .iter()
        .filter(|(k, _)| !k.as_str().eq_ignore_ascii_case("set-cookie"))
        .filter_map(|(k, v)| Some((k.to_string(), v.to_str().ok()?.to_string())))
        .collect();
    on.send(Ev::Head {
        status: res.status().as_u16(),
        headers,
    })
    .map_err(|e| e.to_string())?;

    let mut stream = res.bytes_stream();
    loop {
        tokio::select! {
            biased;
            _ = &mut abort_rx => {
                let _ = on.send(Ev::Error { message: "AbortError: Request cancelled".into() });
                return Ok(());
            }
            next = tokio::time::timeout_at(deadline, stream.next()) => match next {
                Ok(Some(Ok(b))) => {
                    on.send(Ev::Chunk {
                        b64: base64::engine::general_purpose::STANDARD.encode(&b),
                    })
                    .map_err(|e| e.to_string())?;
                }
                Ok(Some(Err(e))) => {
                    let _ = on.send(Ev::Error { message: secrets::sanitize_reqwest_error(e, &[&key]) });
                    return Ok(());
                }
                Ok(None) => {
                    let _ = on.send(Ev::End);
                    return Ok(());
                }
                Err(_) => {
                    let _ = on.send(Ev::Error { message: "Stream timed out".into() });
                    return Ok(());
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_provider_endpoints_and_methods() {
        assert_eq!(
            validate_request("https://api.anthropic.com/v1/messages?beta=true", "POST").unwrap(),
            ResolvedEndpoint {
                provider: "anthropic",
                auth_mode: AuthMode::AnthropicKey
            }
        );
        assert_eq!(
            validate_request("https://api.openai.com/v1/chat/completions", "POST").unwrap(),
            ResolvedEndpoint {
                provider: "openai",
                auth_mode: AuthMode::Bearer
            }
        );
        assert_eq!(
            validate_request(
                "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
                "POST"
            )
            .unwrap(),
            ResolvedEndpoint {
                provider: "google",
                auth_mode: AuthMode::Bearer
            }
        );
        assert_eq!(
            validate_request(
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent",
                "POST"
            )
            .unwrap(),
            ResolvedEndpoint {
                provider: "google",
                auth_mode: AuthMode::GoogleApiKey
            }
        );
        assert_eq!(
            validate_request("https://openrouter.ai/api/v1/chat/completions", "POST").unwrap(),
            ResolvedEndpoint {
                provider: "openrouter",
                auth_mode: AuthMode::Bearer
            }
        );
    }

    #[test]
    fn blocks_disallowed_hosts_methods_paths_and_query_keys() {
        assert!(validate_request("https://api.anthropic.com.evil.test/v1/messages", "POST").is_err());
        assert!(validate_request("http://api.anthropic.com/v1/messages", "POST").is_err());
        assert!(validate_request("https://example.com/", "GET").is_err());
        assert!(validate_request("https://api.anthropic.com/v1/messages", "DELETE").is_err());
        assert!(validate_request("https://api.openai.com/v1/files", "GET").is_err());
        assert!(validate_request("https://api.anthropic.com/v1/messages/../admin", "POST").is_err());
        assert!(validate_request(
            "https://generativelanguage.googleapis.com/v1beta/models?key=AIzaSecret",
            "GET"
        )
        .is_err());
    }

    #[test]
    fn abort_registry_cancels_inflight_request() {
        let reg = ClaudeAbortRegistry::default();
        let mut rx = reg.register("req-1".into());
        assert!(reg.abort("req-1"));
        assert!(!reg.abort("req-1"));
        assert!(rx.try_recv().is_ok());
    }
}
