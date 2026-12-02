mod claude;
mod config;
mod files;
mod mcp;
mod secrets;

pub use mcp::mcp_stdio;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(mcp::Bridge::default())
        .setup(|app| {
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(mcp::serve(handle));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            files::read_file,
            files::write_file,
            secrets::key_status,
            secrets::key_info,
            secrets::key_set,
            secrets::key_clear,
            secrets::detect_models,
            claude::claude_fetch,
            mcp::mcp_respond,
            mcp::mcp_info,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Oxel");
}
