use serde::Deserialize;
use serde_json::{json, Value};
use std::env;
use std::ffi::OsStr;
use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const VIZSTATE_SNAPSHOT_SCHEMA_VERSION: u32 = 1;
pub const MAX_VIZSTATE_SNAPSHOT_BYTES: usize = 8 * 1024 * 1024;

const SNAPSHOT_DIR_NAME: &str = "orca-visualiser";
const SNAPSHOT_FILE_NAME: &str = "vizstate.json";
const MAX_APP_VERSION_BYTES: usize = 128;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VizStateSnapshotMeta {
    pub schema_version: u32,
    pub generated_at_ms: u64,
    pub app_version: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum SnapshotPlatform {
    Windows,
    MacOS,
    Linux,
}

fn current_platform() -> SnapshotPlatform {
    if cfg!(windows) {
        SnapshotPlatform::Windows
    } else if cfg!(target_os = "macos") {
        SnapshotPlatform::MacOS
    } else {
        SnapshotPlatform::Linux
    }
}

fn non_empty_path(value: Option<&OsStr>) -> Option<PathBuf> {
    value
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

fn resolve_snapshot_path_for(
    platform: SnapshotPlatform,
    appdata: Option<&OsStr>,
    xdg_data_home: Option<&OsStr>,
    home: Option<&OsStr>,
) -> Result<PathBuf, String> {
    let base = match platform {
        SnapshotPlatform::Windows => non_empty_path(appdata)
            .ok_or_else(|| "APPDATA is not set; cannot resolve the vizstate path".to_string())?,
        SnapshotPlatform::MacOS => non_empty_path(home)
            .map(|home| home.join("Library").join("Application Support"))
            .ok_or_else(|| "HOME is not set; cannot resolve the vizstate path".to_string())?,
        SnapshotPlatform::Linux => non_empty_path(xdg_data_home)
            .or_else(|| non_empty_path(home).map(|home| home.join(".local").join("share")))
            .ok_or_else(|| "neither XDG_DATA_HOME nor HOME is set; cannot resolve the vizstate path".to_string())?,
    };
    Ok(base.join(SNAPSHOT_DIR_NAME).join(SNAPSHOT_FILE_NAME))
}

fn env_path(name: &str) -> Option<std::ffi::OsString> {
    env::var_os(name).filter(|value| !value.is_empty())
}

pub fn vizstate_snapshot_path() -> Result<PathBuf, String> {
    let appdata = env_path("APPDATA");
    let xdg_data_home = env_path("XDG_DATA_HOME");
    let home = env_path("HOME");
    resolve_snapshot_path_for(
        current_platform(),
        appdata.as_deref(),
        xdg_data_home.as_deref(),
        home.as_deref(),
    )
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

fn temp_path_for(target: &Path) -> PathBuf {
    let file_name = target
        .file_name()
        .and_then(OsStr::to_str)
        .unwrap_or(SNAPSHOT_FILE_NAME);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    let sequence = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    target.with_file_name(format!(
        ".{file_name}.tmp-{}-{nanos}-{sequence}",
        process::id()
    ))
}

fn write_atomically_with<F>(target: &Path, write_contents: F) -> Result<(), String>
where
    F: FnOnce(&mut File) -> Result<(), String>,
{
    let parent = target
        .parent()
        .ok_or_else(|| format!("{} has no parent directory", target.display()))?;
    fs::create_dir_all(parent)
        .map_err(|error| format!("failed to create {}: {error}", parent.display()))?;
    let temp_path = temp_path_for(target);

    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp_path)
            .map_err(|error| format!("failed to create {}: {error}", temp_path.display()))?;
        write_contents(&mut file)?;
        file.sync_all()
            .map_err(|error| format!("failed to sync {}: {error}", temp_path.display()))?;
        drop(file);
        fs::rename(&temp_path, target).map_err(|error| {
            format!(
                "failed to replace {} with {}: {error}",
                target.display(),
                temp_path.display()
            )
        })?;
        Ok(())
    })();

    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result
}

fn validate_meta(meta: &VizStateSnapshotMeta) -> Result<(), String> {
    if meta.schema_version != VIZSTATE_SNAPSHOT_SCHEMA_VERSION {
        return Err(format!(
            "unsupported vizstate schema version {}; expected {}",
            meta.schema_version, VIZSTATE_SNAPSHOT_SCHEMA_VERSION
        ));
    }
    if meta.app_version.trim().is_empty() {
        return Err("vizstate app version must not be empty".to_string());
    }
    if meta.app_version.len() > MAX_APP_VERSION_BYTES {
        return Err(format!(
            "vizstate app version exceeds {MAX_APP_VERSION_BYTES} bytes"
        ));
    }
    Ok(())
}

