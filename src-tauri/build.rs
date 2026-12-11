fn main() {
    let attributes =
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "read_source",
            "devin_max_row_id",
            "devin_sessions",
            "devin_usage_totals",
            "devin_usage_since",
            "devin_dialogue_since",
            "devin_default_model",
        ]));
    tauri_build::try_build(attributes).expect("failed to run tauri-build");
}
