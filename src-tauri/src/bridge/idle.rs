//! OS-level input idle time — the honest signal for "the user is away".
//!
//! Windows reports it through `GetLastInputInfo` (user32): the tick count of the
//! last input event, measured against `GetTickCount`. macOS reports it through
//! `CGEventSourceSecondsSinceLastEventType` (CoreGraphics, thin FFI — no crate
//! dependency for a single readout). Elsewhere the command reports honest
//! unavailability (`None`) instead of guessing from focus or visibility.

/// Seconds since the last user input anywhere on the machine, or `None` where
/// the OS cannot answer. `None` is a first-class answer: the caller never
/// treats it as zero.
pub fn system_idle_seconds() -> Option<u64> {
    platform_idle_seconds()
}

#[cfg(windows)]
fn platform_idle_seconds() -> Option<u64> {
    use windows::Win32::System::SystemInformation::GetTickCount;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // GetLastInputInfo is a plain BOOL — a FALSE answer means the OS refused.
    let ok = unsafe { GetLastInputInfo(&mut info) };
    if !ok.as_bool() {
        return None;
    }
    // dwTime shares GetTickCount's epoch; wrapping_sub keeps the difference
    // honest across the ~49.7-day u32 rollover.
    let elapsed_ms = unsafe { GetTickCount() }.wrapping_sub(info.dwTime);
    Some((elapsed_ms as u64) / 1000)
}

#[cfg(target_os = "macos")]
fn platform_idle_seconds() -> Option<u64> {
    // HIDSystemState covers every input source; kCGAnyInputEventType (~0)
    // asks for the age of the newest event of any type.
    const K_CG_EVENT_SOURCE_STATE_HID_SYSTEM_STATE: i32 = 1;
    const K_CG_ANY_INPUT_EVENT_TYPE: u32 = u32::MAX;

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(state_id: i32, event_type: u32) -> f64;
    }

    let seconds = unsafe { CGEventSourceSecondsSinceLastEventType(K_CG_EVENT_SOURCE_STATE_HID_SYSTEM_STATE, K_CG_ANY_INPUT_EVENT_TYPE) };
    if seconds.is_finite() && seconds >= 0.0 {
        Some(seconds as u64)
    } else {
        None
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
fn platform_idle_seconds() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The command is registered twice — the build manifest feeds Tauri's
    /// permission generator and the capability file grants it to the window.
    /// A command that exists in only one place silently never works.
    #[test]
    fn system_idle_is_registered_in_both_places() {
        let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let build_rs = std::fs::read_to_string(manifest_dir.join("build.rs")).expect("build.rs readable");
        assert!(
            build_rs.contains("\"system_idle\""),
            "build.rs AppManifest must list \"system_idle\""
        );
        let caps = std::fs::read_to_string(manifest_dir.join("capabilities/default.json")).expect("capabilities readable");
        assert!(
            caps.contains("allow-system-idle"),
            "capabilities/default.json must grant \"allow-system-idle\""
        );
    }

    #[test]
    fn returns_an_honest_answer() {
        let idle = system_idle_seconds();
        #[cfg(any(windows, target_os = "macos"))]
        {
            // Interactive sessions always have a last input; a refusal is still
            // an acceptable honest answer, so only sanity-check the Some case.
            if let Some(seconds) = idle {
                assert!(seconds < 86_400 * 50, "idle time implausibly large: {seconds}s");
            }
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            assert!(idle.is_none(), "unsupported platforms must report unavailability");
        }
    }
}
