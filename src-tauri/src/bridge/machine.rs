use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::devin_db::{devin_db_candidates, DevinDb};
use super::exe::{discover_executable, prime, DiscoverySource, Executable, LookedPath};
use super::run::{run_process_with_timeout, ProcessOutput};
use super::settings::{current_machine_settings, normalize_settings, MachineSettings};

pub const MINIMUM_ORCA_VERSION: &str = "1.4.292";
pub const MINIMUM_ORCA_VERSION_REASON: &str =
    "1.4.292 is the Orca CLI build whose command output shapes were verified while writing this app; older builds are treated as unverified rather than guessed.";

const PROBE_TIMEOUT: Duration = Duration::from_millis(750);
const LOGIN_SHELL_TIMEOUT: Duration = Duration::from_millis(650);
const MAX_REMOTE_PROBES: usize = 8;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProbeState {
    Ok,
    Missing,
    Unusable,
    BelowMinimum,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecutableProbe {
    pub state: ProbeState,
    pub found: bool,
    pub usable: bool,
    pub version: Option<String>,
    pub runtime_version: Option<String>,
    pub runtime_state: Option<String>,
    pub path: Option<String>,
    pub source: Option<DiscoverySource>,
    pub looked: Vec<LookedPath>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevinDbProbe {
    pub state: ProbeState,
    pub found: bool,
    pub readable: bool,
    pub path: Option<String>,
    pub looked: Vec<LookedPath>,
    pub error: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RemoteListState {
    Ok,
    Unavailable,
    NotProbed,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum RemoteReachability {
    Reachable,
    Unreachable,
    Unknown,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEnvironmentStatus {
    pub id: String,
    pub name: String,
    pub state: RemoteReachability,
    pub version: Option<String>,
    pub detail: Option<String>,
    pub probed: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEnvironmentsProbe {
    pub state: RemoteListState,
    pub error: Option<String>,
    pub environments: Vec<RemoteEnvironmentStatus>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineStatus {
    pub checked_at_ms: u64,
    pub elapsed_ms: u64,
    pub minimum_orca_version: String,
    pub minimum_version_reason: String,
    pub orca: ExecutableProbe,
    pub git: ExecutableProbe,
    pub devin_db: DevinDbProbe,
    pub remotes: RemoteEnvironmentsProbe,
    pub settings: MachineSettings,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

fn argv(words: &[&str]) -> Vec<String> {
    words.iter().map(|word| (*word).to_string()).collect()
}

static MACHINE_CACHE: OnceLock<Mutex<Option<MachineStatus>>> = OnceLock::new();

fn machine_cache() -> &'static Mutex<Option<MachineStatus>> {
    MACHINE_CACHE.get_or_init(|| Mutex::new(None))
}

pub fn invalidate_machine_status() {
    *machine_cache().lock().expect("machine cache poisoned") = None;
}

pub fn machine_status_sync(force: bool) -> MachineStatus {
    if !force {
        if let Some(status) = machine_cache()
            .lock()
            .expect("machine cache poisoned")
            .as_ref()
        {
            return status.clone();
        }
    }
    let status = probe_machine();
    *machine_cache().lock().expect("machine cache poisoned") = Some(status.clone());
    status
}

fn probe_machine() -> MachineStatus {
    let started = Instant::now();
    let settings = current_machine_settings();
    let (orca, git, devin_db) = std::thread::scope(|scope| {
        let orca_handle = scope.spawn(|| probe_orca());
        let git_handle = scope.spawn(|| probe_git());
        let devin_handle = scope.spawn(probe_devin_db);
        (
            orca_handle.join().unwrap_or_else(|_| missing_orca_probe("orca probe failed".to_string())),
            git_handle.join().unwrap_or_else(|_| missing_git_probe("git probe failed".to_string())),
            devin_handle.join().unwrap_or_else(|_| missing_devin_probe("devin db probe failed".to_string())),
        )
    });
    let remotes = probe_remote_environments(&orca);

    MachineStatus {
        checked_at_ms: now_ms(),
        elapsed_ms: started.elapsed().as_millis() as u64,
        minimum_orca_version: MINIMUM_ORCA_VERSION.to_string(),
        minimum_version_reason: MINIMUM_ORCA_VERSION_REASON.to_string(),
        orca,
        git,
        devin_db,
        remotes,
        settings,
    }
}

fn missing_orca_probe(error: String) -> ExecutableProbe {
    ExecutableProbe {
        state: ProbeState::Missing,
        found: false,
        usable: false,
        version: None,
        runtime_version: None,
        runtime_state: None,
        path: None,
        source: None,
        looked: Vec::new(),
        error: Some(error),
    }
}

fn missing_git_probe(error: String) -> ExecutableProbe {
    missing_orca_probe(error)
}

fn missing_devin_probe(error: String) -> DevinDbProbe {
    DevinDbProbe {
        state: ProbeState::Missing,
        found: false,
        readable: false,
        path: None,
        looked: Vec::new(),
        error: Some(error),
    }
}

fn output_error(output: &ProcessOutput) -> Option<String> {
    if output.timed_out {
        return Some("process timed out".to_string());
    }
    if output.exit_code != Some(0) {
        let stderr = output.stderr.trim();
        let stdout = output.stdout.trim();
        return Some(if !stderr.is_empty() {
            stderr.to_string()
        } else if !stdout.is_empty() {
            stdout.chars().take(240).collect()
        } else {
            format!("process exited with code {:?}", output.exit_code)
        });
    }
    None
}

pub fn parse_cli_version(text: &str) -> Option<(u64, u64, u64)> {
    let mut parts = text
        .split(|c: char| !(c.is_ascii_digit() || c == '.'))
        .filter(|part| part.contains('.'));
    while let Some(part) = parts.next() {
        let pieces: Vec<&str> = part.split('.').collect();
        if pieces.len() >= 3 {
            let major = pieces[0].parse::<u64>().ok()?;
            let minor = pieces[1].parse::<u64>().ok()?;
            let patch = pieces[2]
                .trim_end_matches(|c: char| !c.is_ascii_digit())
                .parse::<u64>()
                .ok()?;
            return Some((major, minor, patch));
        }
    }
    None
}

fn version_below(version: (u64, u64, u64), floor: (u64, u64, u64)) -> bool {
    version < floor
}

fn minimum_version_tuple() -> (u64, u64, u64) {
    parse_cli_version(MINIMUM_ORCA_VERSION).expect("valid minimum version")
}

fn validate_orca_binary_with(
    path: &Path,
    runner: impl Fn(&Path, &[String]) -> Result<ProcessOutput, String>,
) -> Result<String, String> {
    if !path.is_absolute() {
        return Err("Use an absolute path to the Orca binary.".to_string());
    }
    if !path.is_file() {
        return Err(format!("{} does not exist or is not a file.", path.display()));
    }
    let args = argv(&["--version"]);
    let output = runner(path, &args).map_err(|error| format!("Could not execute the Orca binary: {error}"))?;
    if let Some(error) = output_error(&output) {
        return Err(format!("Orca did not answer --version cleanly: {error}"));
    }
    let text = format!("{}\n{}", output.stdout, output.stderr);
    parse_cli_version(&text)
        .map(|version| format!("{}.{}.{}", version.0, version.1, version.2))
        .ok_or_else(|| "The file executed, but its --version output was not recognized as an Orca version.".to_string())
}

fn production_probe_runner(path: &Path, args: &[String]) -> Result<ProcessOutput, String> {
    run_process_with_timeout(path, args, Duration::from_millis(1400))
}

pub fn validate_machine_settings_input(settings: &MachineSettings) -> Result<MachineSettings, String> {
    validate_machine_settings_input_with(settings, production_probe_runner)
}

fn validate_machine_settings_input_with(
    settings: &MachineSettings,
    runner: impl Fn(&Path, &[String]) -> Result<ProcessOutput, String>,
) -> Result<MachineSettings, String> {
    let normalized = normalize_settings(settings);
    if let Some(binary) = &normalized.orca_binary {
        validate_orca_binary_with(Path::new(binary), runner)?;
    }
    if let Some(data_dir) = &normalized.devin_data_dir {
        let path = Path::new(data_dir);
        if !path.is_absolute() {
            return Err("Use an absolute path for the Devin data directory.".to_string());
        }
        if !path.exists() {
            return Err(format!("{} does not exist.", path.display()));
        }
        if !(path.is_dir() || path.file_name().is_some_and(|name| name == "sessions.db")) {
            return Err("The data override must be a directory or a sessions.db file.".to_string());
        }
    }
    Ok(normalized)
}

fn probe_orca() -> ExecutableProbe {
    let discovery = discover_executable(Executable::Orca, Some(LOGIN_SHELL_TIMEOUT));
    let mut probe = ExecutableProbe {
        state: ProbeState::Missing,
        found: discovery.found.is_some(),
        usable: false,
        version: None,
        runtime_version: None,
        runtime_state: None,
        path: discovery.found.as_ref().map(|path| path.display().to_string()),
        source: discovery.source.clone(),
        looked: discovery.looked.clone(),
        error: None,
    };
    let Some(path) = discovery.found else {
        probe.error = Some("Orca CLI not found".to_string());
        return probe;
    };
    prime(Executable::Orca, &path);

    let version_output = run_process_with_timeout(&path, &argv(&["--version"]), PROBE_TIMEOUT);
    let version_text = match version_output {
        Ok(output) if output_error(&output).is_none() => format!("{}\n{}", output.stdout, output.stderr),
        Ok(output) => {
            probe.state = ProbeState::Unusable;
            probe.error = output_error(&output);
            return probe;
        }
        Err(error) => {
            probe.state = ProbeState::Unusable;
            probe.error = Some(error);
            return probe;
        }
    };
    let Some(version) = parse_cli_version(&version_text) else {
        probe.state = ProbeState::Unusable;
        probe.error = Some("unrecognized Orca --version output".to_string());
        return probe;
    };
    probe.version = Some(format!("{}.{}.{}", version.0, version.1, version.2));

    let runtime = probe_orca_runtime(&path);
    probe.runtime_version = runtime.0;
    probe.runtime_state = runtime.1;
    let runtime_error = runtime.2;

    if version_below(version, minimum_version_tuple()) {
        probe.state = ProbeState::BelowMinimum;
        probe.usable = false;
        probe.error = runtime_error.or(Some(format!(
            "Orca {} is below the verified floor {}",
            probe.version.as_deref().unwrap_or("unknown"),
            MINIMUM_ORCA_VERSION
        )));
    } else if let Some(error) = runtime_error {
        probe.state = ProbeState::Unusable;
        probe.error = Some(error);
    } else {
        probe.state = ProbeState::Ok;
        probe.usable = true;
    }
    probe
}

fn probe_orca_runtime(path: &Path) -> (Option<String>, Option<String>, Option<String>) {
    let args = argv(&["status", "--json", "--environment", "local"]);
    match run_process_with_timeout(path, &args, PROBE_TIMEOUT) {
        Err(error) => (None, None, Some(error)),
        Ok(output) => {
            let parsed = parse_status_envelope(&output.stdout);
            if let Some((version, state, reachable, detail)) = parsed {
                if reachable {
                    (version, state, None)
                } else {
                    (version, state, Some(detail.unwrap_or_else(|| "Orca runtime is not reachable".to_string())))
                }
            } else if let Some(error) = output_error(&output) {
                (None, None, Some(error))
            } else {
                (None, None, Some("unrecognized Orca status output".to_string()))
            }
        }
    }
}

fn parse_status_envelope(stdout: &str) -> Option<(Option<String>, Option<String>, bool, Option<String>)> {
    let value = serde_json::from_str::<serde_json::Value>(stdout).ok()?;
    let ok = value.get("ok")?.as_bool()?;
    if !ok {
        let message = value
            .get("error")
            .and_then(|error| error.get("message"))
            .and_then(|message| message.as_str())
            .map(str::to_string);
        return Some((None, None, false, message));
    }
    let runtime = value.get("result")?.get("runtime")?;
    let version = runtime
        .get("appVersion")
        .and_then(|version| version.as_str())
        .map(str::to_string);
    let state = runtime
        .get("state")
        .and_then(|state| state.as_str())
        .map(str::to_string);
    let reachable = runtime
        .get("reachable")
        .and_then(|reachable| reachable.as_bool())
        .unwrap_or(false);
    Some((version, state, reachable, None))
}

fn probe_git() -> ExecutableProbe {
    let discovery = discover_executable(Executable::Git, None);
    let mut probe = missing_git_probe("git not found".to_string());
    probe.found = discovery.found.is_some();
    probe.path = discovery.found.as_ref().map(|path| path.display().to_string());
    probe.source = discovery.source.clone();
    probe.looked = discovery.looked.clone();
    let Some(path) = discovery.found else {
        return probe;
    };
    prime(Executable::Git, &path);
    match run_process_with_timeout(&path, &argv(&["--version"]), PROBE_TIMEOUT) {
        Ok(output) if output_error(&output).is_none() => {
            probe.state = ProbeState::Ok;
            probe.usable = true;
            probe.version = Some(output.stdout.trim().trim_start_matches("git version ").to_string());
            probe.error = None;
        }
        Ok(output) => {
            probe.state = ProbeState::Unusable;
            probe.error = output_error(&output);
        }
        Err(error) => {
            probe.state = ProbeState::Unusable;
            probe.error = Some(error);
        }
    }
    probe
}

fn probe_devin_db() -> DevinDbProbe {
    let candidates = devin_db_candidates();
    let mut looked_paths = Vec::new();
    let mut first_read_error: Option<String> = None;
    for candidate in candidates {
        if candidate.is_file() {
            looked_paths.push(LookedPath {
                kind: "standard".to_string(),
                path: candidate.display().to_string(),
                outcome: "found".to_string(),
            });
            match DevinDb::open_path(&candidate).and_then(|db| db.max_row_id().map(|_| db)) {
                Ok(_) => {
                    return DevinDbProbe {
                        state: ProbeState::Ok,
                        found: true,
                        readable: true,
                        path: Some(candidate.display().to_string()),
                        looked: looked_paths,
                        error: None,
                    };
                }
                Err(error) => {
                    first_read_error = Some(format!("{}: {error}", candidate.display()));
                    break;
                }
            }
        }
        looked_paths.push(LookedPath {
            kind: "standard".to_string(),
            path: candidate.display().to_string(),
            outcome: "missing".to_string(),
        });
    }

    if let Some(error) = first_read_error {
        DevinDbProbe {
            state: ProbeState::Unusable,
            found: true,
            readable: false,
            path: None,
            looked: looked_paths,
            error: Some(error),
        }
    } else {
        DevinDbProbe {
            state: ProbeState::Missing,
            found: false,
            readable: false,
            path: None,
            looked: looked_paths,
            error: Some("Devin sessions.db not found".to_string()),
        }
    }
}

#[derive(Clone, Debug)]
pub struct RemoteEnvironmentRef {
    id: String,
    name: String,
}

pub fn parse_environment_list(stdout: &str) -> Result<Vec<RemoteEnvironmentRef>, String> {
    let value: serde_json::Value = serde_json::from_str(stdout).map_err(|error| format!("invalid environment list JSON: {error}"))?;
    if value.get("ok").and_then(|ok| ok.as_bool()) != Some(true) {
        return Err(value
            .get("error")
            .and_then(|error| error.get("message"))
            .and_then(|message| message.as_str())
            .unwrap_or("environment list failed")
            .to_string());
    }
    let environments = value
        .get("result")
        .and_then(|result| result.get("environments"))
        .and_then(|environments| environments.as_array())
        .ok_or_else(|| "environment list JSON did not contain result.environments".to_string())?;
    Ok(environments
        .iter()
        .filter_map(|environment| {
            let id = environment.get("id")?.as_str()?.to_string();
            let name = environment
                .get("name")
                .and_then(|name| name.as_str())
                .unwrap_or(id.as_str())
                .to_string();
            Some(RemoteEnvironmentRef { id, name })
        })
        .collect())
}

fn probe_remote_environments(orca: &ExecutableProbe) -> RemoteEnvironmentsProbe {
    if !orca.found || orca.version.is_none() {
        return RemoteEnvironmentsProbe {
            state: RemoteListState::NotProbed,
            error: Some("remote environments need a working Orca CLI".to_string()),
            environments: Vec::new(),
        };
    }
    let Some(path) = orca.path.as_ref().map(PathBuf::from) else {
        return RemoteEnvironmentsProbe {
            state: RemoteListState::NotProbed,
            error: Some("Orca path unknown".to_string()),
            environments: Vec::new(),
        };
    };
    let output = match run_process_with_timeout(&path, &argv(&["environment", "list", "--json"]), PROBE_TIMEOUT) {
        Ok(output) => output,
        Err(error) => {
            return RemoteEnvironmentsProbe {
                state: RemoteListState::Unavailable,
                error: Some(error),
                environments: Vec::new(),
            };
        }
    };
    let refs = match parse_environment_list(&output.stdout) {
        Ok(refs) => refs,
        Err(error) => {
            return RemoteEnvironmentsProbe {
                state: RemoteListState::Unavailable,
                error: Some(error),
                environments: Vec::new(),
            };
        }
    };
    let to_probe: Vec<_> = refs.into_iter().take(MAX_REMOTE_PROBES).collect();
    let environments = std::thread::scope(|scope| {
        let handles: Vec<_> = to_probe
            .iter()
            .map(|remote| scope.spawn(|| probe_one_remote(&path, remote)))
            .collect();
        handles
            .into_iter()
            .map(|handle| handle.join().unwrap_or_else(|_| RemoteEnvironmentStatus {
                id: "unknown".to_string(),
                name: "unknown".to_string(),
                state: RemoteReachability::Unknown,
                version: None,
                detail: Some("reachability probe failed".to_string()),
                probed: true,
            }))
            .collect()
    });
    RemoteEnvironmentsProbe {
        state: RemoteListState::Ok,
        error: None,
        environments,
    }
}

fn probe_one_remote(path: &Path, remote: &RemoteEnvironmentRef) -> RemoteEnvironmentStatus {
    let args = argv(&["status", "--json", "--environment", remote.id.as_str()]);
    let output = run_process_with_timeout(path, &args, PROBE_TIMEOUT);
    match output {
        Ok(output) => {
            if let Some((version, state, reachable, detail)) = parse_status_envelope(&output.stdout) {
                RemoteEnvironmentStatus {
                    id: remote.id.clone(),
                    name: remote.name.clone(),
                    state: if reachable { RemoteReachability::Reachable } else { RemoteReachability::Unreachable },
                    version,
                    detail: detail.or(state),
                    probed: true,
                }
            } else if output.timed_out {
                remote_status(remote, RemoteReachability::Unknown, "reachability probe timed out")
            } else {
                remote_status(remote, RemoteReachability::Unreachable, output_error(&output).as_deref().unwrap_or("unreachable"))
            }
        }
        Err(error) => {
            let mut status = remote_status(remote, RemoteReachability::Unknown, "reachability probe could not start");
            status.detail = Some(error);
            status
        }
    }
}

fn remote_status(remote: &RemoteEnvironmentRef, state: RemoteReachability, detail: &str) -> RemoteEnvironmentStatus {
    RemoteEnvironmentStatus {
        id: remote.id.clone(),
        name: remote.name.clone(),
        state,
        version: None,
        detail: Some(detail.to_string()),
        probed: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn output(stdout: &str, code: i32) -> ProcessOutput {
        ProcessOutput {
            stdout: stdout.to_string(),
            stderr: String::new(),
            exit_code: Some(code),
            timed_out: false,
        }
    }

    #[test]
    fn parses_orca_plain_and_prefixed_versions() {
        assert_eq!(parse_cli_version("1.4.292\n"), Some((1, 4, 292)));
        assert_eq!(parse_cli_version("orca 1.4.300"), Some((1, 4, 300)));
        assert!(version_below((1, 4, 291), minimum_version_tuple()));
        assert!(!version_below((1, 4, 292), minimum_version_tuple()));
    }

    #[test]
    fn override_validation_rejects_non_executables() {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join(if cfg!(windows) { "orca.exe" } else { "orca" });
        std::fs::write(&path, b"not an executable").expect("write fake executable");
        let result = validate_machine_settings_input_with(
            &MachineSettings {
                orca_binary: Some(path.to_string_lossy().into_owned()),
                devin_data_dir: None,
            },
            |_program, _args| Err("permission denied".to_string()),
        );
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("Could not execute"));
    }

    #[test]
    fn user_supplied_binary_path_is_passed_as_exact_argv_never_shell_text() {
        let temp = tempfile::tempdir().expect("tempdir");
        let name = if cfg!(windows) {
            "orca spaces & $(whoami).exe"
        } else {
            "orca spaces & $(whoami)"
        };
        let path = temp.path().join(name);
        std::fs::write(&path, b"fake").expect("write fake executable");
        let expected = path.clone();
        let result = validate_machine_settings_input_with(
            &MachineSettings {
                orca_binary: Some(path.to_string_lossy().into_owned()),
                devin_data_dir: None,
            },
            move |program, args| {
                assert_eq!(program, expected.as_path());
                assert_eq!(args, ["--version"]);
                Ok(output("1.4.292\n", 0))
            },
        );
        assert!(result.is_ok(), "unexpected rejection: {:?}", result.err());
    }

    #[test]
    fn empty_remote_environment_list_is_valid() {
        let refs = parse_environment_list(r#"{"ok":true,"result":{"environments":[]}}"#).expect("empty list");
        assert!(refs.is_empty());
    }

    #[test]
    fn remote_environment_list_parses_ids_and_names() {
        let refs = parse_environment_list(r#"{"ok":true,"result":{"environments":[{"id":"env1","name":"downstairs"}]}}"#).expect("list");
        assert_eq!(refs[0].id, "env1");
        assert_eq!(refs[0].name, "downstairs");
    }

    #[test]
    fn status_envelope_reads_reachability_and_version() {
        let parsed = parse_status_envelope(r#"{"ok":true,"result":{"runtime":{"reachable":true,"state":"ready","appVersion":"1.4.292"}}}"#).expect("status");
        assert_eq!(parsed.0.as_deref(), Some("1.4.292"));
        assert!(parsed.2);
    }
}
