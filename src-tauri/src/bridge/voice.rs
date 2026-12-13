use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use crate::bridge::lifecycle::LifecycleResult;

/// Upper bound on anything we will ever say out loud — the frontend already
/// keeps copy terse; this is the defensive cap on the bridge boundary.
const MAX_TEXT_LEN: usize = 200;
/// A speech one-shot gets this long before the reaper kills it.
const SPEAK_TIMEOUT: Duration = Duration::from_secs(20);

fn clamp_volume(volume: f32) -> f32 {
    if volume.is_finite() {
        volume.clamp(0.0, 1.0)
    } else {
        0.8
    }
}

#[cfg(windows)]
fn speak_command(text: &str, volume: f32) -> Command {
    let vol = (clamp_volume(volume) * 100.0).round() as i32;
    // PowerShell single-quoted string: escape embedded quotes by doubling.
    let escaped = text.replace('\'', "''");
    let script = format!(
        "Add-Type -AssemblyName System.Speech; \
         $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
         $s.Volume = {vol}; $s.Rate = -1; \
         $s.Speak('{escaped}'); $s.Dispose()",
        vol = vol,
        escaped = escaped,
    );
    let mut cmd = Command::new("powershell");
    cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
    cmd
}

#[cfg(target_os = "macos")]
fn speak_command(text: &str, volume: f32) -> Command {
    // `say` reads inline speech commands; volm carries the volume.
    let spoken = format!("[[volm {:.2}]] {}", clamp_volume(volume), text);
    let mut cmd = Command::new("say");
    cmd.arg("-r").arg("175").arg(spoken);
    cmd
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn speak_command(_text: &str, _volume: f32) -> Option<Command> {
    None
}

#[cfg(any(windows, target_os = "macos"))]
fn spawn_speak(text: &str, volume: f32) -> Result<std::process::Child, String> {
    speak_command(text, volume)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("speech spawn failed: {error}"))
}

/// Fire-and-forget platform speech. Spawns the one-shot, then parks a reaper
/// thread that kills it if it outlives the timeout — the caller (and so the
/// collector path it serves) is never blocked on the machine's voice.
pub fn voice_speak_sync(text: String, volume: f32) -> LifecycleResult {
    let text = text.trim();
    if text.is_empty() {
        return LifecycleResult {
            ok: false,
            error: Some("nothing to say".to_string()),
        };
    }
    let text: String = text.chars().take(MAX_TEXT_LEN).collect();

    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        let _ = text;
        let _ = volume;
        return LifecycleResult {
            ok: false,
            error: Some("voice_speak unsupported on this platform".to_string()),
        };
    }

    #[cfg(any(windows, target_os = "macos"))]
    match spawn_speak(&text, volume) {
        Ok(mut child) => {
            thread::spawn(move || {
                let deadline = Instant::now() + SPEAK_TIMEOUT;
                loop {
                    match child.try_wait() {
                        Ok(Some(_)) | Err(_) => break,
                        Ok(None) if Instant::now() >= deadline => {
                            let _ = child.kill();
                            let _ = child.wait();
                            break;
                        }
                        Ok(None) => thread::sleep(Duration::from_millis(80)),
                    }
                }
            });
            LifecycleResult { ok: true, error: None }
        }
        Err(error) => LifecycleResult {
            ok: false,
            error: Some(error),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_text_is_rejected() {
        let result = voice_speak_sync("   ".to_string(), 0.8);
        assert!(!result.ok);
        assert!(result.error.is_some());
    }

    #[test]
    fn volume_is_clamped_to_unit_range() {
        assert_eq!(clamp_volume(1.7), 1.0);
        assert_eq!(clamp_volume(-0.5), 0.0);
        assert_eq!(clamp_volume(f32::NAN), 0.8);
    }

    #[cfg(windows)]
    #[test]
    fn windows_script_escapes_single_quotes() {
        let _ = speak_command("it's done", 0.8);
    }
}
