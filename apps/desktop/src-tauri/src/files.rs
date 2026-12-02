//! Binary file I/O for documents and exports. Paths come from native open/save dialogs
//! or from an agent the user connected over MCP.
use tauri::ipc::{InvokeBody, Request, Response};

#[tauri::command]
pub async fn read_file(path: String) -> Result<Response, String> {
    tokio::fs::read(&path).await.map(Response::new).map_err(|e| format!("{path}: {e}"))
}

/// Body = raw bytes, header `x-path` = destination (percent-encoded).
#[tauri::command]
pub async fn write_file(request: Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .ok_or("missing x-path header")?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw bytes".into());
    };
    if let Some(parent) = std::path::Path::new(&path).parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
    }
    tokio::fs::write(&path, bytes).await.map_err(|e| format!("{path}: {e}"))
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    #[test]
    fn decodes_paths() {
        assert_eq!(super::percent_decode("C%3A%5Cx%20y%2Fa.png"), "C:\\x y/a.png");
        assert_eq!(super::percent_decode("%E0%B8%81.pxl"), "ก.pxl");
        assert_eq!(super::percent_decode("plain"), "plain");
    }
}
