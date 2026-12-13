use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

const SETTINGS_FILE_NAME: &str = "machine-settings.json";
const APP_CONFIG_DIR_NAME: &str = "com.toom68.orcavisualiser";

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct MachineSettings {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub orca_binary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub devin_data_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice_volume: Option<f32>,
}

pub fn normalize_settings(settings: &MachineSettings) -> MachineSettings {
    let clean = |value: &Option<String>| {
        value
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let volume = |value: &Option<f32>| {
        value
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(0.0, 1.0))
    };
    MachineSettings {
        orca_binary: clean(&settings.orca_binary),
        devin_data_dir: clean(&settings.devin_data_dir),
        voice_enabled: settings.voice_enabled,
        voice_volume: volume(&settings.voice_volume),
    }
}

#[derive(Clone, Debug)]
pub struct SettingsStore {
    path: PathBuf,
}

impl SettingsStore {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &PathBuf {
        &self.path
    }

    pub fn load(&self) -> Result<MachineSettings, String> {
        let Ok(contents) = fs::read_to_string(&self.path) else {
            return Ok(MachineSettings::default());
        };
        if contents.trim().is_empty() {
            return Ok(MachineSettings::default());
        }
        serde_json::from_str::<MachineSettings>(&contents)
            .map(|settings| normalize_settings(&settings))
            .map_err(|error| format!("failed to parse {}: {error}", self.path.display()))
    }

    pub fn save(&self, settings: &MachineSettings) -> Result<(), String> {
        let settings = normalize_settings(settings);
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)
                .map_err(|error| format!("failed to create {}: {error}", parent.display()))?;
        }
        let json = serde_json::to_string_pretty(&settings)
            .map_err(|error| format!("failed to encode machine settings: {error}"))?;
        fs::write(&self.path, format!("{json}\n"))
            .map_err(|error| format!("failed to write {}: {error}", self.path.display()))
    }
}

struct SettingsState {
    store: SettingsStore,
    loaded: Option<Result<MachineSettings, String>>,
}

fn fallback_config_path() -> PathBuf {
    #[cfg(windows)]
    {
        if let Some(appdata) = env::var_os("APPDATA") {
            return PathBuf::from(appdata)
                .join(APP_CONFIG_DIR_NAME)
                .join(SETTINGS_FILE_NAME);
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = env::var_os("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join(APP_CONFIG_DIR_NAME)
                .join(SETTINGS_FILE_NAME);
        }
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        if let Some(xdg) = env::var_os("XDG_CONFIG_HOME") {
            return PathBuf::from(xdg)
                .join(APP_CONFIG_DIR_NAME)
                .join(SETTINGS_FILE_NAME);
        }
        if let Some(home) = env::var_os("HOME") {
            return PathBuf::from(home)
                .join(".config")
                .join(APP_CONFIG_DIR_NAME)
                .join(SETTINGS_FILE_NAME);
        }
    }
    PathBuf::from(SETTINGS_FILE_NAME)
}

static SETTINGS_STATE: OnceLock<Mutex<SettingsState>> = OnceLock::new();

fn state() -> &'static Mutex<SettingsState> {
    SETTINGS_STATE.get_or_init(|| {
        Mutex::new(SettingsState {
            store: SettingsStore::new(fallback_config_path()),
            loaded: None,
        })
    })
}

pub fn configure_settings_path(path: PathBuf) {
    let mut state = state().lock().expect("settings state poisoned");
    state.store = SettingsStore::new(path);
    state.loaded = None;
}

pub fn settings_file_path() -> PathBuf {
    state()
        .lock()
        .expect("settings state poisoned")
        .store
        .path()
        .clone()
}

pub fn load_machine_settings() -> Result<MachineSettings, String> {
    let mut state = state().lock().expect("settings state poisoned");
    if let Some(loaded) = &state.loaded {
        return loaded.clone();
    }
    let loaded = state.store.load();
    state.loaded = Some(loaded.clone());
    loaded
}

pub fn current_machine_settings() -> MachineSettings {
    load_machine_settings().unwrap_or_default()
}

pub fn save_machine_settings(settings: &MachineSettings) -> Result<(), String> {
    let normalized = normalize_settings(settings);
    let mut state = state().lock().expect("settings state poisoned");
    state.store.save(&normalized)?;
    state.loaded = Some(Ok(normalized));
    Ok(())
}

#[cfg(test)]
pub fn clear_settings_cache_for_tests() {
    let mut state = state().lock().expect("settings state poisoned");
    state.loaded = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_override_strings_normalize_to_automatic_discovery() {
        let settings = normalize_settings(&MachineSettings {
            orca_binary: Some("  ".to_string()),
            devin_data_dir: Some("".to_string()),
            ..Default::default()
        });
        assert_eq!(settings, MachineSettings::default());
    }

    #[test]
    fn store_round_trips_settings_without_localstorage() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("machine-settings.json");
        let store = SettingsStore::new(path.clone());
        let settings = MachineSettings {
            orca_binary: Some(if cfg!(windows) {
                r"C:\Tools\Orca\orca.exe".to_string()
            } else {
                "/opt/orca/orca".to_string()
            }),
            devin_data_dir: Some(if cfg!(windows) {
                r"D:\DevinData".to_string()
            } else {
                "/var/devin".to_string()
            }),
            voice_enabled: Some(false),
            voice_volume: Some(0.55),
        };
        store.save(&settings).expect("save settings");
        assert_eq!(store.load().expect("load settings"), settings);
        let written = std::fs::read_to_string(path).expect("written settings");
        assert!(written.contains("orcaBinary"));
        assert!(written.contains("devinDataDir"));
        assert!(written.contains("voiceEnabled"));
        assert!(written.contains("voiceVolume"));
    }
}
