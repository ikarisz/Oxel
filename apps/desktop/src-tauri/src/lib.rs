mod claude;
mod config;
mod files;
mod mcp;
mod secrets;

pub use mcp::mcp_stdio;
use std::path::Path;
use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(mcp::Bridge::default())
        .manage(claude::ClaudeAbortRegistry::default())
        .manage(files::FileSandbox::default())
        .manage(files::LaunchFile::default())
        .setup(|app| {
            // If launched with a `.pxl` file path argument, grant it in the file sandbox and expose to UI.
            if let Some(arg) = std::env::args().nth(1) {
                let p = Path::new(&arg);
                if p.is_file()
                    && p.extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|e| e.eq_ignore_ascii_case("pxl"))
                {
                    let sb = app.state::<files::FileSandbox>();
                    sb.grant_path(p, true);
                    let clean = files::canonicalize_clean(p).unwrap_or_else(|_| p.to_path_buf());
                    app.state::<files::LaunchFile>()
                        .set(clean.display().to_string());
                }
            }

            let handle = app.handle().clone();
            tauri::async_runtime::spawn(mcp::serve(handle));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Sandboxed file I/O, dialogs, `.oxcel`, recent works, plugins & brushes
            files::read_file,
            files::write_file,
            files::pick_open_file,
            files::pick_save_file,
            files::grant_workspace_root,
            files::list_allowed_roots,
            files::remove_allowed_root,
            files::get_launch_file,
            files::read_oxcel,
            files::write_oxcel,
            files::list_recent_works,
            files::record_recent_work,
            files::remove_recent_work,
            files::list_user_plugins,
            files::save_user_plugin,
            files::read_user_plugin,
            files::delete_user_plugin,
            files::list_user_brushes,
            files::save_user_brush,
            files::read_user_brush,
            files::delete_user_brush,
            files::vault_put_blob,
            files::vault_get_blob,
            files::vault_delete_blob,
            files::vault_read_index,
            files::vault_write_index,
            files::scan_local_assets,
            files::read_local_asset,
            // Keychain & BYOK secrets
            secrets::key_status,
            secrets::key_info,
            secrets::key_set,
            secrets::key_select_provider,
            secrets::key_clear,
            secrets::key_set_env_fallback,
            secrets::detect_models,
            // Hardened LLM transport + cancellation
            claude::claude_fetch,
            claude::abort_claude_fetch,
            claude::abort_all_claude_fetches,
            // Hardened local MCP bridge
            mcp::mcp_ready,
            mcp::mcp_respond,
            mcp::mcp_info,
            mcp::rotate_mcp_token,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Oxel");
}
