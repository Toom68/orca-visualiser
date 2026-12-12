use super::{now_ms, NowPlayingArtwork, NowPlayingCapabilities, NowPlayingSnapshot, NowPlayingTransportCommand};
use crate::bridge::run::run_process;
use serde_json::Value;
use std::path::{Path, PathBuf};

const CMD_PLAY: i64 = 0;
const CMD_PAUSE: i64 = 1;
const CMD_TOGGLE: i64 = 2;
const CMD_NEXT: i64 = 4;
const CMD_PREVIOUS: i64 = 5;

fn adapter_paths() -> Option<(PathBuf, PathBuf)> {
    let exe = std::env::current_exe().ok()?;
    let exe_dir = exe.parent()?;
    let candidates = [
        exe_dir.join("../Resources/resources/mediaremote-adapter"),
        exe_dir.join("../Resources/mediaremote-adapter"),
        exe_dir.join("resources/mediaremote-adapter"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/mediaremote-adapter"),
    ];
    for root in candidates {
        let script = root.join("mediaremote-adapter.pl");
        let framework = root.join("MediaRemoteAdapter.framework");
        if script.exists() {
            return Some((script, framework));
        }
    }
    None
}

fn invoke_adapter(args: &[&str]) -> Result<String, String> {
    let Some((script, framework)) = adapter_paths() else {
        return Err("bundled MediaRemote adapter is unavailable".into());
    };
    let framework = framework.to_string_lossy().to_string();
    let mut full = vec![script.to_string_lossy().to_string(), framework];
    full.extend(args.iter().map(|s| s.to_string()));
    let output = run_process(Path::new("/usr/bin/perl"), &full)?;
    if output.timed_out {
        return Err("MediaRemote adapter timed out".into());
    }
    if output.exit_code != Some(0) {
        let msg = if output.stderr.trim().is_empty() { output.stdout.trim() } else { output.stderr.trim() };
        return Err(if msg.is_empty() { "MediaRemote adapter failed".into() } else { msg.into() });
    }
    Ok(output.stdout)
}

fn opt_string(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string).filter(|s| !s.is_empty())
}

fn opt_num(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(Value::as_f64)
}

fn command_enabled(payload: &Value, id: i64) -> bool {
    payload.get("supportedCommands").and_then(Value::as_array).map(|commands| {
        commands.iter().any(|c| {
            opt_num(c, "id").map(|n| n as i64) == Some(id) && c.get("enabled").and_then(Value::as_bool).unwrap_or(true)
        })
    }).unwrap_or(true)
}

pub fn map_payload(payload: &Value) -> Option<NowPlayingSnapshot> {
    let title = opt_string(payload, "title")?;
    let playing = payload.get("playing").and_then(Value::as_bool).unwrap_or(false);
    let duration_ms = opt_num(payload, "durationMicros").map(|v| v / 1000.0)
        .or_else(|| opt_num(payload, "duration").map(|v| v * 1000.0));
    let position_ms = opt_num(payload, "elapsedTimeNowMicros").map(|v| v / 1000.0)
        .or_else(|| opt_num(payload, "elapsedTimeMicros").map(|v| v / 1000.0))
        .or_else(|| opt_num(payload, "elapsedTime").map(|v| v * 1000.0));
    let position_updated_at_ms = opt_num(payload, "timestampEpochMicros").map(|v| v / 1000.0)
        .or_else(|| opt_num(payload, "timestamp").map(|v| v * 1000.0));
    let player = opt_string(payload, "bundleIdentifier").or_else(|| opt_string(payload, "parentApplicationBundleIdentifier"));
    let artwork = opt_string(payload, "artworkData").map(|bytes_base64| NowPlayingArtwork {
        bytes_base64,
        mime_type: opt_string(payload, "artworkMimeType"),
    });
    Some(NowPlayingSnapshot {
        status: if playing { "playing" } else { "paused" }.into(),
        title,
        artist: opt_string(payload, "artist"),
        album: opt_string(payload, "album"),
        player,
        session_id: opt_string(payload, "contentItemIdentifier").or_else(|| opt_string(payload, "uniqueIdentifier")),
        duration_ms,
        position_ms,
        position_updated_at_ms,
        playback_rate: opt_num(payload, "playbackRate"),
        artwork,
        capabilities: NowPlayingCapabilities {
            previous: command_enabled(payload, CMD_PREVIOUS),
            toggle: command_enabled(payload, CMD_TOGGLE) || command_enabled(payload, CMD_PLAY) || command_enabled(payload, CMD_PAUSE),
            next: command_enabled(payload, CMD_NEXT),
        },
        updated_at_ms: now_ms(),
    })
}

pub fn snapshot() -> Result<Option<NowPlayingSnapshot>, String> {
    let stdout = match invoke_adapter(&["get", "--micros", "--now"]) {
        Ok(stdout) => stdout,
        Err(msg) if msg.contains("No now playing") || msg.contains("no application") => return Ok(None),
        Err(msg) => return Err(msg),
    };
    let value: Value = serde_json::from_str(stdout.trim()).map_err(|e| format!("invalid MediaRemote payload: {e}"))?;
    Ok(map_payload(&value))
}

pub fn control(command: NowPlayingTransportCommand) -> Result<bool, String> {
    let id = match command {
        NowPlayingTransportCommand::Previous => CMD_PREVIOUS,
        NowPlayingTransportCommand::Toggle => CMD_TOGGLE,
        NowPlayingTransportCommand::Next => CMD_NEXT,
    };
    let id = id.to_string();
    match invoke_adapter(&["send", &id]) {
        Ok(_) => Ok(true),
        Err(_) => Ok(false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_micros_payload() {
        let payload = json!({
            "title":"Track","artist":"Artist","album":"Album","playing":true,
            "durationMicros":180000000.0,"elapsedTimeMicros":60000000.0,
            "timestampEpochMicros":1700000000000000.0,"bundleIdentifier":"com.example.player",
            "artworkMimeType":"image/jpeg","artworkData":"aGk=",
            "supportedCommands":[{"id":4,"enabled":true},{"id":5,"enabled":false},{"id":2,"enabled":true}]
        });
        let s = map_payload(&payload).unwrap();
        assert_eq!(s.status, "playing");
        assert_eq!(s.duration_ms, Some(180000.0));
        assert_eq!(s.position_ms, Some(60000.0));
        assert_eq!(s.artwork.unwrap().bytes_base64, "aGk=");
        assert!(s.capabilities.next);
        assert!(!s.capabilities.previous);
    }

    #[test]
    fn missing_title_means_absent() {
        assert!(map_payload(&json!({"playing":false})).is_none());
    }
}
