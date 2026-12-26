//! Local MCP server. Agents reach Oxel two ways:
//!   • HTTP  POST http://127.0.0.1:<port>/mcp  with `Authorization: Bearer <token>` (Claude Code)
//!   • stdio `oxel mcp`, which forwards each line to that endpoint (Claude Desktop & other clients)
//! Each JSON-RPC body is handed to the webview, where the same tool code as the in-app agent runs.
use crate::config;
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Router,
};
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex, RwLock,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{oneshot, Notify, Semaphore};

const MAX_BODY_BYTES: usize = 8 * 1024 * 1024; // 8 MiB
const MAX_CONCURRENT_REQUESTS: usize = 16;
const RATE_LIMIT_WINDOW_SECS: u64 = 10;
const RATE_LIMIT_MAX_REQUESTS: usize = 120;
const READY_TIMEOUT_SECS: u64 = 120;
const UNREADY_PROBE_TIMEOUT_SECS: u64 = 4;

pub struct Bridge {
    next: AtomicU64,
    pending: Mutex<HashMap<u64, oneshot::Sender<String>>>,
    running: AtomicBool,
    webview_ready: AtomicBool,
    ready_notify: Notify,
    port: Mutex<u16>,
    token: RwLock<String>,
    inflight: Arc<Semaphore>,
    rate_window: Mutex<VecDeque<Instant>>,
}

impl Default for Bridge {
    fn default() -> Self {
        Self {
            next: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            running: AtomicBool::new(false),
            webview_ready: AtomicBool::new(false),
            ready_notify: Notify::new(),
            port: Mutex::new(0),
            token: RwLock::new(String::new()),
            inflight: Arc::new(Semaphore::new(MAX_CONCURRENT_REQUESTS)),
            rate_window: Mutex::new(VecDeque::new()),
        }
    }
}

