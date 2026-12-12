use super::{now_ms, NowPlayingArtwork, NowPlayingSnapshot, NowPlayingTransportCommand};
#[cfg(test)]
use super::empty_capabilities;
use base64::Engine;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as SessionManager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as PlaybackStatus,
};
use windows::Storage::Streams::DataReader;

fn err(e: windows_core::Error) -> String {
    format!("{} ({})", e.message(), e.code().0)
}

fn current_session() -> Result<Option<Session>, String> {
    let manager = SessionManager::RequestAsync().map_err(err)?.join().map_err(err)?;
    match manager.GetCurrentSession() {
        Ok(session) => Ok(Some(session)),
        // WinRT reports a missing current session as S_OK plus a null object;
        // windows-rs exposes that oddity as an error whose HRESULT is zero.
        Err(e) if e.code().0 == 0 => Ok(None),
        Err(e) => Err(err(e)),
    }
}

fn hstring(value: windows_core::Result<windows_core::HSTRING>) -> Option<String> {
    value.ok().map(|v| v.to_string_lossy()).filter(|v| !v.trim().is_empty())
}

fn timespan_ms(value: windows::Foundation::TimeSpan) -> f64 {
    value.duration as f64 / 10_000.0
}

fn unix_ms(value: windows::Foundation::DateTime) -> f64 {
    // WinRT time is 100ns ticks since 1601-01-01 UTC.
    (value.universal_time as f64 / 10_000.0) - 11_644_473_600_000.0
}

fn read_thumbnail(props: &windows::Media::Control::GlobalSystemMediaTransportControlsSessionMediaProperties) -> Option<NowPlayingArtwork> {
    let reference = props.Thumbnail().ok()?;
    let stream = reference.OpenReadAsync().ok()?.join().ok()?;
    let size = stream.Size().ok()?;
    if size == 0 || size > 4 * 1024 * 1024 {
        return None;
    }
    let input = stream.GetInputStreamAt(0).ok()?;
    let reader = DataReader::CreateDataReader(&input).ok()?;
    reader.LoadAsync(size as u32).ok()?.join().ok()?;
    let mut bytes = vec![0u8; size as usize];
    reader.ReadBytes(&mut bytes).ok()?;
    let mime_type = if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg".to_string())
    } else if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        Some("image/png".to_string())
    } else {
        None
    };
    Some(NowPlayingArtwork {
        bytes_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        mime_type,
    })
}

pub fn map_snapshot(
    title: String,
    artist: Option<String>,
    album: Option<String>,
    player: Option<String>,
    status_raw: i32,
    duration_ms: Option<f64>,
    position_ms: Option<f64>,
    position_updated_at_ms: Option<f64>,
    playback_rate: Option<f64>,
    artwork: Option<NowPlayingArtwork>,
    capabilities: super::NowPlayingCapabilities,
) -> Option<NowPlayingSnapshot> {
    if title.trim().is_empty() {
        return None;
    }
    let status = match status_raw {
        x if x == PlaybackStatus::Playing.0 => "playing",
        x if x == PlaybackStatus::Paused.0 => "paused",
        x if x == PlaybackStatus::Stopped.0 || x == PlaybackStatus::Closed.0 => return None,
        _ => "unknown",
    };
    let session_id = player.as_ref().map(|p| format!("{}:{}", p, title));
    Some(NowPlayingSnapshot {
        status: status.into(),
        title,
        artist,
        album,
        player: player.clone(),
        session_id,
        duration_ms,
        position_ms,
        position_updated_at_ms,
        playback_rate,
        artwork,
        capabilities,
        updated_at_ms: now_ms(),
    })
}


fn snapshot_for_session(session: &Session) -> Result<Option<NowPlayingSnapshot>, String> {
    let props = session.TryGetMediaPropertiesAsync().map_err(err)?.join().map_err(err)?;
    let playback = session.GetPlaybackInfo().map_err(err)?;
    let controls = playback.Controls().map_err(err)?;
    let timeline = session.GetTimelineProperties().ok();

    let title = hstring(props.Title()).unwrap_or_default();
    let artist = hstring(props.Artist());
    let album = hstring(props.AlbumTitle());
    let player = hstring(session.SourceAppUserModelId());
    let status = playback.PlaybackStatus().map_err(err)?.0;
    let position_updated_at_ms = timeline.as_ref().and_then(|t| t.LastUpdatedTime().ok()).map(unix_ms);
    let playback_rate = playback.PlaybackRate().ok().and_then(|r| r.Value().ok());
    let capabilities = super::NowPlayingCapabilities {
        previous: controls.IsPreviousEnabled().unwrap_or(false),
        toggle: controls.IsPlayPauseToggleEnabled().unwrap_or(false) || controls.IsPauseEnabled().unwrap_or(false) || controls.IsPlayEnabled().unwrap_or(false),
        next: controls.IsNextEnabled().unwrap_or(false),
    };
    Ok(map_snapshot(
        title,
        artist,
        album,
        player,
        status,
        timeline.as_ref().and_then(|t| t.EndTime().ok()).map(timespan_ms),
        timeline.as_ref().and_then(|t| t.Position().ok()).map(timespan_ms),
        position_updated_at_ms,
        playback_rate,
        read_thumbnail(&props),
        capabilities,
    ))
}

pub fn snapshot() -> Result<Option<NowPlayingSnapshot>, String> {
    match current_session()? {
        Some(session) => snapshot_for_session(&session),
        None => Ok(None),
    }
}

pub fn control(command: NowPlayingTransportCommand) -> Result<bool, String> {
    let Some(session) = current_session()? else { return Ok(false) };
    let result = match command {
        NowPlayingTransportCommand::Previous => session.TrySkipPreviousAsync(),
        NowPlayingTransportCommand::Toggle => session.TryTogglePlayPauseAsync(),
        NowPlayingTransportCommand::Next => session.TrySkipNextAsync(),
    };
    result.map_err(err)?.join().map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_playing_state() {
        let s = map_snapshot("Track".into(), None, None, None, PlaybackStatus::Playing.0, None, None, None, None, None, empty_capabilities()).unwrap();
        assert_eq!(s.status, "playing");
    }

    #[test]
    fn closed_and_stopped_sessions_are_absent() {
        assert!(map_snapshot("Track".into(), None, None, None, PlaybackStatus::Stopped.0, None, None, None, None, None, empty_capabilities()).is_none());
        assert!(map_snapshot("Track".into(), None, None, None, PlaybackStatus::Closed.0, None, None, None, None, None, empty_capabilities()).is_none());
    }

    #[test]
    fn empty_title_is_absent() {
        assert!(map_snapshot(" ".into(), None, None, None, PlaybackStatus::Playing.0, None, None, None, None, None, empty_capabilities()).is_none());
    }
}
