//! Local MCP server. Agents reach Oxel two ways:
//!   • HTTP  POST http://127.0.0.1:<port>/mcp  with `Authorization: Bearer <token>` (Claude Code)
//!   • stdio `oxel mcp`, which forwards each line to that endpoint (Claude Desktop & other clients)
//! Each JSON-RPC body is handed to the webview, where the same tool code as the in-app agent runs.
use crate::config;
use axum::{
    body::Bytes,
    extract::State,
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::post,
    Router,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct Bridge {
    next: AtomicU64,
    pending: Mutex<HashMap<u64, oneshot::Sender<String>>>,
    running: AtomicBool,
    port: Mutex<u16>,
}

#[derive(Clone)]
struct Ctx {
    app: AppHandle,
    token: Arc<String>,
}

#[derive(Serialize, Clone)]
struct McpRequest {
    id: u64,
    body: String,
}

/// Requests from a browser carry an Origin header; legitimate MCP clients don't. Blocks
/// web pages (incl. DNS rebinding) from driving the app even if they guessed the token.
pub fn authorized(headers: &HeaderMap, token: &str) -> Result<(), StatusCode> {
    if headers.contains_key(header::ORIGIN) {
        return Err(StatusCode::FORBIDDEN);
    }
    let ok = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.strip_prefix("Bearer ").is_some_and(|t| t == token));
    if ok {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

async fn handle(State(ctx): State<Ctx>, headers: HeaderMap, body: Bytes) -> Response {
    if let Err(code) = authorized(&headers, &ctx.token) {
        return (code, "unauthorized").into_response();
    }
    let bridge = ctx.app.state::<Bridge>();
    let id = bridge.next.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    bridge.pending.lock().unwrap().insert(id, tx);
    let body = String::from_utf8_lossy(&body).into_owned();
    if ctx.app.emit("mcp-request", McpRequest { id, body }).is_err() {
        bridge.pending.lock().unwrap().remove(&id);
        return (StatusCode::SERVICE_UNAVAILABLE, "Oxel window is not ready").into_response();
    }
    match tokio::time::timeout(Duration::from_secs(300), rx).await {
        Ok(Ok(out)) if out.is_empty() => StatusCode::ACCEPTED.into_response(),
        Ok(Ok(out)) => ([(header::CONTENT_TYPE, "application/json")], out).into_response(),
        _ => {
            bridge.pending.lock().unwrap().remove(&id);
            (StatusCode::GATEWAY_TIMEOUT, "Oxel did not answer (is a document window open?)").into_response()
        }
    }
}

pub async fn serve(app: AppHandle) {
    let mut cfg = config::load_or_create();
    let mut listener = None;
    for port in cfg.port..cfg.port + 20 {
        if let Ok(l) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
            listener = Some(l);
            if port != cfg.port {
                cfg.port = port;
                config::save(&cfg);
            }
            break;
        }
    }
    let Some(listener) = listener else {
        eprintln!("oxel: no free port for MCP");
        return;
    };
    {
        let b = app.state::<Bridge>();
        *b.port.lock().unwrap() = cfg.port;
        b.running.store(true, Ordering::Relaxed);
    }
    let ctx = Ctx { app: app.clone(), token: Arc::new(cfg.token) };
    let router = Router::new().route("/mcp", post(handle).get(|| async { StatusCode::METHOD_NOT_ALLOWED })).with_state(ctx);
    let _ = axum::serve(listener, router).await;
    app.state::<Bridge>().running.store(false, Ordering::Relaxed);
}

#[tauri::command]
pub fn mcp_respond(state: tauri::State<'_, Bridge>, id: u64, body: String) {
    if let Some(tx) = state.pending.lock().unwrap().remove(&id) {
        let _ = tx.send(body);
    }
}

#[derive(Serialize)]
pub struct McpInfo {
    running: bool,
    url: String,
    token: String,
    exe: String,
}

#[tauri::command]
pub fn mcp_info(state: tauri::State<'_, Bridge>) -> McpInfo {
    let cfg = config::load_or_create();
    let port = *state.port.lock().unwrap();
    McpInfo {
        running: state.running.load(Ordering::Relaxed),
        url: format!("http://127.0.0.1:{}/mcp", if port == 0 { cfg.port } else { port }),
        token: cfg.token,
        exe: std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default(),
    }
}

/// `oxel mcp`: newline-delimited JSON-RPC on stdin/stdout, forwarded to the running app.
/// Launches the app when it is not running yet.
pub fn mcp_stdio() -> i32 {
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().expect("runtime");
    rt.block_on(async {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        let client = reqwest::Client::builder()
            .no_proxy()
            .build()
            .expect("http client");
        let mut lines = BufReader::new(tokio::io::stdin()).lines();
        let mut out = tokio::io::stdout();
        let mut launched = false;
        while let Ok(Some(line)) = lines.next_line().await {
            if line.trim().is_empty() {
                continue;
            }
            let id = serde_json::from_str::<serde_json::Value>(&line).ok().and_then(|v| v.get("id").cloned());
            let mut reply: Option<String> = None;
            for attempt in 0..40 {
                let cfg = config::load_or_create();
                let res = client
                    .post(format!("http://127.0.0.1:{}/mcp", cfg.port))
                    .bearer_auth(&cfg.token)
                    .header("content-type", "application/json")
                    .body(line.clone())
                    .send()
                    .await;
                match res {
                    Ok(r) if r.status() == reqwest::StatusCode::ACCEPTED => break,
                    Ok(r) if r.status().is_success() => {
                        reply = r.text().await.ok();
                        break;
                    }
                    Ok(r) if r.status() == reqwest::StatusCode::SERVICE_UNAVAILABLE && attempt < 39 => {}
                    Ok(r) => {
                        let msg = r.text().await.unwrap_or_default();
                        reply = id.as_ref().map(|id| rpc_error(id, &format!("Oxel: {msg}")));
                        break;
                    }
                    Err(_) if attempt < 39 => {
                        if !launched {
                            launched = true;
                            if let Ok(exe) = std::env::current_exe() {
                                let _ = std::process::Command::new(exe).spawn();
                            }
                        }
                    }
                    Err(_) => {
                        reply = id.as_ref().map(|id| rpc_error(id, "Oxel is not running. Open the Oxel app and try again"));
                        break;
                    }
                }
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
            if let (Some(r), Some(_)) = (reply, id) {
                let _ = out.write_all(r.trim_end().as_bytes()).await;
                let _ = out.write_all(b"\n").await;
                let _ = out.flush().await;
            }
        }
        0
    })
}

fn rpc_error(id: &serde_json::Value, message: &str) -> String {
    serde_json::json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": message } }).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn auth_rules() {
        let mut h = HeaderMap::new();
        assert_eq!(authorized(&h, "t"), Err(StatusCode::UNAUTHORIZED));
        h.insert(header::AUTHORIZATION, HeaderValue::from_static("Bearer t"));
        assert_eq!(authorized(&h, "t"), Ok(()));
        assert_eq!(authorized(&h, "other"), Err(StatusCode::UNAUTHORIZED));
        h.insert(header::ORIGIN, HeaderValue::from_static("https://evil.test"));
        assert_eq!(authorized(&h, "t"), Err(StatusCode::FORBIDDEN));
    }

    #[test]
    fn rpc_error_shape() {
        let v: serde_json::Value = serde_json::from_str(&rpc_error(&serde_json::json!(7), "x")).unwrap();
        assert_eq!(v["id"], 7);
        assert_eq!(v["error"]["message"], "x");
    }
}
