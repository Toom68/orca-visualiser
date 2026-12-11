use std::collections::HashMap;
use std::env;
use std::ffi::OsStr;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Executable {
    Orca,
    Devin,
    Git,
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

pub fn invalidate(kind: Executable) {
    cache()
        .lock()
        .expect("executable cache poisoned")
        .remove(&kind);
}

fn executable_file_name(kind: Executable) -> &'static str {
    #[cfg(windows)]
    {
        match kind {
            Executable::Orca => "orca.exe",
            Executable::Devin => "devin.exe",
            Executable::Git => "git.exe",
        }
    }
    #[cfg(not(windows))]
    {
        match kind {
            Executable::Orca => "orca",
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

#[cfg(windows)]
fn resolve_uncached(kind: Executable) -> Result<PathBuf, String> {
    let name = executable_file_name(kind);
    if let Some(path) = find_in_path(name, env::var_os("PATH").as_deref()) {
        return Ok(path);
    }

    let fallback = match kind {
        Executable::Orca => env::var_os("LOCALAPPDATA").map(PathBuf::from).map(|p| {
            p.join("Programs")
                .join("orca")
                .join("resources")
                .join("bin")
                .join("orca.exe")
        }),
        Executable::Devin => env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .map(|p| p.join("devin").join("cli").join("bin").join("devin.exe")),
        Executable::Git => env::var_os("ProgramFiles")
            .map(PathBuf::from)
            .map(|p| p.join("Git").join("cmd").join("git.exe")),
    };

    fallback
        .and_then(existing_file)
        .ok_or_else(|| format!("{} not found", name))
}

#[cfg(target_os = "macos")]
fn resolve_uncached(kind: Executable) -> Result<PathBuf, String> {
    let name = executable_file_name(kind);
    if let Some(path) = resolve_from_login_shell(kind) {
        return Ok(path);
    }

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
        .into_iter()
        .find_map(existing_file)
        .ok_or_else(|| format!("{} not found", name))
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn resolve_uncached(kind: Executable) -> Result<PathBuf, String> {
    let name = executable_file_name(kind);
    find_in_path(name, env::var_os("PATH").as_deref()).ok_or_else(|| format!("{} not found", name))
}

#[cfg(target_os = "macos")]
fn resolve_from_login_shell(kind: Executable) -> Option<PathBuf> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};

    let shell = env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let mut child = Command::new(shell)
        .arg("-l")
        .arg("-c")
        .arg("command -v orca; command -v devin; command -v git")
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
        if started.elapsed() > Duration::from_secs(3) {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(Duration::from_millis(20));
    }

    let mut stdout = String::new();
    child.stdout.take()?.read_to_string(&mut stdout).ok()?;
    let expected_suffix = format!("/{}", executable_file_name(kind));
    let line = stdout
        .lines()
        .map(str::trim)
        .find(|line| line.ends_with(&expected_suffix))?;
    let path = PathBuf::from(line);
    path.is_file().then_some(path)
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
}
