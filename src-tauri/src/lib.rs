pub mod agent;
mod commands;
mod demo;
mod history;
pub mod library;
pub mod store;
mod license;
mod mcpclients;
mod windowfit;
pub mod engine;

use engine::session::SessionManager;
use tauri::Manager;
use engine::stream::StreamManager;

/// = `minWidth`/`minHeight` da janela em `tauri.conf.json` (px lógicos).
const MAIN_MIN_SIZE: (f64, f64) = (1000.0, 640.0);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_notification::init())
        // Lembra posição/tamanho da janela principal (as de resultado destacado não).
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_filter(|label| label == "main")
                .build(),
        )
        .manage(SessionManager::default())
        .manage(StreamManager::default())
        .invoke_handler(tauri::generate_handler![
            history::history_list,
            history::history_add,
            history::history_import,
            history::history_delete_before,
            history::history_clear,
            history::history_stats,
            library::library_load,
            library::library_upsert,
            library::library_delete,
            library::library_upsert_folder,
            library::library_delete_folder,
            library::library_reorder,
            library::library_import,
            library::library_set_agent_docs,
            commands::os_platform,
            commands::can_self_update,
            commands::agent_mcp_command,
            commands::agent_audit,
            commands::test_connection,
            commands::create_session,
            commands::close_session,
            commands::execute,
            commands::describe_columns,
            commands::cancel,
            commands::save_text_file,
            commands::read_text_file,
            commands::list_dir,
            commands::create_dir,
            commands::rename_path,
            commands::move_to_trash,
            commands::agent_clients,
            commands::agent_approvals_pending,
            commands::agent_live,
            commands::agent_live_cancel,
            commands::agent_approval_decide,
            commands::ai_run_query,
            commands::gates_integrity,
            commands::gates_trust,
            commands::agent_client_connect,
            commands::agent_client_disconnect,
            commands::save_base64_file,
            commands::read_file_base64,
            commands::stream_start,
            commands::stream_next,
            commands::stream_stop,
            commands::keychain_set,
            commands::ensure_demo_database,
            commands::keychain_get,
            commands::keychain_delete,
            commands::read_app_store,
            commands::write_app_store,
            commands::mcp_registry_search,
            commands::patroni_cluster,
            commands::patroni_action,
            commands::patroni_config,
            commands::patroni_member,
            license::license_status,
            license::license_activate,
            license::license_remove,
        ])
        .setup(|app| {
            // Depois do window-state restaurar: garante que a janela cabe no monitor.
            if let Some(main) = app.get_webview_window("main") {
                windowfit::fit_to_monitor(&main, MAIN_MIN_SIZE);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // Arrastou para um monitor de outra escala: reajusta ao novo monitor.
            if let tauri::WindowEvent::ScaleFactorChanged { .. } = event {
                if let Some(w) = window.app_handle().get_webview_window(window.label()) {
                    if w.label() == "main" {
                        windowfit::fit_to_monitor(&w, MAIN_MIN_SIZE);
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
