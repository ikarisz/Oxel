//! Sandboxed binary & text file I/O, atomic saves, `.oxcel` brush/plugin packs,
//! Recent Works Gallery, and User Plugins / Brushes directories.
use crate::config;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    fs,
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{
    ipc::{InvokeBody, Request, Response},
    AppHandle,
};
use tauri_plugin_dialog::DialogExt;

const MAX_FILE_BYTES: usize = 128 * 1024 * 1024; // 128 MiB
const MAX_OXCEL_BYTES: usize = 8 * 1024 * 1024; // 8 MiB
const MAX_PLUGIN_BYTES: usize = 4 * 1024 * 1024; // 4 MiB
const MAX_THUMBNAIL_BYTES: usize = 256 * 1024; // 256 KiB
const MAX_RECENT_WORKS: usize = 32;
const MAX_CREATED_SUBDIR_DEPTH: usize = 4;

const WRITE_EXTS: &[&str] = &[
    "pxl", "oxcel", "png", "gif", "json", "tres", "tmj", "ldtk", "tpsheet", "atlas", "xml",
    "wav", "glb", "gltf", "obj", "js", "mjs", "txt", "md",
];

const READ_ONLY_EXTRA_EXTS: &[&str] = &[
    "jpg", "jpeg", "webp", "bmp", "svg", "bin", "ogg", "mp3", "flac", "fbx", "dae", "mtl",
    "ttf", "otf", "woff", "woff2", "glsl", "wgsl", "gdshader", "lua", "ts",
];

const PLUGIN_FORMATS: &[&str] = &["oxcel", "json", "js", "mjs"];

const DENIED_COMPONENTS: &[&str] = &[
    ".ssh",
    ".gnupg",
    ".aws",
    ".azure",
    ".kube",
    ".docker",
    ".git",
    ".npmrc",
    ".pypirc",
    ".netrc",
    ".env",
];

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

#[derive(Default)]
pub struct LaunchFile {
    path: Mutex<Option<String>>,
}

impl LaunchFile {
    pub fn set(&self, p: String) {
        *self.path.lock().unwrap_or_else(|e| e.into_inner()) = Some(p);
    }

    pub fn take(&self) -> Option<String> {
        self.path.lock().unwrap_or_else(|e| e.into_inner()).take()
    }
}

#[derive(Serialize, Deserialize, Default)]
struct SandboxConfig {
    allowed_roots: Vec<String>,
}

/// Manages sandboxed filesystem roots and dialog-granted paths.
pub struct FileSandbox {
    granted_files: Mutex<HashSet<PathBuf>>,
    granted_dirs: Mutex<HashSet<PathBuf>>,
    extra_roots: Mutex<Vec<PathBuf>>,
}

impl Default for FileSandbox {
    fn default() -> Self {
        let extra = load_sandbox_roots();
        let sb = Self {
            granted_files: Mutex::new(HashSet::new()),
            granted_dirs: Mutex::new(HashSet::new()),
            extra_roots: Mutex::new(extra),
        };
        // Pre-grant existing recent works so clicking any item in Recent Works works immediately.
        if let Ok(recents) = load_recent_works_raw() {
            for r in recents {
                let p = PathBuf::from(&r.path);
                if p.is_file() {
                    if let Ok(c) = canonicalize_clean(&p) {
                        sb.grant_file_internal(c);
                    }
                }
            }
        }
        sb
    }
}

impl FileSandbox {
    fn lock_files(&self) -> std::sync::MutexGuard<'_, HashSet<PathBuf>> {
        self.granted_files.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn lock_dirs(&self) -> std::sync::MutexGuard<'_, HashSet<PathBuf>> {
        self.granted_dirs.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn lock_roots(&self) -> std::sync::MutexGuard<'_, Vec<PathBuf>> {
        self.extra_roots.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn grant_file_internal(&self, canon_file: PathBuf) {
        self.lock_files().insert(canon_file);
    }

    pub fn grant_path(&self, path: &Path, include_parent: bool) {
        if let Ok(canon) = canonicalize_clean(path) {
            if canon.is_dir() {
                self.lock_dirs().insert(canon);
            } else {
                if include_parent {
                    if let Some(parent) = canon.parent() {
                        self.lock_dirs().insert(parent.to_path_buf());
                    }
                }
                self.lock_files().insert(canon);
            }
        } else if let Some(parent) = path.parent() {
            if let Ok(canon_parent) = canonicalize_clean(parent) {
                if include_parent {
                    self.lock_dirs().insert(canon_parent.clone());
                }
                if let Some(name) = path.file_name() {
                    self.lock_files().insert(canon_parent.join(name));
                }
            }
        }
    }

    fn default_roots() -> Vec<PathBuf> {
        let mut roots = Vec::new();
        for maybe in [
            dirs::document_dir(),
            dirs::picture_dir(),
            dirs::desktop_dir(),
            dirs::download_dir(),
        ]
        .into_iter()
        .flatten()
        {
            if let Ok(c) = canonicalize_clean(&maybe) {
                roots.push(c);
            }
        }
        if let Ok(data) = config::data_dir() {
            for sub in ["projects", "plugins", "brushes"] {
                let d = data.join(sub);
                if let Ok(c) = canonicalize_clean(&d) {
                    roots.push(c);
                } else if let Ok(base) = canonicalize_clean(&data) {
                    roots.push(base.join(sub));
                }
            }
        }
        roots
    }