fn build_snapshot_payload(
    state_json: &str,
    meta: &VizStateSnapshotMeta,
) -> Result<Vec<u8>, String> {
    validate_meta(meta)?;
    if state_json.len() > MAX_VIZSTATE_SNAPSHOT_BYTES {
        return Err(format!(
            "vizstate payload is oversized: {} bytes exceeds {} bytes",
            state_json.len(),
            MAX_VIZSTATE_SNAPSHOT_BYTES
        ));
    }
    let state: Value = serde_json::from_str(state_json)
        .map_err(|error| format!("vizstate payload is not valid JSON: {error}"))?;
    if !state.is_object() {
        return Err("vizstate payload must be a JSON object".to_string());
    }
    let generated_at_ms = state
        .get("generatedAtMs")
        .and_then(Value::as_u64)
        .ok_or_else(|| "vizstate payload is missing numeric generatedAtMs".to_string())?;
    if generated_at_ms != meta.generated_at_ms {
        return Err(format!(
            "vizstate generatedAtMs mismatch: state has {generated_at_ms}, meta has {}",
            meta.generated_at_ms
        ));
    }

    // v1 deliberately exposes state only as this machine-local file. If a
    // loopback HTTP endpoint is added later, it should reuse this validated
    // envelope at this boundary rather than bypassing the collector contract.
    let envelope = json!({
        "meta": {
            "schemaVersion": meta.schema_version,
            "generatedAtMs": meta.generated_at_ms,
            "appVersion": meta.app_version,
        },
        "state": state,
    });
    serde_json::to_vec(&envelope)
        .map_err(|error| format!("failed to encode vizstate snapshot: {error}"))
}

pub fn write_vizstate_snapshot_to_path(
    target: &Path,
    state_json: &str,
    meta: &VizStateSnapshotMeta,
) -> Result<(), String> {
    let payload = build_snapshot_payload(state_json, meta)?;
    write_atomically_with(target, |file| {
        file.write_all(&payload)
            .map_err(|error| format!("failed to write {}: {error}", target.display()))
    })
}