impl Bridge {
    fn lock_pending(&self) -> std::sync::MutexGuard<'_, HashMap<u64, oneshot::Sender<String>>> {
        self.pending.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn lock_port(&self) -> std::sync::MutexGuard<'_, u16> {
        self.port.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn read_token(&self) -> String {
        self.token
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    fn set_token(&self, tok: String) {
        *self.token.write().unwrap_or_else(|e| e.into_inner()) = tok;
    }

    fn check_rate_limit(&self) -> bool {
        let now = Instant::now();
        let cutoff = now - Duration::from_secs(RATE_LIMIT_WINDOW_SECS);
        let mut q = self.rate_window.lock().unwrap_or_else(|e| e.into_inner());
        while q.front().is_some_and(|&t| t < cutoff) {
            q.pop_front();
        }
        if q.len() >= RATE_LIMIT_MAX_REQUESTS {
            return false;
        }
        q.push_back(now);
        true
    }

    fn mark_ready(&self) {
        if !self.webview_ready.swap(true, Ordering::AcqRel) {
            self.ready_notify.notify_waiters();
        }
    }
}

#[derive(Clone)]
struct Ctx {
    app: AppHandle,
}

#[derive(Serialize, Clone)]
struct McpRequest {
    id: u64,
    body: String,
}

/// Constant-time comparison against `expected` to prevent timing side channels on bearer tokens.
pub fn constant_time_eq(actual: &[u8], expected: &[u8]) -> bool {
    let mut diff: u8 = u8::from(actual.len() != expected.len());
    for (i, &b) in expected.iter().enumerate() {
        let a = actual.get(i).copied().unwrap_or(0);
        diff |= std::hint::black_box(a ^ b);
    }
    std::hint::black_box(diff) == 0
}

/// Blocks DNS rebinding by requiring `Host` to be strictly loopback (`127.0.0.1`, `localhost`, or `[::1]`).
pub fn valid_host(headers: &HeaderMap) -> bool {
    let Some(raw) = headers.get(header::HOST).and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let host_port = raw.trim();
    if let Some(rest) = host_port.strip_prefix("[::1]") {
        return rest.is_empty()
            || rest
                .strip_prefix(':')
                .is_some_and(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
    }
    let (host, port) = match host_port.split_once(':') {
        Some((h, p)) => (h, Some(p)),
        None => (host_port, None),
    };
    if let Some(p) = port {
        if p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
    }
    host.eq_ignore_ascii_case("127.0.0.1") || host.eq_ignore_ascii_case("localhost")
}

/// Requests from a browser carry an `Origin` header; legitimate MCP clients don't.
/// Also validates `Host` header (anti DNS-rebinding) and compares Bearer token in constant time.
pub fn authorized(headers: &HeaderMap, token: &str) -> Result<(), StatusCode> {
    if headers.contains_key(header::ORIGIN) {
        return Err(StatusCode::FORBIDDEN);
    }
    if !valid_host(headers) {
        return Err(StatusCode::FORBIDDEN);
    }
    if token.is_empty() {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let ok = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .is_some_and(|t| constant_time_eq(t.as_bytes(), token.as_bytes()));
    if ok {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

async fn health(State(ctx): State<Ctx>, headers: HeaderMap) -> Response {
    let bridge = ctx.app.state::<Bridge>();
    let token = bridge.read_token();
    if let Err(code) = authorized(&headers, &token) {
        return (code, "unauthorized").into_response();
    }
    let ready = bridge.webview_ready.load(Ordering::Acquire);
    let status = if ready {
        StatusCode::OK
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    let mut resp = (
        status,
        [(header::CONTENT_TYPE, "application/json")],
        format!(r#"{{"ok":true,"ready":{ready}}}"#),
    )
        .into_response();
    resp.headers_mut()
        .insert("x-oxel-mcp", HeaderValue::from_static("1"));
    resp
}

async fn handle(State(ctx): State<Ctx>, headers: HeaderMap, body: Bytes) -> Response {
    let bridge = ctx.app.state::<Bridge>();
    let token = bridge.read_token();
    if let Err(code) = authorized(&headers, &token) {
        return (code, "unauthorized").into_response();
    }
    if !bridge.check_rate_limit() {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, "1")],
            "Too many MCP requests",
        )
            .into_response();
    }
    let Ok(_permit) = bridge.inflight.clone().try_acquire_owned() else {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, "1")],
            "Oxel MCP bridge is busy; retry shortly",
        )
            .into_response();
    };

    // Wait briefly if the webview listener is still booting to avoid losing the first request.
    if !bridge.webview_ready.load(Ordering::Acquire) {
        let _ = tokio::time::timeout(
            Duration::from_millis(500),
            bridge.ready_notify.notified(),
        )
        .await;
    }

    let id = bridge.next.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    bridge.lock_pending().insert(id, tx);
    let body_str = String::from_utf8_lossy(&body).into_owned();

    if ctx
        .app
        .emit(
            "mcp-request",
            McpRequest {
                id,
                body: body_str,
            },
        )
        .is_err()
    {
        bridge.lock_pending().remove(&id);
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            [(header::RETRY_AFTER, "1")],
            "Oxel window is not ready",
        )
            .into_response();
    }

    let is_ready = bridge.webview_ready.load(Ordering::Acquire);
    let wait_secs = if is_ready {
        READY_TIMEOUT_SECS
    } else {
        UNREADY_PROBE_TIMEOUT_SECS
    };

    match tokio::time::timeout(Duration::from_secs(wait_secs), rx).await {
        Ok(Ok(out)) if out.is_empty() => {
            bridge.mark_ready();
            StatusCode::ACCEPTED.into_response()
        }
        Ok(Ok(out)) => {
            bridge.mark_ready();
            ([(header::CONTENT_TYPE, "application/json")], out).into_response()
        }
        _ => {
            bridge.lock_pending().remove(&id);
            if !bridge.webview_ready.load(Ordering::Acquire) {
                (
                    StatusCode::SERVICE_UNAVAILABLE,
                    [(header::RETRY_AFTER, "1")],
                    "Oxel webview is still starting up",
                )
                    .into_response()
            } else {
                (
                    StatusCode::GATEWAY_TIMEOUT,
                    "Oxel did not answer in time (is a document window open?)",
                )
                    .into_response()
            }
        }
    }
}

