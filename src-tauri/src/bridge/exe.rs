use serde::Serialize;
use std::collections::HashMap;
use std::env;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use super::settings::current_machine_settings;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Executable {
    Orca,
    Devin,
    Git,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DiscoverySource {
    Override,
    Path,
    Standard,
    LoginShell,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LookedPath {
    pub kind: String,
    pub path: String,
    pub outcome: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Discovery {
    pub found: Option<PathBuf>,
    pub source: Option<DiscoverySource>,
    pub looked: Vec<LookedPath>,
}

impl Discovery {
    fn found(path: PathBuf, source: DiscoverySource, looked: Vec<LookedPath>) -> Self {
        Self {
            found: Some(path),
            source: Some(source),
            looked,
        }
    }

    fn missing(looked: Vec<LookedPath>) -> Self {
        Self {
            found: None,
            source: None,
            looked,
        }
    }
}

fn looked(kind: &str, path: impl AsRef<Path>, outcome: &str) -> LookedPath {
    LookedPath {
        kind: kind.to_string(),
        path: path.as_ref().display().to_string(),
        outcome: outcome.to_string(),
    }
}

pub fn search_executable_candidates(
    file_name: &str,
    override_path: Option<PathBuf>,
    path_value: Option<&OsStr>,
    standard_candidates: Vec<PathBuf>,
    exists: impl Fn(&Path) -> bool,
) -> Discovery {
    let mut looked_paths = Vec::new();

    if let Some(override_path) = override_path {
        return if exists(&override_path) {
            looked_paths.push(looked("override", &override_path, "found"));
            Discovery::found(override_path, DiscoverySource::Override, looked_paths)
        } else {
            looked_paths.push(looked("override", &override_path, "missing"));
            Discovery::missing(looked_paths)
        };
    }

    if let Some(path_value) = path_value {
        for directory in env::split_paths(path_value) {
            if directory.as_os_str().is_empty() {
                continue;
            }
            let candidate = directory.join(file_name);
            if exists(&candidate) {
                looked_paths.push(looked("path", &candidate, "found"));
                return Discovery::found(candidate, DiscoverySource::Path, looked_paths);
            }
            looked_paths.push(looked("path", &candidate, "missing"));
        }
    }

    for candidate in standard_candidates {
        if exists(&candidate) {
            looked_paths.push(looked("standard", &candidate, "found"));
            return Discovery::found(candidate, DiscoverySource::Standard, looked_paths);
        }
        looked_paths.push(looked("standard", &candidate, "missing"));
    }

    Discovery::missing(looked_paths)
}

static CACHE: OnceLock<Mutex<HashMap<Executable, PathBuf>>> = OnceLock::new();

fn cache() -> &'static Mutex<HashMap<Executable, PathBuf>> {
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn resolve(kind: Executable) -> Result<PathBuf, String> {
    if let Some(path) = cache()
        .lock()
        .expect("executable cache poisoned")
        .get(&kind)
    {
        return Ok(path.clone());
    }

    let path = resolve_uncached(kind)?;
    cache()
        .lock()
        .expect("executable cache poisoned")
        .insert(kind, path.clone());
    Ok(path)
}

pub fn prime(kind: Executable, path: &Path) {
    cache()
        .lock()
        .expect("executable cache poisoned")
        .insert(kind, path.to_path_buf());
}

pub fn invalidate(kind: Executable) {
    cache()
        .lock()
        .expect("executable cache poisoned")
        .remove(&kind);
}

pub fn executable_file_name(kind: Executable) -> &'static str {
    #[cfg(windows)]
    {
        match kind {
            Executable::Orca => "orca.exe",
            Executable::Devin => "devin.exe",
            Executable::Git => "git.exe",
        }
    }
    #[cfg(target_os = "macos")]
    {
        match kind {
            Executable::Orca => "orca",
            Executable::Devin => "devin",
            Executable::Git => "git",
        }
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        match kind {
            // GNOME owns bare `orca` on Linux; Orca's CLI is deliberately `orca-ide`.
            Executable::Orca => "orca-ide",
            Executable::Devin => "devin",
            Executable::Git => "git",
        }
    }
}

pub fn find_in_path(file_name: &str, path_value: Option<&OsStr>) -> Option<PathBuf> {
    let path_value = path_value?;
    for directory in env::split_paths(path_value) {
        if directory.as_os_str().is_empty() {
            continue;
        }
        let candidate = directory.join(file_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn existing_file(path: PathBuf) -> Option<PathBuf> {
    path.is_file().then_some(path)
}

fn configured_orca_override() -> Option<PathBuf> {
    current_machine_settings()
        .orca_binary
        .map(PathBuf::from)
}

#[cfg(windows)]
fn standard_candidates(kind: Executable) -> Vec<PathBuf> {
    let name = executable_file_name(kind);
    match kind {
        Executable::Orca => env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|p| {
                vec![p
                    .join("Programs")
                    .join("orca")
                    .join("resources")
                    .join("bin")
                    .join(name)]
            })
            .unwrap_or_default(),
        Executable::Devin => env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|p| vec![p.join("devin").join("cli").join("bin").join(name)])
            .unwrap_or_default(),
        Executable::Git => env::var_os("ProgramFiles")
            .map(PathBuf::from)
            .map(|p| vec![p.join("Git").join("cmd").join(name)])
            .unwrap_or_default(),
    }
}

#[cfg(target_os = "macos")]
fn standard_candidates(kind: Executable) -> Vec<PathBuf> {
    let name = executable_file_name(kind);
    let home = env::var_os("HOME").map(PathBuf::from);
    let mut candidates = vec![
        PathBuf::from("/opt/homebrew/bin").join(name),
        PathBuf::from("/usr/local/bin").join(name),
    ];
    if let Some(home) = &home {
        candidates.push(home.join(".local").join("bin").join(name));
    }
    if kind == Executable::Orca {
        candidates.push(PathBuf::from(
            "/Applications/Orca.app/Contents/Resources/bin/orca",
        ));
        if let Some(home) = &home {
            candidates.push(home.join("Applications/Orca.app/Contents/Resources/bin/orca"));
        }
    }
    candidates
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn standard_candidates(kind: Executable) -> Vec<PathBuf> {
    let name = executable_file_name(kind);
    let home = env::var_os("HOME").map(PathBuf::from);
    let mut candidates = Vec::new();
    if let Some(home) = &home {
        candidates.push(home.join(".local").join("bin").join(name));
    }
    candidates.push(PathBuf::from("/usr/local/bin").join(name));
    candidates.push(PathBuf::from("/usr/bin").join(name));
    if kind == Executable::Orca {
        candidates.push(PathBuf::from("/opt/Orca/resources/bin/orca-ide"));
        candidates.push(PathBuf::from("/opt/Orca/orca-ide"));
    }
    candidates
}

fn automatic_discovery(kind: Executable, login_shell_timeout: Option<Duration>) -> Discovery {
    let name = executable_file_name(kind);
    let override_path = if kind == Executable::Orca {
        configured_orca_override()
    } else {
        None
    };
    let mut discovery = search_executable_candidates(
        name,
        override_path,
        env::var_os("PATH").as_deref(),
        standard_candidates(kind),
        |path| path.is_file(),
    );

    #[cfg(target_os = "macos")]
    if discovery.found.is_none() && discovery.source.is_none() {
        if let Some(timeout) = login_shell_timeout {
            if let Some(path) = resolve_from_login_shell(kind, timeout) {
                discovery.looked.push(looked(
                    "login-shell",
                    Path::new("login shell PATH"),
                    "found",
                ));
                discovery.found = Some(path);
                discovery.source = Some(DiscoverySource::LoginShell);
            } else {
                discovery.looked.push(looked(
                    "login-shell",
                    Path::new("login shell PATH"),
                    "missing",
                ));
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = login_shell_timeout;

    discovery
}

pub fn discover_executable(kind: Executable, login_shell_timeout: Option<Duration>) -> Discovery {
    automatic_discovery(kind, login_shell_timeout)
}

fn resolve_uncached(kind: Executable) -> Result<PathBuf, String> {
    discover_executable(kind, Some(Duration::from_secs(3)))
        .found
        .ok_or_else(|| format!("{} not found", executable_file_name(kind)))
}

#[cfg(target_os = "macos")]
fn resolve_from_login_shell(kind: Executable, timeout: Duration) -> Option<PathBuf> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::Instant;

    let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let command = format!("command -v {}", executable_file_name(kind));
    let mut child = Command::new(shell)
        .arg("-l")
        .arg("-c")
        .arg(command)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    let started = Instant::now();
    loop {
        if let Ok(Some(_)) = child.try_wait() {
            break;
        }
        if started.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(20));
    }

    let mut stdout = String::new();
    child.stdout.take()?.read_to_string(&mut stdout).ok()?;
    let line = stdout.lines().map(str::trim).next()?;
    let path = PathBuf::from(line);
    existing_file(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_search_finds_exact_executable() {
        let temp = tempfile::tempdir().expect("tempdir");
        let exe_name = if cfg!(windows) { "orca.exe" } else { "orca" };
        let exe = temp.path().join(exe_name);
        std::fs::write(&exe, b"x").expect("write executable placeholder");
        let path_value = env::join_paths([temp.path()]).expect("join path");
        assert_eq!(find_in_path(exe_name, Some(&path_value)), Some(exe));
    }

    #[test]
    fn path_search_does_not_pick_cmd_shim_on_windows() {
        let temp = tempfile::tempdir().expect("tempdir");
        let cmd = temp.path().join("orca.cmd");
        std::fs::write(cmd, b"x").expect("write cmd placeholder");
        let path_value = env::join_paths([temp.path()]).expect("join path");
        assert_eq!(find_in_path("orca.exe", Some(&path_value)), None);
    }

    #[test]
    fn path_search_handles_missing_or_empty_entries() {
        let missing = if cfg!(windows) {
            r"C:\definitely-missing-orca"
        } else {
            "/definitely-missing-orca"
        };
        let path_value = env::join_paths([std::path::Path::new(missing)]).expect("join path");
        assert_eq!(
            find_in_path("definitely-not-present", Some(&path_value)),
            None
        );
        assert_eq!(find_in_path("definitely-not-present", None), None);
    }

    #[test]
    fn discovery_order_is_path_before_standard_with_mocked_filesystem() {
        let first = PathBuf::from("/mock/empty-bin");
        let second = PathBuf::from("/mock/path-bin");
        let standard = PathBuf::from("/mock/standard/orca");
        let path_hit = second.join("orca");
        let path_value = env::join_paths([&first, &second]).expect("join paths");
        let discovery = search_executable_candidates(
            "orca",
            None,
            Some(&path_value),
            vec![standard],
            |path| path == path_hit,
        );
        assert_eq!(discovery.found, Some(path_hit.clone()));
        assert_eq!(discovery.source, Some(DiscoverySource::Path));
        let looked: Vec<(String, String, String)> = discovery
            .looked
            .iter()
            .map(|entry| (entry.kind.clone(), entry.path.clone(), entry.outcome.clone()))
            .collect();
        assert_eq!(
            looked,
            [
                ("path".to_string(), first.join("orca").display().to_string(), "missing".to_string()),
                ("path".to_string(), path_hit.display().to_string(), "found".to_string()),
            ]
        );
    }

    #[test]
    fn discovery_falls_through_to_standard_locations_in_order() {
        let path_dir = PathBuf::from("/mock/empty-bin");
        let first_standard = PathBuf::from("/mock/first/orca");
        let second_standard = PathBuf::from("/mock/second/orca");
        let path_value = env::join_paths([&path_dir]).expect("join paths");
        let discovery = search_executable_candidates(
            "orca",
            None,
            Some(&path_value),
            vec![first_standard, second_standard.clone()],
            |path| path == second_standard,
        );
        assert_eq!(discovery.found, Some(second_standard));
        assert_eq!(discovery.source, Some(DiscoverySource::Standard));
        assert_eq!(discovery.looked.len(), 3);
        assert_eq!(discovery.looked[1].kind, "standard");
        assert_eq!(discovery.looked[1].outcome, "missing");
        assert_eq!(discovery.looked[2].outcome, "found");
    }

    #[test]
    fn discovery_override_is_explicit_and_does_not_fall_through() {
        let override_path = PathBuf::from("/mock/missing-orca");
        let path_dir = PathBuf::from("/mock/path-bin");
        let path_value = env::join_paths([&path_dir]).expect("join paths");
        let discovery = search_executable_candidates(
            "orca",
            Some(override_path.clone()),
            Some(&path_value),
            vec![PathBuf::from("/mock/standard/orca")],
            |_| false,
        );
        assert_eq!(discovery.found, None);
        assert_eq!(discovery.looked.len(), 1);
        assert_eq!(discovery.looked[0].kind, "override");
    }

    #[test]
    fn linux_orca_cli_name_is_not_the_gnome_screen_reader() {
        if cfg!(all(not(windows), not(target_os = "macos"))) {
            assert_eq!(executable_file_name(Executable::Orca), "orca-ide");
        }
    }
}