pub fn write_vizstate_snapshot_sync(
    state_json: String,
    meta: VizStateSnapshotMeta,
) -> Result<(), String> {
    let target = vizstate_snapshot_path()?;
    write_vizstate_snapshot_to_path(&target, &state_json, &meta)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(generated_at_ms: u64) -> VizStateSnapshotMeta {
        VizStateSnapshotMeta {
            schema_version: VIZSTATE_SNAPSHOT_SCHEMA_VERSION,
            generated_at_ms,
            app_version: "0.1.0".to_string(),
        }
    }

    #[test]
    fn resolves_the_windows_roaming_appdata_path() {
        let path = resolve_snapshot_path_for(
            SnapshotPlatform::Windows,
            Some(OsStr::new(r"C:\Users\me\AppData\Roaming")),
            None,
            None,
        )
        .expect("windows path");
        assert_eq!(
            path,
            PathBuf::from(r"C:\Users\me\AppData\Roaming")
                .join("orca-visualiser")
                .join("vizstate.json")
        );
    }

    #[test]
    fn resolves_the_macos_application_support_path() {
        let path = resolve_snapshot_path_for(
            SnapshotPlatform::MacOS,
            None,
            None,
            Some(OsStr::new("/Users/me")),
        )
        .expect("macos path");
        assert_eq!(
            path,
            PathBuf::from("/Users/me")
                .join("Library")
                .join("Application Support")
                .join("orca-visualiser")
                .join("vizstate.json")
        );
    }

    #[test]
    fn resolves_linux_xdg_and_home_fallback_paths() {
        let xdg = resolve_snapshot_path_for(
            SnapshotPlatform::Linux,
            None,
            Some(OsStr::new("/xdg/data")),
            Some(OsStr::new("/home/me")),
        )
        .expect("xdg path");
        assert_eq!(
            xdg,
            PathBuf::from("/xdg/data")
                .join("orca-visualiser")
                .join("vizstate.json")
        );

        let fallback = resolve_snapshot_path_for(
            SnapshotPlatform::Linux,
            None,
            None,
            Some(OsStr::new("/home/me")),
        )
        .expect("home fallback path");
        assert_eq!(
            fallback,
            PathBuf::from("/home/me")
                .join(".local")
                .join("share")
                .join("orca-visualiser")
                .join("vizstate.json")
        );
    }

    #[test]
    fn path_resolution_reports_missing_platform_roots() {
        assert!(resolve_snapshot_path_for(SnapshotPlatform::Windows, None, None, None).is_err());
        assert!(resolve_snapshot_path_for(SnapshotPlatform::MacOS, None, None, None).is_err());
        assert!(resolve_snapshot_path_for(SnapshotPlatform::Linux, None, None, None).is_err());
    }

    #[test]
    fn failed_mid_write_leaves_the_old_file_and_no_temp_partials() {
        let temp = tempfile::tempdir().expect("tempdir");
        let target = temp.path().join("vizstate.json");
        fs::write(&target, "old complete snapshot").expect("seed target");

        let error = write_atomically_with(&target, |file| {
            file.write_all(b"{\"partial\":")
                .map_err(|io_error| format!("write failed: {io_error}"))?;
            Err("simulated crash mid-write".to_string())
        })
        .expect_err("write must fail");

        assert!(error.contains("simulated crash"));
        assert_eq!(
            fs::read_to_string(&target).expect("old target remains"),
            "old complete snapshot"
        );
        let leftovers = fs::read_dir(temp.path())
            .expect("read tempdir")
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name() != "vizstate.json")
            .count();
        assert_eq!(leftovers, 0, "temporary partial files must be removed");
    }

    #[test]
    fn oversized_state_payload_is_rejected_before_writing() {
        let temp = tempfile::tempdir().expect("tempdir");
        let target = temp.path().join("vizstate.json");
        let padding = "x".repeat(MAX_VIZSTATE_SNAPSHOT_BYTES);
        let state_json = format!(
            "{{\"version\":1,\"generatedAtMs\":123456789,\"padding\":\"{padding}\"}}"
        );
        assert!(state_json.len() > MAX_VIZSTATE_SNAPSHOT_BYTES);

        let error = write_vizstate_snapshot_to_path(&target, &state_json, &meta(123456789))
            .expect_err("oversized payload must fail");

        assert!(error.contains("oversized"));
        assert!(!target.exists());
    }

    #[test]
    fn snapshot_round_trips_the_vizstate_inside_a_meta_envelope() {
        let temp = tempfile::tempdir().expect("tempdir");
        let target = temp.path().join("vizstate.json");
        let state_json = r#"{
            "version": 1,
            "mode": "live",
            "generatedAtMs": 123456789,
            "run": {"id":"run_1","objective":"test"},
            "runs": [],
            "coordinator": null,
            "agents": [],
            "branches": [],
            "tasks": [],
            "messages": [],
            "latestReport": null,
            "stats": {
                "agentsRunning": 0,
                "agentsTotal": 0,
                "openTasks": 0,
                "completedTasks": 0,
                "failedTasks": 0,
                "messagesPerMinute": 0,
                "ram": null,
                "spend": null
            },
            "ramSeries": [],
            "markers": [],
            "sources": {},
            "machine": null
        }"#;

        write_vizstate_snapshot_to_path(&target, state_json, &meta(123456789))
            .expect("write snapshot");

        let written = fs::read_to_string(&target).expect("read snapshot");
        let parsed: Value = serde_json::from_str(&written).expect("parse snapshot");
        let original: Value = serde_json::from_str(state_json).expect("parse original");
        assert_eq!(parsed["meta"]["schemaVersion"], json!(1));
        assert_eq!(parsed["meta"]["generatedAtMs"], json!(123456789));
        assert_eq!(parsed["meta"]["appVersion"], json!("0.1.0"));
        assert_eq!(parsed["state"], original);

        let updated_state_json = state_json.replace("123456789", "223456789");
        write_vizstate_snapshot_to_path(&target, &updated_state_json, &meta(223456789))
            .expect("replace snapshot");
        let replaced: Value = serde_json::from_str(
            &fs::read_to_string(&target).expect("read replaced snapshot"),
        )
        .expect("parse replaced snapshot");
        let updated: Value = serde_json::from_str(&updated_state_json).expect("parse updated original");
        assert_eq!(replaced["meta"]["generatedAtMs"], json!(223456789));
        assert_eq!(replaced["state"], updated);
    }

    #[test]
    fn mismatched_or_invalid_generated_at_is_rejected() {
        let temp = tempfile::tempdir().expect("tempdir");
        let target = temp.path().join("vizstate.json");
        let state_json = r#"{"version":1,"generatedAtMs":100}"#;
        assert!(write_vizstate_snapshot_to_path(&target, state_json, &meta(101)).is_err());
        assert!(!target.exists());

        let invalid_json = r#"{"version":1,"generatedAtMs":"100"}"#;
        assert!(write_vizstate_snapshot_to_path(&target, invalid_json, &meta(100)).is_err());
        assert!(!target.exists());
    }
}
