//! Local MCP endpoint settings shared by the app and the `oxel mcp` stdio bridge.
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

pub const DEFAULT_PORT: u16 = 7428;

#[derive(Serialize, Deserialize, Clone)]
pub struct McpConfig {
    pub port: u16,
    pub token: String,
}

pub fn dir() -> PathBuf {
    dirs::config_dir().unwrap_or_else(std::env::temp_dir).join("Oxel")
}

fn path() -> PathBuf {
    dir().join("mcp.json")
}

pub fn load() -> Option<McpConfig> {
    serde_json::from_slice(&std::fs::read(path()).ok()?).ok()
}

pub fn save(c: &McpConfig) {
    let _ = std::fs::create_dir_all(dir());
    if let Ok(s) = serde_json::to_vec_pretty(c) {
        let _ = std::fs::write(path(), s);
    }
}

pub fn load_or_create() -> McpConfig {
    load().unwrap_or_else(|| {
        let c = McpConfig { port: DEFAULT_PORT, token: format!("oxl_{}", uuid::Uuid::new_v4().simple()) };
        save(&c);
        c
    })
}
