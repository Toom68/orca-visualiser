mod bridge;

use bridge::{
    devin_default_model as bridge_devin_default_model, devin_max_row_id as bridge_devin_max_row_id,
    devin_sessions as bridge_devin_sessions, devin_usage_since as bridge_devin_usage_since,
    devin_usage_totals as bridge_devin_usage_totals, read_source_sync, DevinSessionRow,
    DevinUsageRow, DevinUsageTotal, SourceRequest, SourceResult,
};

#[tauri::command]
async fn read_source(req: SourceRequest) -> SourceResult {
    tauri::async_runtime::spawn_blocking(move || read_source_sync(req))
        .await
        .unwrap_or_else(|error| SourceResult::failure(format!("bridge task failed: {error}")))
}

#[tauri::command]
async fn devin_max_row_id() -> i64 {
    tauri::async_runtime::spawn_blocking(bridge_devin_max_row_id)
        .await
        .unwrap_or(0)
}

#[tauri::command]
async fn devin_sessions(since_sec: i64) -> Vec<DevinSessionRow> {
    tauri::async_runtime::spawn_blocking(move || bridge_devin_sessions(since_sec))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn devin_usage_totals(session_id: String, up_to_row_id: i64) -> Vec<DevinUsageTotal> {
    tauri::async_runtime::spawn_blocking(move || {
        bridge_devin_usage_totals(session_id, up_to_row_id)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
async fn devin_usage_since(after_row_id: i64, limit: i64) -> Vec<DevinUsageRow> {
    tauri::async_runtime::spawn_blocking(move || bridge_devin_usage_since(after_row_id, limit))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn devin_default_model() -> Option<String> {
    tauri::async_runtime::spawn_blocking(bridge_devin_default_model)
        .await
        .unwrap_or(None)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            read_source,
            devin_max_row_id,
            devin_sessions,
            devin_usage_totals,
            devin_usage_since,
            devin_default_model,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Orca Visualiser");
}