/// Checks whether another live Oxel MCP instance already owns `port` so secondary windows
/// never overwrite `mcp.json` and hijack `oxel mcp` stdio traffic.
async fn is_oxel_running_on(port: u16, token: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_millis(300))
        .timeout(Duration::from_millis(500))
        .build()
    else {
        return false;
    };
    let Ok(resp) = client
        .get(format!("http://127.0.0.1:{port}/health"))
        .bearer_auth(token)
        .send()
        .await
    else {
        return false;
    };
    resp.headers()
        .get("x-oxel-mcp")
        .and_then(|v| v.to_str().ok())
        == Some("1")
}

pub fn candidate_ports(base: u16) -> Vec<u16> {
    let start = if base < 1024 { config::DEFAULT_PORT } else { base };
    (0..20u16).filter_map(|i| start.checked_add(i)).collect()
}

pub async fn serve(app: AppHandle) {
    let mut cfg = match config::load_or_create() {
        Ok(c) => c,
        Err(e) => {
            eprintln!("oxel: cannot initialize MCP config: {e}");
            return;
        }
    };

    let original_port = cfg.port;
    let mut listener = None;
    let mut bound_port = cfg.port;

    for port in candidate_ports(cfg.port) {
        if let Ok(l) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
            listener = Some(l);
            bound_port = port;
            break;
        }
    }

    let Some(listener) = listener else {
        eprintln!("oxel: no free port for MCP");
        return;
    };

    if bound_port != original_port {
        // Only update `mcp.json` if the original port is NOT owned by another live Oxel instance.
        if !is_oxel_running_on(original_port, &cfg.token).await {
            cfg.port = bound_port;
            let _ = config::save(&cfg);
        }
    }

    {
        let b = app.state::<Bridge>();
        *b.lock_port() = bound_port;
        b.set_token(cfg.token);
        b.running.store(true, Ordering::Release);
    }

    let ctx = Ctx { app: app.clone() };
    let router = Router::new()
        .route(
            "/mcp",
            post(handle).get(|| async { StatusCode::METHOD_NOT_ALLOWED }),
        )
        .route("/health", get(health))
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .with_state(ctx);

    let _ = axum::serve(listener, router).await;
    app.state::<Bridge>().running.store(false, Ordering::Release);
}

#[tauri::command]
pub fn mcp_ready(state: tauri::State<'_, Bridge>) {
    state.mark_ready();
}

#[tauri::command]
pub fn mcp_respond(state: tauri::State<'_, Bridge>, id: u64, body: String) {
    state.mark_ready();
    if let Some(tx) = state.lock_pending().remove(&id) {
        let _ = tx.send(body);
    }
}

#[derive(Serialize)]
pub struct McpInfo {
    running: bool,
    ready: bool,
    url: String,
    token: String,
    exe: String,
}

fn build_mcp_info(state: &Bridge, fallback_port: u16, token: String) -> McpInfo {
    let port = *state.lock_port();
    let effective_port = if port == 0 { fallback_port } else { port };
    McpInfo {
        running: state.running.load(Ordering::Acquire),
        ready: state.webview_ready.load(Ordering::Acquire),
        url: format!("http://127.0.0.1:{effective_port}/mcp"),
        token,
        exe: std::env::current_exe()
            .map(|p| p.display().to_string())
            .unwrap_or_default(),
    }
}

#[tauri::command]
pub fn mcp_info(state: tauri::State<'_, Bridge>) -> Result<McpInfo, String> {
    let live_tok = state.read_token();
    let cfg = config::load_or_create()?;
    let tok = if live_tok.is_empty() {
        cfg.token
    } else {
        live_tok
    };
    Ok(build_mcp_info(&state, cfg.port, tok))
}