    pub fn all_allowed_roots(&self) -> Vec<PathBuf> {
        let mut out = Self::default_roots();
        for r in self.lock_roots().iter() {
            if !out.iter().any(|x| paths_equal(x, r)) {
                out.push(r.clone());
            }
        }
        out
    }

    pub fn add_persistent_root(&self, dir: &Path) -> Result<PathBuf, String> {
        let canon = canonicalize_clean(dir).map_err(|e| format!("invalid folder: {e}"))?;
        if !canon.is_dir() {
            return Err("Selected path is not a directory".into());
        }
        if is_denied_path(&canon) {
            return Err("Selected folder is in a protected system location".into());
        }
        {
            let mut roots = self.lock_roots();
            if !roots.iter().any(|r| paths_equal(r, &canon)) {
                roots.push(canon.clone());
            }
            save_sandbox_roots(&roots)?;
        }
        Ok(canon)
    }

    pub fn remove_persistent_root(&self, dir: &Path) -> Result<Vec<String>, String> {
        let target = canonicalize_clean(dir).unwrap_or_else(|_| dir.to_path_buf());
        let mut roots = self.lock_roots();
        roots.retain(|r| !paths_equal(r, &target));
        save_sandbox_roots(&roots)?;
        Ok(roots.iter().map(|p| p.display().to_string()).collect())
    }

    pub fn is_authorized(&self, canon_path: &Path) -> bool {
        if is_denied_path(canon_path) {
            return false;
        }
        {
            let files = self.lock_files();
            if files.iter().any(|f| paths_equal(f, canon_path)) {
                return true;
            }
        }
        {
            let dirs = self.lock_dirs();
            if dirs.iter().any(|d| path_within(canon_path, d)) {
                return true;
            }
        }
        self.all_allowed_roots()
            .iter()
            .any(|root| path_within(canon_path, root))
    }

    pub fn validate_read(&self, raw: &str) -> Result<PathBuf, String> {
        check_raw_path_hygiene(raw)?;
        let ext = extract_extension(Path::new(raw))?;
        if !WRITE_EXTS.contains(&ext.as_str()) && !READ_ONLY_EXTRA_EXTS.contains(&ext.as_str()) {
            return Err(format!("Blocked file extension for read: .{ext}"));
        }
        let canon = canonicalize_clean(Path::new(raw))
            .map_err(|e| format!("Cannot resolve path {raw}: {e}"))?;
        if !canon.is_file() {
            return Err(format!("Not a regular file: {}", canon.display()));
        }
        // Re-check extension after symlink resolution!
        let resolved_ext = extract_extension(&canon)?;
        if !WRITE_EXTS.contains(&resolved_ext.as_str())
            && !READ_ONLY_EXTRA_EXTS.contains(&resolved_ext.as_str())
        {
            return Err(format!("Blocked resolved file extension: .{resolved_ext}"));
        }
        if !self.is_authorized(&canon) {
            return Err(format!(
                "Access denied by Oxel file sandbox: {} (open via dialog or authorize workspace folder)",
                canon.display()
            ));
        }
        Ok(canon)
    }

    pub fn validate_write(&self, raw: &str) -> Result<PathBuf, String> {
        check_raw_path_hygiene(raw)?;
        let path = Path::new(raw);
        let ext = extract_extension(path)?;
        if !WRITE_EXTS.contains(&ext.as_str()) {
            return Err(format!("Blocked file extension for write: .{ext}"));
        }
        let resolved = resolve_for_write(path)?;
        let resolved_ext = extract_extension(&resolved)?;
        if !WRITE_EXTS.contains(&resolved_ext.as_str()) {
            return Err(format!("Blocked resolved file extension: .{resolved_ext}"));
        }
        // Prevent writing `.js`/`.mjs` outside app plugins dir or explicitly granted paths.
        if resolved_ext == "js" || resolved_ext == "mjs" {
            let in_plugins = config::data_dir()
                .ok()
                .map(|d| d.join("plugins"))
                .map(|pd| {
                    let cpd = canonicalize_clean(&pd).unwrap_or(pd);
                    path_within(&resolved, &cpd)
                })
                .unwrap_or(false);
            let explicitly_granted = self.lock_files().iter().any(|f| paths_equal(f, &resolved))
                || self.lock_dirs().iter().any(|d| path_within(&resolved, d));
            if !in_plugins && !explicitly_granted {
                return Err("Script files (.js/.mjs) may only be saved in Oxel's plugins directory or via an explicit save dialog".into());
            }
        }
        if !self.is_authorized(&resolved) {
            return Err(format!(
                "Write denied by Oxel file sandbox: {} (choose destination via Save dialog or authorize workspace folder)",
                resolved.display()
            ));
        }
        Ok(resolved)
    }
}

fn sandbox_config_path() -> Result<PathBuf, String> {
    Ok(config::config_dir()?.join("sandbox.json"))
}

fn load_sandbox_roots() -> Vec<PathBuf> {
    let Ok(p) = sandbox_config_path() else {
        return Vec::new();
    };
    let Ok(bytes) = fs::read(p) else {
        return Vec::new();
    };
    let Ok(cfg) = serde_json::from_slice::<SandboxConfig>(&bytes) else {
        return Vec::new();
    };
    cfg.allowed_roots
        .into_iter()
        .filter_map(|s| canonicalize_clean(Path::new(&s)).ok())
        .filter(|p| p.is_dir() && !is_denied_path(p))
        .collect()
}

