// Prevents an extra console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `oxel mcp` = stdio MCP bridge for agents (Claude Desktop, Claude Code…); no window.
    if std::env::args().nth(1).as_deref() == Some("mcp") {
        std::process::exit(oxel_lib::mcp_stdio());
    }
    oxel_lib::run()
}
