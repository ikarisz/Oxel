//! Local configuration, safe app-data directories, atomic file writes, and MCP settings
//! shared by the desktop app and the `oxel mcp` stdio bridge.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub const DEFAULT_PORT: u16 = 7428;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct McpConfig {
    pub port: u16,
    pub token: String,
}

/// Returns the user-scoped Oxel configuration directory (never falls back to shared `/tmp`).
pub fn config_dir() -> Result<PathBuf, String> {
    let base = dirs::config_dir()
        .or_else(dirs::data_local_dir)
        .or_else(|| dirs::home_dir().map(|h| h.join(".config")))
        .ok_or_else(|| "Unable to determine user configuration directory".to_string())?;
    Ok(base.join("Oxel"))
}

/// Returns the user-scoped Oxel application data directory (for plugins, brushes, etc.).
pub fn data_dir() -> Result<PathBuf, String> {
    let base = dirs::data_local_dir()
        .or_else(dirs::config_dir)
        .or_else(|| dirs::home_dir().map(|h| h.join(".local").join("share")))
        .ok_or_else(|| "Unable to determine user data directory".to_string())?;
    Ok(base.join("Oxel"))
}

/// Ensure a directory exists with restricted permissions (`0700` on Unix).
pub fn ensure_private_dir(dir: &Path) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("create dir {}: {e}", dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Atomically writes `bytes` to `path` via a unique temp file in the same directory,
/// `sync_all()`, and atomic rename. On Unix, sets `0600` permissions when `private_mode` is true.
pub fn atomic_write_sync(path: &Path, bytes: &[u8], private_mode: bool) -> Result<(), String> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| format!("invalid target path: {}", path.display()))?;
    if private_mode {
        ensure_private_dir(parent)?;
    } else {
        fs::create_dir_all(parent).map_err(|e| format!("create dir {}: {e}", parent.display()))?;
    }

    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("file");
    let tmp_name = format!(".{file_name}.oxel-tmp-{}", uuid::Uuid::new_v4().simple());
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> Result<(), String> {
        let mut opts = fs::OpenOptions::new();
        opts.create_new(true).write(true);
        #[cfg(unix)]
        if private_mode {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let mut f = opts
            .open(&tmp_path)
            .map_err(|e| format!("create temp file {}: {e}", tmp_path.display()))?;
        f.write_all(bytes)
            .map_err(|e| format!("write temp file {}: {e}", tmp_path.display()))?;
        f.sync_all()
            .map_err(|e| format!("sync temp file {}: {e}", tmp_path.display()))?;
        drop(f);

        #[cfg(unix)]
        if private_mode {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
        }

        fs::rename(&tmp_path, path)
            .map_err(|e| format!("rename {} -> {}: {e}", tmp_path.display(), path.display()))?;
        Ok(())
    })();

    if write_res.is_err() {
        let _ = fs::remove_file(&tmp_path);
    }
    write_res
}

/// Async atomic file write using a blocking pool so `sync_all()` + rename never stalls Tokio.
pub async fn atomic_write_async(
    path: PathBuf,
    bytes: Vec<u8>,
    private_mode: bool,
) -> Result<(), String> {
    tokio::task::spawn_blocking(move || atomic_write_sync(&path, &bytes, private_mode))
        .await
        .map_err(|e| format!("write task failed: {e}"))?
}

/// Generate a fresh 256-bit MCP bearer token (`oxl_<64 hex>`).
pub fn generate_token() -> String {
    format!(
        "oxl_{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn mcp_path() -> Result<PathBuf, String> {
    Ok(config_dir()?.join("mcp.json"))
}

pub fn load() -> Option<McpConfig> {
    let p = mcp_path().ok()?;
    let bytes = fs::read(p).ok()?;
    let cfg: McpConfig = serde_json::from_slice(&bytes).ok()?;
    if cfg.token.trim().is_empty() || cfg.port < 1024 {
        return None;
    }
    Some(cfg)
}

pub fn save(c: &McpConfig) -> Result<(), String> {
    let p = mcp_path()?;
    let s = serde_json::to_vec_pretty(c).map_err(|e| e.to_string())?;
    atomic_write_sync(&p, &s, true)
}

/// Load existing `mcp.json` or create one atomically without racing concurrent instances.
pub fn load_or_create() -> Result<McpConfig, String> {
    if let Some(cfg) = load() {
        return Ok(cfg);
    }
    let p = mcp_path()?;
    if let Some(parent) = p.parent() {
        ensure_private_dir(parent)?;
    }

    let cfg = McpConfig {
        port: DEFAULT_PORT,
        token: generate_token(),
    };
    let bytes = serde_json::to_vec_pretty(&cfg).map_err(|e| e.to_string())?;

    // Try exclusive create first so two processes starting simultaneously cannot overwrite each other.
    let mut opts = fs::OpenOptions::new();
    opts.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    match opts.open(&p) {
        Ok(f) => {
            // Write via atomic temp+rename over our reserved slot so readers never see partial JSON.
            drop(f);
            atomic_write_sync(&p, &bytes, true)?;
            Ok(cfg)
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            // Another process won the race; retry reading briefly before replacing corrupt JSON.
            for _ in 0..5 {
                if let Some(existing) = load() {
                    return Ok(existing);
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            atomic_write_sync(&p, &bytes, true)?;
            Ok(cfg)
        }
        Err(_) => {
            atomic_write_sync(&p, &bytes, true)?;
            Ok(cfg)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_cleanly_without_leaving_temp() {
        let dir = std::env::temp_dir().join(format!("oxel-cfg-test-{}", uuid::Uuid::new_v4().simple()));
        let target = dir.join("test.json");
        atomic_write_sync(&target, b"first", true).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"first");
        atomic_write_sync(&target, b"second-payload", true).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"second-payload");

        let entries: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .collect();
        assert_eq!(entries.len(), 1, "no temp files should remain");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn generated_tokens_have_256_bit_hex_payload() {
        let t1 = generate_token();
        let t2 = generate_token();
        assert!(t1.starts_with("oxl_"));
        assert_eq!(t1.len(), 4 + 64);
        assert_ne!(t1, t2);
    }

    #[test]
    fn config_dir_is_not_temp_dir() {
        let d = config_dir().unwrap();
        assert!(!d.starts_with(std::env::temp_dir()));
    }
}