fn save_sandbox_roots(roots: &[PathBuf]) -> Result<(), String> {
    let p = sandbox_config_path()?;
    let cfg = SandboxConfig {
        allowed_roots: roots.iter().map(|r| r.display().to_string()).collect(),
    };
    let bytes = serde_json::to_vec_pretty(&cfg).map_err(|e| e.to_string())?;
    config::atomic_write_sync(&p, &bytes, true)
}

pub fn canonicalize_clean(path: &Path) -> std::io::Result<PathBuf> {
    let canon = fs::canonicalize(path)?;
    #[cfg(windows)]
    {
        let s = canon.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\UNC\") {
            return Ok(PathBuf::from(format!(r"\\{stripped}")));
        }
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return Ok(PathBuf::from(stripped));
        }
    }
    Ok(canon)
}

fn normalize_cmp_str(p: &Path) -> String {
    let s = p.to_string_lossy();
    #[cfg(windows)]
    {
        s.to_ascii_lowercase().replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        s.into_owned()
    }
}

fn paths_equal(a: &Path, b: &Path) -> bool {
    normalize_cmp_str(a) == normalize_cmp_str(b)
}

fn path_within(child: &Path, root: &Path) -> bool {
    let c = normalize_cmp_str(child);
    let r = normalize_cmp_str(root);
    let r_trimmed = r.trim_end_matches(['/', '\\']);
    if c == r_trimmed {
        return true;
    }
    if let Some(rest) = c.strip_prefix(r_trimmed) {
        rest.starts_with('/') || rest.starts_with('\\')
    } else {
        false
    }
}