#[tauri::command]
pub fn rotate_mcp_token(state: tauri::State<'_, Bridge>) -> Result<McpInfo, String> {
    let mut cfg = config::load_or_create()?;
    let port = *state.lock_port();
    if port >= 1024 {
        cfg.port = port;
    }
    cfg.token = config::generate_token();
    config::save(&cfg)?;
    state.set_token(cfg.token.clone());
    Ok(build_mcp_info(&state, cfg.port, cfg.token))
}

fn spawn_gui_detached() {
    let Ok(exe) = std::env::current_exe() else {
        return;
    };
    let mut cmd = std::process::Command::new(exe);
    // Critical: never inherit stdio pipes into the GUI/WebView2 process!
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        cmd.creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS);
    }
    let _ = cmd.spawn();
}

/// `oxel mcp`: newline-delimited JSON-RPC on stdin/stdout, forwarded to the running app.
/// Launches the app detached when it is not running yet.
pub fn mcp_stdio() -> i32 {
    let rt = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("oxel mcp: runtime init failed: {e}");
            return 1;
        }
    };
    rt.block_on(async {
        use tokio::io::{AsyncBufReadExt, BufReader};
        let client = match reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(125))
            .build()
        {
            Ok(c) => c,
            Err(e) => {
                eprintln!("oxel mcp: http client init failed: {e}");
                return 1;
            }
        };

        let mut lines = BufReader::new(tokio::io::stdin()).lines();
        let mut out = tokio::io::stdout();
        let mut launched = false;
        let mut connected_once = false;

        loop {
            let line = match lines.next_line().await {
                Ok(Some(l)) => l,
                Ok(None) => return 0, // clean EOF
                Err(e) => {
                    eprintln!("oxel mcp: stdin read error: {e}");
                    return 1;
                }
            };
            if line.trim().is_empty() {
                continue;
            }

            // Parse incoming JSON-RPC line; return standard `-32700` Parse Error on invalid JSON.
            let parsed = match serde_json::from_str::<serde_json::Value>(&line) {
                Ok(v) => v,
                Err(e) => {
                    let err_json = rpc_parse_error(&format!("Invalid JSON: {e}"));
                    if let Err(io_err) = write_stdout_line(&mut out, &err_json).await {
                        return if io_err.kind() == std::io::ErrorKind::BrokenPipe {
                            0
                        } else {
                            1
                        };
                    }
                    continue;
                }
            };
            let id = parsed.get("id").cloned();

            let mut reply: Option<String> = None;
            const MAX_ATTEMPTS: usize = 60;
            for attempt in 0..MAX_ATTEMPTS {
                let cfg = match config::load_or_create() {
                    Ok(c) => c,
                    Err(e) => {
                        reply = id.as_ref().map(|id| rpc_error(id, &format!("Oxel config error: {e}")));
                        break;
                    }
                };
                let res = client
                    .post(format!("http://127.0.0.1:{}/mcp", cfg.port))
                    .bearer_auth(&cfg.token)
                    .header("content-type", "application/json")
                    .body(line.clone())
                    .send()
                    .await;
                match res {
                    Ok(r) if r.status() == reqwest::StatusCode::ACCEPTED => {
                        connected_once = true;
                        break;
                    }
                    Ok(r) if r.status().is_success() => {
                        connected_once = true;
                        reply = r.text().await.ok();
                        break;
                    }
                    Ok(r)
                        if (r.status() == reqwest::StatusCode::SERVICE_UNAVAILABLE
                            || r.status() == reqwest::StatusCode::TOO_MANY_REQUESTS
                            || (r.status() == reqwest::StatusCode::GATEWAY_TIMEOUT && !connected_once))
                            && attempt + 1 < MAX_ATTEMPTS => {}
                    Ok(r) => {
                        let msg = r.text().await.unwrap_or_default();
                        reply = id.as_ref().map(|id| rpc_error(id, &format!("Oxel: {msg}")));
                        break;
                    }
                    Err(_) if attempt + 1 < MAX_ATTEMPTS => {
                        if !launched {
                            launched = true;
                            spawn_gui_detached();
                        }
                    }
                    Err(_) => {
                        reply = id.as_ref().map(|id| {
                            rpc_error(id, "Oxel is not running. Open the Oxel app and try again")
                        });
                        break;
                    }
                }
                let delay_ms = (250 + (attempt as u64 * 50)).min(750);
                tokio::time::sleep(Duration::from_millis(delay_ms)).await;
            }

            if let (Some(r), Some(_)) = (reply, id) {
                if let Err(io_err) = write_stdout_line(&mut out, &r).await {
                    return if io_err.kind() == std::io::ErrorKind::BrokenPipe {
                        0
                    } else {
                        1
                    };
                }
            }
        }
    })
}

