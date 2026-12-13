mod bridge;
mod now_playing;
mod vizstate;

use bridge::{
    agent_lifecycle_sync, configure_settings_path,
    current_machine_settings as bridge_current_machine_settings, LifecycleRequest, LifecycleResult,
    devin_default_model as bridge_devin_default_model, devin_max_row_id as bridge_devin_max_row_id,
    devin_dialogue_since as bridge_devin_dialogue_since, devin_sessions as bridge_devin_sessions, devin_usage_since as bridge_devin_usage_since,
    devin_usage_totals as bridge_devin_usage_totals, machine_status_sync,
    read_source_sync, save_machine_settings as bridge_save_machine_settings, system_idle_seconds,
    validate_machine_settings_input, voice_speak_sync,
    DevinDialogueRow, DevinSessionRow, DevinUsageRow, DevinUsageTotal,
    MachineSettings, MachineStatus, SourceRequest, SourceResult,
};
use vizstate::{write_vizstate_snapshot_sync, VizStateSnapshotMeta};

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
async fn devin_dialogue_since(after_row_id: i64, limit: i64) -> Vec<DevinDialogueRow> {
    tauri::async_runtime::spawn_blocking(move || bridge_devin_dialogue_since(after_row_id, limit))
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn devin_default_model() -> Option<String> {
    tauri::async_runtime::spawn_blocking(bridge_devin_default_model)
        .await
        .unwrap_or(None)
}

#[tauri::command]
async fn machine_status(force: Option<bool>) -> Result<MachineStatus, String> {
    tauri::async_runtime::spawn_blocking(move || machine_status_sync(force.unwrap_or(false)))
        .await
        .map_err(|error| format!("machine status task failed: {error}"))
}

#[tauri::command]
async fn machine_settings() -> MachineSettings {
    tauri::async_runtime::spawn_blocking(bridge_current_machine_settings)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn save_machine_settings(settings: MachineSettings) -> Result<MachineStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let validated = validate_machine_settings_input(&settings)?;
        bridge_save_machine_settings(&validated)?;
        bridge::devin_db::invalidate_default_db();
        bridge::exe::invalidate(bridge::exe::Executable::Orca);
        bridge::machine::invalidate_machine_status();
        Ok(machine_status_sync(true))
    })
    .await
    .map_err(|error| format!("save machine settings task failed: {error}"))?
}

#[tauri::command]
async fn agent_lifecycle(req: LifecycleRequest) -> LifecycleResult {
    tauri::async_runtime::spawn_blocking(move || agent_lifecycle_sync(req))
        .await
        .unwrap_or_else(|error| LifecycleResult {
            ok: false,
            error: Some(format!("lifecycle task failed: {error}")),
        })
}

#[tauri::command]
async fn write_vizstate_snapshot(
    state_json: String,
    meta: VizStateSnapshotMeta,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_vizstate_snapshot_sync(state_json, meta))
        .await
        .map_err(|error| format!("vizstate snapshot task failed: {error}"))?
}


#[tauri::command]
async fn voice_speak(text: String, volume: f32) -> LifecycleResult {
    tauri::async_runtime::spawn_blocking(move || voice_speak_sync(text, volume))
        .await
        .unwrap_or_else(|error| LifecycleResult {
            ok: false,
            error: Some(format!("voice task failed: {error}")),
        })
}

#[tauri::command]
async fn now_playing_snapshot() -> Result<Option<now_playing::NowPlayingSnapshot>, String> {
    tauri::async_runtime::spawn_blocking(now_playing::snapshot)
        .await
        .map_err(|error| format!("now playing task failed: {error}"))?
}

#[tauri::command]
async fn now_playing_control(command: now_playing::NowPlayingTransportCommand) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || now_playing::control(command))
        .await
        .map_err(|error| format!("now playing control task failed: {error}"))?
}

/// Seconds since the last OS-level user input, or `null` where the platform
/// cannot answer — the frontend polls this for away detection.
#[tauri::command]
async fn system_idle() -> Option<u64> {
    tauri::async_runtime::spawn_blocking(system_idle_seconds)
        .await
        .unwrap_or(None)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            use tauri::Manager;
            let config_dir = app.path().app_config_dir()?;
            configure_settings_path(config_dir.join("machine-settings.json"));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_source,
            devin_max_row_id,
            devin_sessions,
            devin_usage_totals,
            devin_usage_since,
            devin_dialogue_since,
            devin_default_model,
            machine_status,
            machine_settings,
            save_machine_settings,
            agent_lifecycle,
            write_vizstate_snapshot,
            voice_speak,
            now_playing_snapshot,
            now_playing_control,
            system_idle,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Orca Visualiser");
}