fn check_raw_path_hygiene(raw: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Empty path".into());
    }
    if trimmed.contains('\0') {
        return Err("Path contains null byte".into());
    }
    let p = Path::new(trimmed);
    if !p.is_absolute() {
        return Err("Only absolute paths are accepted".into());
    }
    for comp in p.components() {
        match comp {
            Component::ParentDir => return Err("Path traversal ('..') is not allowed".into()),
            Component::Normal(os) => {
                let s = os.to_string_lossy();
                // Disallow Windows alternate data streams like `foo.pxl:evil`.
                if s.contains(':') {
                    return Err("Invalid ':' character in path segment".into());
                }
                let stem = s.split('.').next().unwrap_or("").to_ascii_lowercase();
                if WINDOWS_RESERVED_NAMES.contains(&stem.as_str()) {
                    return Err(format!("Reserved device name not allowed: {s}"));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn extract_extension(p: &Path) -> Result<String, String> {
    let ext = p
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "File must have a supported extension".to_string())?;
    Ok(ext)
}

fn is_denied_path(canon: &Path) -> bool {
    // Always protect Oxel's own sensitive config files (`mcp.json`, `secrets.json`, `sandbox.json`).
    if let Ok(cfg_dir) = config::config_dir() {
        let cfg_canon = canonicalize_clean(&cfg_dir).unwrap_or(cfg_dir);
        if path_within(canon, &cfg_canon) {
            return true;
        }
    }

    for comp in canon.components() {
        if let Component::Normal(os) = comp {
            let lower = os.to_string_lossy().to_ascii_lowercase();
            if DENIED_COMPONENTS.contains(&lower.as_str()) {
                return true;
            }
        }
    }

    let norm = normalize_cmp_str(canon);
    #[cfg(windows)]
    {
        for prefix in [r"c:\windows", r"c:\program files", r"c:\program files (x86)", r"c:\programdata"] {
            if norm == prefix || norm.starts_with(&format!(r"{prefix}\")) {
                return true;
            }
        }
    }
    #[cfg(not(windows))]
    {
        for prefix in ["/etc", "/proc", "/sys", "/dev", "/boot", "/root", "/sbin", "/usr/sbin"] {
            if norm == prefix || norm.starts_with(&format!("{prefix}/")) {
                return true;
            }
        }
    }

    false
}

/// Resolves a write target safely without following symlinks outside allowed roots.
fn resolve_for_write(path: &Path) -> Result<PathBuf, String> {
    if path.exists() {
        let meta = fs::symlink_metadata(path).map_err(|e| format!("stat {}: {e}", path.display()))?;
        if meta.file_type().is_symlink() {
            return Err("Refusing to overwrite symlink target".into());
        }
        let canon = canonicalize_clean(path).map_err(|e| format!("resolve {}: {e}", path.display()))?;
        if canon.is_dir() {
            return Err("Target path is a directory".into());
        }
        return Ok(canon);
    }

    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cur = path;
    while !cur.exists() {
        let name = cur
            .file_name()
            .ok_or_else(|| format!("Invalid parent path: {}", path.display()))?;
        tail.push(name.to_os_string());
        cur = cur
            .parent()
            .ok_or_else(|| format!("No existing ancestor directory for {}", path.display()))?;
        if tail.len() > MAX_CREATED_SUBDIR_DEPTH + 1 {
            return Err("Refusing to create more than 4 nested directories".into());
        }
    }

    let canon_base =
        canonicalize_clean(cur).map_err(|e| format!("resolve ancestor {}: {e}", cur.display()))?;
    if !canon_base.is_dir() {
        return Err("Parent path is not a directory".into());
    }
    tail.reverse();
    let mut resolved = canon_base;
    for seg in tail {
        resolved.push(seg);
    }
    Ok(resolved)
}

#[tauri::command]
pub async fn read_file(
    sandbox: tauri::State<'_, FileSandbox>,
    path: String,
) -> Result<Response, String> {
    let canon = sandbox.validate_read(&path)?;
    let meta = tokio::fs::metadata(&canon)
        .await
        .map_err(|e| format!("{}: {e}", canon.display()))?;
    if meta.len() as usize > MAX_FILE_BYTES {
        return Err(format!("File exceeds {} MiB limit", MAX_FILE_BYTES / (1024 * 1024)));
    }
    tokio::fs::read(&canon)
        .await
        .map(Response::new)
        .map_err(|e| format!("{}: {e}", canon.display()))
}

/// Body = raw bytes, header `x-path` = destination (percent-encoded).
/// Writes atomically (temp file in same directory + fsync + rename).
#[tauri::command]
pub async fn write_file(
    sandbox: tauri::State<'_, FileSandbox>,
    request: Request<'_>,
) -> Result<(), String> {
    let path = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .ok_or("missing x-path header")?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw bytes".into());
    };
    if bytes.len() > MAX_FILE_BYTES {
        return Err(format!("Payload exceeds {} MiB limit", MAX_FILE_BYTES / (1024 * 1024)));
    }
    let resolved = sandbox.validate_write(&path)?;
    config::atomic_write_async(resolved, bytes.to_vec(), false).await
}

#[derive(Deserialize)]
pub struct DialogFilter {
    pub name: String,
    pub extensions: Vec<String>,
}

#[tauri::command]
pub async fn pick_open_file(
    app: AppHandle,
    sandbox: tauri::State<'_, FileSandbox>,
    filters: Vec<DialogFilter>,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut builder = app.dialog().file();
    for f in &filters {
        let exts: Vec<&str> = f.extensions.iter().map(|s| s.as_str()).collect();
        builder = builder.add_filter(&f.name, &exts);
    }
    builder.pick_file(move |fp| {
        let _ = tx.send(fp.and_then(|x| x.into_path().ok()));
    });
    let chosen = rx.await.map_err(|_| "file dialog cancelled".to_string())?;
    if let Some(p) = chosen {
        sandbox.grant_path(&p, true);
        let clean = canonicalize_clean(&p).unwrap_or(p);
        Ok(Some(clean.display().to_string()))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub async fn pick_save_file(
    app: AppHandle,
    sandbox: tauri::State<'_, FileSandbox>,
    default_path: Option<String>,
    filters: Vec<DialogFilter>,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut builder = app.dialog().file();
    if let Some(ref dp) = default_path {
        builder = builder.set_file_name(dp);
    }
    for f in &filters {
        let exts: Vec<&str> = f.extensions.iter().map(|s| s.as_str()).collect();
        builder = builder.add_filter(&f.name, &exts);
    }
    builder.save_file(move |fp| {
        let _ = tx.send(fp.and_then(|x| x.into_path().ok()));
    });
    let chosen = rx.await.map_err(|_| "save dialog cancelled".to_string())?;
    if let Some(p) = chosen {
        // Grant chosen path + its parent directory (so multi-file exports like PNG + JSON/TRES succeed).
        sandbox.grant_path(&p, true);
        Ok(Some(p.display().to_string()))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub async fn grant_workspace_root(
    app: AppHandle,
    sandbox: tauri::State<'_, FileSandbox>,
) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog().file().pick_folder(move |fp| {
        let _ = tx.send(fp.and_then(|x| x.into_path().ok()));
    });
    let chosen = rx.await.map_err(|_| "folder dialog cancelled".to_string())?;
    if let Some(p) = chosen {
        let added = sandbox.add_persistent_root(&p)?;
        Ok(Some(added.display().to_string()))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub fn list_allowed_roots(sandbox: tauri::State<'_, FileSandbox>) -> Vec<String> {
    sandbox
        .all_allowed_roots()
        .into_iter()
        .map(|p| p.display().to_string())
        .collect()
}

#[tauri::command]
pub fn remove_allowed_root(
    sandbox: tauri::State<'_, FileSandbox>,
    path: String,
) -> Result<Vec<String>, String> {
    sandbox.remove_persistent_root(Path::new(&path))
}

#[tauri::command]
pub fn get_launch_file(launch: tauri::State<'_, LaunchFile>) -> Option<String> {
    launch.take()
}

// ---------------------------------------------------------------------------
// `.oxcel` Custom Brush / Plugin Pack safe read & write
// ---------------------------------------------------------------------------

fn validate_oxcel_payload(content: &str) -> Result<(), String> {
    if content.len() > MAX_OXCEL_BYTES {
        return Err("`.oxcel` file exceeds 8 MiB limit".into());
    }
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err("`.oxcel` content is empty".into());
    }
    if trimmed.starts_with("OXCEL1") {
        return Ok(());
    }
    let parsed: serde_json::Value =
        serde_json::from_str(trimmed).map_err(|e| format!("Invalid `.oxcel` JSON: {e}"))?;
    if !parsed.is_object() {
        return Err("`.oxcel` root value must be a JSON object".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn read_oxcel(
    sandbox: tauri::State<'_, FileSandbox>,
    path: String,
) -> Result<String, String> {
    if extract_extension(Path::new(&path))? != "oxcel" {
        return Err("Expected a `.oxcel` file".into());
    }
    let canon = sandbox.validate_read(&path)?;
    let meta = tokio::fs::metadata(&canon)
        .await
        .map_err(|e| format!("{}: {e}", canon.display()))?;
    if meta.len() as usize > MAX_OXCEL_BYTES {
        return Err("`.oxcel` file exceeds 8 MiB limit".into());
    }
    let content = tokio::fs::read_to_string(&canon)
        .await
        .map_err(|e| format!("{}: {e}", canon.display()))?;
    validate_oxcel_payload(&content)?;
    Ok(content)
}

#[tauri::command]
pub async fn write_oxcel(
    sandbox: tauri::State<'_, FileSandbox>,
    path: String,
    content: String,
) -> Result<String, String> {
    if extract_extension(Path::new(&path))? != "oxcel" {
        return Err("Destination must end with `.oxcel`".into());
    }
    validate_oxcel_payload(&content)?;
    let resolved = sandbox.validate_write(&path)?;
    config::atomic_write_async(resolved.clone(), content.into_bytes(), false).await?;
    Ok(resolved.display().to_string())
}

// ---------------------------------------------------------------------------
// Recent Works Gallery (`recent_works.json`)
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RecentWork {
    pub path: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub layer_count: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color_mode: Option<String>,
    pub updated_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thumbnail: Option<String>,
    #[serde(default)]
    pub exists: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordRecentWorkInput {
    pub path: String,
    pub name: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub frame_count: Option<u32>,
    pub layer_count: Option<u32>,
    pub color_mode: Option<String>,
    pub thumbnail: Option<String>,
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn recent_works_path() -> Result<PathBuf, String> {
    Ok(config::config_dir()?.join("recent_works.json"))
}

fn load_recent_works_raw() -> Result<Vec<RecentWork>, String> {
    let p = recent_works_path()?;
    if !p.exists() {
        return Ok(Vec::new());
    }
    let bytes = fs::read(&p).map_err(|e| format!("read recent works: {e}"))?;
    let items = serde_json::from_slice::<Vec<RecentWork>>(&bytes).unwrap_or_default();
    Ok(items)
}

fn save_recent_works_raw(items: &[RecentWork]) -> Result<(), String> {
    let p = recent_works_path()?;
    let bytes = serde_json::to_vec_pretty(items).map_err(|e| e.to_string())?;
    config::atomic_write_sync(&p, &bytes, true)
}

#[tauri::command]
pub fn list_recent_works(sandbox: tauri::State<'_, FileSandbox>) -> Result<Vec<RecentWork>, String> {
    let mut items = load_recent_works_raw()?;
    for item in &mut items {
        let p = Path::new(&item.path);
        item.exists = p.is_file();
        if item.exists {
            sandbox.grant_path(p, false);
        }
    }
    items.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    items.truncate(MAX_RECENT_WORKS);
    Ok(items)
}

#[tauri::command]
pub fn record_recent_work(
    sandbox: tauri::State<'_, FileSandbox>,
    entry: RecordRecentWorkInput,
) -> Result<Vec<RecentWork>, String> {
    check_raw_path_hygiene(&entry.path)?;
    if extract_extension(Path::new(&entry.path))? != "pxl" {
        return Err("Recent works only track `.pxl` documents".into());
    }
    let p = Path::new(&entry.path);
    let clean_path = canonicalize_clean(p).unwrap_or_else(|_| p.to_path_buf());
    let path_str = clean_path.display().to_string();

    if let Some(ref thumb) = entry.thumbnail {
        if thumb.len() > MAX_THUMBNAIL_BYTES {
            return Err("Recent work thumbnail exceeds 256 KiB limit".into());
        }
    }

    let name = entry
        .name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            clean_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("Untitled")
                .to_string()
        });

    let mut items = load_recent_works_raw()?;
    items.retain(|it| !paths_equal(Path::new(&it.path), &clean_path));
    items.insert(
        0,
        RecentWork {
            path: path_str,
            name,
            width: entry.width,
            height: entry.height,
            frame_count: entry.frame_count,
            layer_count: entry.layer_count,
            color_mode: entry.color_mode,
            updated_at: now_unix_ms(),
            thumbnail: entry.thumbnail,
            exists: clean_path.is_file(),
        },
    );
    items.truncate(MAX_RECENT_WORKS);
    save_recent_works_raw(&items)?;

    if clean_path.is_file() {
        sandbox.grant_path(&clean_path, false);
    }
    for it in &mut items {
        it.exists = Path::new(&it.path).is_file();
    }
    Ok(items)
}

#[tauri::command]
pub fn remove_recent_work(path: String) -> Result<Vec<RecentWork>, String> {
    let target = canonicalize_clean(Path::new(&path)).unwrap_or_else(|_| PathBuf::from(&path));
    let mut items = load_recent_works_raw()?;
    items.retain(|it| !paths_equal(Path::new(&it.path), &target));
    save_recent_works_raw(&items)?;
    for it in &mut items {
        it.exists = Path::new(&it.path).is_file();
    }
    Ok(items)
}

// ---------------------------------------------------------------------------
// User Plugins & Custom Brushes directories (`<data_dir>/plugins/`, `brushes/`)
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UserPluginEntry {
    pub id: String,
    pub filename: String,
    pub format: String,
    pub size: u64,
    pub updated_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UserPluginData {
    pub id: String,
    pub filename: String,
    pub format: String,
    pub size: u64,
    pub updated_at: u64,
    pub content: String,
}

fn validate_safe_id(raw: &str) -> Result<String, String> {
    let id = raw.trim();
    if id.is_empty() || id.len() > 64 {
        return Err("ID must be 1..=64 characters".into());
    }
    if !id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("ID may only contain ASCII letters, digits, '-' and '_'".into());
    }
    if WINDOWS_RESERVED_NAMES.contains(&id.to_ascii_lowercase().as_str()) {
        return Err("ID uses a reserved name".into());
    }
    Ok(id.to_string())
}

fn split_id_and_optional_ext(raw: &str, allowed_formats: &[&str]) -> Result<(String, Option<String>), String> {
    let trimmed = raw.trim();
    if let Some((stem, ext)) = trimmed.rsplit_once('.') {
        let lower_ext = ext.to_ascii_lowercase();
        if allowed_formats.contains(&lower_ext.as_str()) {
            return Ok((validate_safe_id(stem)?, Some(lower_ext)));
        }
    }
    Ok((validate_safe_id(trimmed)?, None))
}

fn app_subdir(name: &str) -> Result<PathBuf, String> {
    let dir = config::data_dir()?.join(name);
    config::ensure_private_dir(&dir)?;
    Ok(dir)
}

fn list_dir_entries(dir: &Path, allowed_formats: &[&str]) -> Result<Vec<UserPluginEntry>, String> {
    let mut out = Vec::new();
    let rd = fs::read_dir(dir).map_err(|e| format!("read dir {}: {e}", dir.display()))?;
    for entry in rd.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) else {
            continue;
        };
        if !allowed_formats.contains(&ext.as_str()) {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if validate_safe_id(stem).is_err() {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let updated_at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        out.push(UserPluginEntry {
            id: stem.to_string(),
            filename: format!("{stem}.{ext}"),
            format: ext,
            size: meta.len(),
            updated_at,
        });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(out)
}

fn save_dir_entry(
    dir: &Path,
    id: &str,
    content: &str,
    format: &str,
    allowed_formats: &[&str],
) -> Result<UserPluginEntry, String> {
    let safe_id = validate_safe_id(id)?;
    let fmt = format.trim().to_ascii_lowercase();
    if !allowed_formats.contains(&fmt.as_str()) {
        return Err(format!("Unsupported format: {fmt}"));
    }
    if content.len() > MAX_PLUGIN_BYTES {
        return Err("Content exceeds 4 MiB limit".into());
    }
    if fmt == "oxcel" {
        validate_oxcel_payload(content)?;
    } else if fmt == "json" {
        serde_json::from_str::<serde_json::Value>(content)
            .map_err(|e| format!("Invalid JSON: {e}"))?;
    }
    let filename = format!("{safe_id}.{fmt}");
    let target = dir.join(&filename);
    config::atomic_write_sync(&target, content.as_bytes(), false)?;
    let meta = fs::metadata(&target).map_err(|e| e.to_string())?;
    let updated_at = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or_else(now_unix_ms);
    Ok(UserPluginEntry {
        id: safe_id,
        filename,
        format: fmt,
        size: meta.len(),
        updated_at,
    })
}

fn read_dir_entry(
    dir: &Path,
    raw_id: &str,
    allowed_formats: &[&str],
) -> Result<UserPluginData, String> {
    let (safe_id, maybe_ext) = split_id_and_optional_ext(raw_id, allowed_formats)?;
    let candidates: Vec<&str> = match maybe_ext {
        Some(ref e) => allowed_formats
            .iter()
            .copied()
            .filter(|f| f == e)
            .collect(),
        None => allowed_formats.to_vec(),
    };
    for ext in candidates {
        let filename = format!("{safe_id}.{ext}");
        let p = dir.join(&filename);
        if p.is_file() {
            let meta = fs::metadata(&p).map_err(|e| e.to_string())?;
            if meta.len() as usize > MAX_PLUGIN_BYTES {
                return Err("File exceeds 4 MiB limit".into());
            }
            let content = fs::read_to_string(&p).map_err(|e| e.to_string())?;
            let updated_at = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);
            return Ok(UserPluginData {
                id: safe_id,
                filename,
                format: ext.to_string(),
                size: meta.len(),
                updated_at,
                content,
            });
        }
    }
    Err(format!("Entry not found: {safe_id}"))
}

fn delete_dir_entry(dir: &Path, raw_id: &str, allowed_formats: &[&str]) -> Result<bool, String> {
    let (safe_id, maybe_ext) = split_id_and_optional_ext(raw_id, allowed_formats)?;
    let mut deleted = false;
    let candidates: Vec<&str> = match maybe_ext {
        Some(ref e) => allowed_formats
            .iter()
            .copied()
            .filter(|f| f == e)
            .collect(),
        None => allowed_formats.to_vec(),
    };
    for ext in candidates {
        let p = dir.join(format!("{safe_id}.{ext}"));
        if p.is_file() {
            fs::remove_file(&p).map_err(|e| format!("delete {}: {e}", p.display()))?;
            deleted = true;
        }
    }
    Ok(deleted)
}

#[tauri::command]
pub fn list_user_plugins() -> Result<Vec<UserPluginEntry>, String> {
    let dir = app_subdir("plugins")?;
    list_dir_entries(&dir, PLUGIN_FORMATS)
}

#[tauri::command]
pub fn save_user_plugin(
    id: String,
    content: String,
    format: Option<String>,
) -> Result<UserPluginEntry, String> {
    let dir = app_subdir("plugins")?;
    let fmt = format.unwrap_or_else(|| "oxcel".to_string());
    save_dir_entry(&dir, &id, &content, &fmt, PLUGIN_FORMATS)
}

#[tauri::command]
pub fn read_user_plugin(id: String) -> Result<UserPluginData, String> {
    let dir = app_subdir("plugins")?;
    read_dir_entry(&dir, &id, PLUGIN_FORMATS)
}

#[tauri::command]
pub fn delete_user_plugin(id: String) -> Result<bool, String> {
    let dir = app_subdir("plugins")?;
    delete_dir_entry(&dir, &id, PLUGIN_FORMATS)
}

#[tauri::command]
pub fn list_user_brushes() -> Result<Vec<UserPluginEntry>, String> {
    let dir = app_subdir("brushes")?;
    list_dir_entries(&dir, &["oxcel"])
}

#[tauri::command]
pub fn save_user_brush(id: String, content: String) -> Result<UserPluginEntry, String> {
    let dir = app_subdir("brushes")?;
    save_dir_entry(&dir, &id, &content, "oxcel", &["oxcel"])
}

#[tauri::command]
pub fn read_user_brush(id: String) -> Result<UserPluginData, String> {
    let dir = app_subdir("brushes")?;
    read_dir_entry(&dir, &id, &["oxcel"])
}

#[tauri::command]
pub fn delete_user_brush(id: String) -> Result<bool, String> {
    let dir = app_subdir("brushes")?;
    delete_dir_entry(&dir, &id, &["oxcel"])
}

const MAX_VAULT_BLOB_BYTES: usize = 64 * 1024 * 1024; // 64 MiB per vault asset
const MAX_VAULT_INDEX_BYTES: usize = 8 * 1024 * 1024; // 8 MiB manifest JSON

#[tauri::command]
pub async fn vault_put_blob(request: Request<'_>) -> Result<(), String> {
    let raw_id = request
        .headers()
        .get("x-id")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .ok_or("missing x-id header")?;
    let safe_id = validate_safe_id(&raw_id)?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw bytes".into());
    };
    if bytes.len() > MAX_VAULT_BLOB_BYTES {
        return Err("Vault asset exceeds 64 MiB limit".into());
    }
    let dir = app_subdir("vault")?;
    let dest = dir.join(format!("{safe_id}.blob"));
    config::atomic_write_async(dest, bytes.to_vec(), false).await
}

#[tauri::command]
pub async fn vault_get_blob(id: String) -> Result<Response, String> {
    let safe_id = validate_safe_id(&id)?;
    let dir = app_subdir("vault")?;
    let src = dir.join(format!("{safe_id}.blob"));
    if !src.is_file() {
        return Err(format!("Vault asset not found: {safe_id}"));
    }
    let bytes = tokio::fs::read(&src)
        .await
        .map_err(|e| format!("read vault blob {safe_id}: {e}"))?;
    Ok(Response::new(bytes))
}

#[tauri::command]
pub fn vault_delete_blob(id: String) -> Result<bool, String> {
    let safe_id = validate_safe_id(&id)?;
    let dir = app_subdir("vault")?;
    let src = dir.join(format!("{safe_id}.blob"));
    if src.is_file() {
        fs::remove_file(&src).map_err(|e| format!("delete vault blob {safe_id}: {e}"))?;
        Ok(true)
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub fn vault_read_index() -> Result<String, String> {
    let dir = app_subdir("vault")?;
    let p = dir.join("index.json");
    if !p.is_file() {
        return Ok("[]".into());
    }
    fs::read_to_string(&p).map_err(|e| format!("read vault index: {e}"))
}

#[tauri::command]
pub async fn vault_write_index(json: String) -> Result<(), String> {
    if json.len() > MAX_VAULT_INDEX_BYTES {
        return Err("Vault index exceeds 8 MiB limit".into());
    }
    let _: serde_json::Value =
        serde_json::from_str(&json).map_err(|e| format!("Invalid vault index JSON: {e}"))?;
    let dir = app_subdir("vault")?;
    let p = dir.join("index.json");
    config::atomic_write_async(p, json.into_bytes(), false).await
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

#[derive(Serialize)]
pub struct LocalAssetEntry {
    pub name: String,
    pub path: String,
    pub ext: String,
    pub size_bytes: u64,
    pub folder: String,
}

fn user_asset_dirs() -> Vec<(&'static str, PathBuf)> {
    let mut dirs = Vec::new();
    if let Some(d) = dirs::download_dir() {
        dirs.push(("Downloads", d));
    }
    if let Some(d) = dirs::desktop_dir() {
        dirs.push(("Desktop", d));
    }
    if let Some(d) = dirs::document_dir() {
        dirs.push(("Documents", d));
    }
    dirs
}

fn scan_dir_recursive(
    folder_label: &str,
    dir: &Path,
    depth: usize,
    max_depth: usize,
    exts: &[&str],
    out: &mut Vec<LocalAssetEntry>,
    limit: usize,
) {
    if depth > max_depth || out.len() >= limit {
        return;
    }
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        if out.len() >= limit {
            break;
        }
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || matches!(name.as_str(), "node_modules" | "target" | "target-build" | "dist" | ".git") {
            continue;
        }
        if p.is_dir() {
            scan_dir_recursive(folder_label, &p, depth + 1, max_depth, exts, out, limit);
        } else if p.is_file() {
            if let Some(ext) = p.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) {
                if exts.contains(&ext.as_str()) && !is_denied_path(&p) {
                    let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
                    out.push(LocalAssetEntry {
                        name,
                        path: p.display().to_string(),
                        ext,
                        size_bytes,
                        folder: folder_label.to_string(),
                    });
                }
            }
        }
    }
}

#[tauri::command]
pub fn scan_local_assets(kind: Option<String>) -> Vec<LocalAssetEntry> {
    let exts: &[&str] = match kind.as_deref() {
        Some("3d") => &["glb", "gltf", "obj", "fbx", "blend"],
        Some("audio") => &["wav", "ogg", "mp3", "flac"],
        Some("image") => &["png", "jpg", "jpeg", "webp", "pxl"],
        _ => &["glb", "gltf", "obj", "fbx", "blend", "png", "pxl", "wav", "ogg", "mp3"],
    };
    let mut out = Vec::new();
    for (label, dir) in user_asset_dirs() {
        if dir.is_dir() {
            scan_dir_recursive(label, &dir, 0, 4, exts, &mut out, 120);
        }
    }
    out
}

#[tauri::command]
pub async fn read_local_asset(path: String) -> Result<Response, String> {
    check_raw_path_hygiene(&path)?;
    let canon = canonicalize_clean(Path::new(&path)).map_err(|e| format!("{path}: {e}"))?;
    if is_denied_path(&canon) {
        return Err("Access denied".into());
    }
    let allowed_dir = user_asset_dirs().into_iter().any(|(_, d)| {
        let dc = canonicalize_clean(&d).unwrap_or(d);
        path_within(&canon, &dc)
    });
    if !allowed_dir {
        return Err("Local quick-load only reads files inside Downloads, Desktop, or Documents".into());
    }
    let ext = extract_extension(&canon)?;
    const LOCAL_READ_EXTS: &[&str] = &["glb", "gltf", "obj", "mtl", "png", "jpg", "jpeg", "webp", "wav", "ogg", "mp3", "pxl", "oxcel"];
    if !LOCAL_READ_EXTS.contains(&ext.as_str()) {
        return Err(format!("Unsupported local asset extension '.{ext}' (use Blender/export to .glb or .obj for .blend/.fbx)"));
    }
    let meta = tokio::fs::metadata(&canon).await.map_err(|e| format!("{}: {e}", canon.display()))?;
    if meta.len() as usize > MAX_FILE_BYTES {
        return Err("File exceeds size limit".into());
    }
    tokio::fs::read(&canon)
        .await
        .map(Response::new)
        .map_err(|e| format!("{}: {e}", canon.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_paths() {
        assert_eq!(percent_decode("C%3A%5Cx%20y%2Fa.png"), "C:\\x y/a.png");
        assert_eq!(percent_decode("%E0%B8%81.pxl"), "ก.pxl");
        assert_eq!(percent_decode("plain"), "plain");
    }

    #[test]
    fn blocks_traversal_and_disallowed_extensions() {
        let sb = FileSandbox::default();
        assert!(sb.validate_read("relative/file.pxl").is_err());
        assert!(sb.validate_read("/tmp/../etc/passwd").is_err());
        assert!(sb.validate_write("C:\\Users\\test\\Documents\\evil.exe").is_err());
        assert!(sb.validate_write("C:\\Users\\test\\Documents\\a\\..\\b.pxl").is_err());
        assert!(sb.validate_write("C:\\Users\\test\\Documents\\CON.pxl").is_err());
        assert!(sb.validate_write("C:\\Users\\test\\Documents\\x.pxl:ads").is_err());
    }

    #[test]
    fn blocks_sensitive_directories_and_oxal_secrets() {
        let sb = FileSandbox::default();
        if let Ok(cfg) = config::config_dir() {
            let mcp = cfg.join("mcp.json");
            assert!(is_denied_path(&mcp));
            assert!(!sb.is_authorized(&mcp));
        }
        assert!(is_denied_path(Path::new("/home/user/.ssh/id_rsa.txt")));
        assert!(is_denied_path(Path::new("/home/user/.aws/config.json")));
    }

    #[test]
    fn sandbox_allows_granted_temp_dir_and_atomic_write() {
        let dir = std::env::temp_dir().join(format!("oxel-sb-test-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        let sb = FileSandbox::default();
        let file = dir.join("hero.pxl");

        // Before granting: temp dir is NOT in default roots, so write is denied.
        assert!(sb.validate_write(&file.display().to_string()).is_err());

        // After granting parent dir (simulating Save dialog): allowed!
        sb.grant_path(&file, true);
        let resolved = sb.validate_write(&file.display().to_string()).unwrap();
        config::atomic_write_sync(&resolved, b"{\"v\":1}", false).unwrap();
        let read_ok = sb.validate_read(&file.display().to_string()).unwrap();
        assert_eq!(fs::read(read_ok).unwrap(), b"{\"v\":1}");

        // `.oxcel` validation works
        assert!(validate_oxcel_payload("{\"format\":\"OXCEL1\"}").is_ok());
        assert!(validate_oxcel_payload("OXCEL1\n{}").is_ok());
        assert!(validate_oxcel_payload("not json").is_err());

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn plugin_id_and_crud_helpers_reject_traversal() {
        let dir = std::env::temp_dir().join(format!("oxel-plug-test-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        assert!(validate_safe_id("../evil").is_err());
        assert!(validate_safe_id("a/b").is_err());
        assert!(validate_safe_id("CON").is_err());
        assert!(validate_safe_id("my_brush-01").is_ok());

        let saved = save_dir_entry(&dir, "rim_light", "{\"name\":\"Rim\"}", "oxcel", PLUGIN_FORMATS).unwrap();
        assert_eq!(saved.filename, "rim_light.oxcel");
        let list = list_dir_entries(&dir, PLUGIN_FORMATS).unwrap();
        assert_eq!(list.len(), 1);
        let read = read_dir_entry(&dir, "rim_light", PLUGIN_FORMATS).unwrap();
        assert_eq!(read.content, "{\"name\":\"Rim\"}");
        assert!(delete_dir_entry(&dir, "rim_light", PLUGIN_FORMATS).unwrap());
        assert!(list_dir_entries(&dir, PLUGIN_FORMATS).unwrap().is_empty());

        let _ = fs::remove_dir_all(&dir);
    }
}