async fn write_stdout_line(
    out: &mut tokio::io::Stdout,
    payload: &str,
) -> Result<(), std::io::Error> {
    use tokio::io::AsyncWriteExt;
    out.write_all(payload.trim_end().as_bytes()).await?;
    out.write_all(b"\n").await?;
    out.flush().await
}

fn rpc_error(id: &serde_json::Value, message: &str) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": { "code": -32000, "message": message }
    })
    .to_string()
}

fn rpc_parse_error(message: &str) -> String {
    serde_json::json!({
        "jsonrpc": "2.0",
        "id": serde_json::Value::Null,
        "error": { "code": -32700, "message": message }
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn constant_time_eq_works() {
        assert!(constant_time_eq(b"oxl_abc123", b"oxl_abc123"));
        assert!(!constant_time_eq(b"oxl_abc123", b"oxl_abc124"));
        assert!(!constant_time_eq(b"oxl_abc", b"oxl_abc123"));
        assert!(!constant_time_eq(b"", b"a"));
    }

    #[test]
    fn auth_and_host_rules() {
        let mut h = HeaderMap::new();
        // Missing Host header -> 403 Forbidden (anti DNS-rebinding)
        assert_eq!(authorized(&h, "t"), Err(StatusCode::FORBIDDEN));

        // Disallowed Host -> 403 Forbidden
        h.insert(header::HOST, HeaderValue::from_static("evil.test:7428"));
        h.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer t"));
        assert_eq!(authorized(&h, "t"), Err(StatusCode::FORBIDDEN));

        // Valid Host + valid Bearer -> Ok
        h.insert(header::HOST, HeaderValue::from_static("127.0.0.1:7428"));
        assert_eq!(authorized(&h, "t"), Ok(()));
        assert_eq!(authorized(&h, "other"), Err(StatusCode::UNAUTHORIZED));

        // localhost and [::1] accepted
        h.insert(header::HOST, HeaderValue::from_static("localhost:7428"));
        assert_eq!(authorized(&h, "t"), Ok(()));
        h.insert(header::HOST, HeaderValue::from_static("[::1]:7428"));
        assert_eq!(authorized(&h, "t"), Ok(()));

        // Browser Origin header -> 403 Forbidden
        h.insert(header::ORIGIN, HeaderValue::from_static("https://evil.test"));
        assert_eq!(authorized(&h, "t"), Err(StatusCode::FORBIDDEN));
    }

    #[test]
    fn candidate_ports_never_overflow_u16() {
        let high = candidate_ports(65530);
        assert_eq!(high, vec![65530, 65531, 65532, 65533, 65534, 65535]);
        let low = candidate_ports(80);
        assert_eq!(low[0], config::DEFAULT_PORT);
        assert_eq!(low.len(), 20);
    }

    #[test]
    fn rpc_error_and_parse_error_shapes() {
        let v: serde_json::Value = serde_json::from_str(&rpc_error(&serde_json::json!(7), "x")).unwrap();
        assert_eq!(v["id"], 7);
        assert_eq!(v["error"]["code"], -32000);
        assert_eq!(v["error"]["message"], "x");

        let p: serde_json::Value = serde_json::from_str(&rpc_parse_error("bad json")).unwrap();
        assert!(p["id"].is_null());
        assert_eq!(p["error"]["code"], -32700);
    }
}
