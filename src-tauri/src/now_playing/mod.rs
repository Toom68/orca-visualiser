use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NowPlayingArtwork {
    pub bytes_base64: String,
    pub mime_type: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NowPlayingCapabilities {
    pub previous: bool,
    pub toggle: bool,
    pub next: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct NowPlayingSnapshot {
    pub status: String,
    pub title: String,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub player: Option<String>,
    pub session_id: Option<String>,
    pub duration_ms: Option<f64>,
    pub position_ms: Option<f64>,
    pub position_updated_at_ms: Option<f64>,
    pub playback_rate: Option<f64>,
    pub artwork: Option<NowPlayingArtwork>,
    pub capabilities: NowPlayingCapabilities,
    pub updated_at_ms: f64,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum NowPlayingTransportCommand {
    Previous,
    Toggle,
    Next,
}

pub fn empty_capabilities() -> NowPlayingCapabilities {
    NowPlayingCapabilities { previous: false, toggle: false, next: false }
}

pub fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

#[cfg(target_os = "macos")]
pub mod macos;
#[cfg(target_os = "windows")]
pub mod windows;

pub fn snapshot() -> Result<Option<NowPlayingSnapshot>, String> {
    #[cfg(target_os = "windows")]
    return windows::snapshot();
    #[cfg(target_os = "macos")]
    return macos::snapshot();
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    return Ok(None);
}

pub fn control(command: NowPlayingTransportCommand) -> Result<bool, String> {
    #[cfg(target_os = "windows")]
    return windows::control(command);
    #[cfg(target_os = "macos")]
    return macos::control(command);
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    return Ok(false);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transport_command_uses_frontend_wire_names() {
        assert_eq!(serde_json::from_str::<NowPlayingTransportCommand>("\"toggle\"").unwrap(), NowPlayingTransportCommand::Toggle);
        assert_eq!(serde_json::from_str::<NowPlayingTransportCommand>("\"previous\"").unwrap(), NowPlayingTransportCommand::Previous);
        assert_eq!(serde_json::from_str::<NowPlayingTransportCommand>("\"next\"").unwrap(), NowPlayingTransportCommand::Next);
    }

    #[test]
    fn snapshot_serializes_camel_case() {
        let s = NowPlayingSnapshot {
            status: "playing".into(), title: "Title".into(), artist: None, album: None,
            player: None, session_id: None, duration_ms: Some(1.0), position_ms: None,
            position_updated_at_ms: None, playback_rate: None, artwork: None,
            capabilities: empty_capabilities(), updated_at_ms: 2.0,
        };
        let v = serde_json::to_value(s).unwrap();
        assert!(v.get("durationMs").is_some());
        assert!(v.get("updatedAtMs").is_some());
    }
}
