use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::exe::{invalidate, resolve, Executable};
use super::run::run_process;

#[derive(Clone, Debug, Deserialize)]
#[serde(
    tag = "source",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SourceRequest {
    Agents,
    Runs,
    Workers { run_id: String },
    Tasks { run_id: String },
    Inbox { run_id: String, limit: i64 },
    WorkerShow { dispatch_id: String },
    DispatchShow { task_id: String },
    Terminals { environment: Option<String> },
    Environments,
    TerminalRead {
        terminal: String,
        cursor: Option<u64>,
        limit: Option<i64>,
        environment: Option<String>,
    },
    Memory { environment: Option<String> },
    DevinModels,
    GitStats { worktree_path: String },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceResult {
    pub ok: bool,
    pub stdout: String,
    pub error: Option<String>,
    pub exit_code: Option<i32>,
    pub latency_ms: u64,
    pub at_ms: u64,
}

impl SourceResult {
    pub fn failure(error: String) -> Self {
        Self {
            ok: false,
            stdout: String::new(),
            error: Some(error),
            exit_code: None,
            latency_ms: 0,
            at_ms: now_ms(),
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatsRaw {
    pub branch: String,
    pub merge_base: Option<String>,
    pub shortstat_committed: String,
    pub shortstat_working: String,
    pub commit_count: Option<i64>,
    pub log: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or_default()
}

fn result(
    started: Instant,
    ok: bool,
    stdout: String,
    error: Option<String>,
    exit_code: Option<i32>,
) -> SourceResult {
    SourceResult {
        ok,
        stdout,
        error,
        exit_code,
        latency_ms: started.elapsed().as_millis() as u64,
        at_ms: now_ms(),
    }
}

fn invalid(started: Instant) -> SourceResult {
    result(
        started,
        false,
        String::new(),
        Some("invalid request".to_string()),
        None,
    )
}

fn valid_hex_id(value: &str, prefix: &str) -> bool {
    value.len() == prefix.len() + 12
        && value.starts_with(prefix)
        && value[prefix.len()..]
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

pub(crate) fn valid_run_id(value: &str) -> bool {
    valid_hex_id(value, "run_")
}

pub(crate) fn valid_dispatch_id(value: &str) -> bool {
    valid_hex_id(value, "ctx_")
}

pub(crate) fn valid_task_id(value: &str) -> bool {
    valid_hex_id(value, "task_")
}

pub(crate) fn valid_terminal_id(value: &str) -> bool {
    value.len() > 5
        && value.len() <= 72
        && value.starts_with("term_")
        && value[5..]
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

pub fn valid_worktree_path(value: &str) -> bool {
    let path = Path::new(value);
    path.is_absolute()
        && path.is_dir()
        && path.join(".git").exists()
        && path
            .components()
            .all(|component| !matches!(component, Component::ParentDir))
}

/// An `--environment` selector is an env id (uuid) or a saved display name.
/// It is passed verbatim as one argv word, never through a shell, so the
/// check exists to reject empty and control-character input only.
pub(crate) fn valid_environment_selector(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ' | ':'))
}

pub fn validate_request(req: &SourceRequest) -> bool {
    match req {
        SourceRequest::Workers { run_id } | SourceRequest::Tasks { run_id } => valid_run_id(run_id),
        SourceRequest::Inbox { run_id, limit } => valid_run_id(run_id) && (1..=200).contains(limit),
        SourceRequest::WorkerShow { dispatch_id } => valid_dispatch_id(dispatch_id),
        SourceRequest::DispatchShow { task_id } => valid_task_id(task_id),
        SourceRequest::Terminals { environment } => environment
            .as_deref()
            .map_or(true, valid_environment_selector),
        SourceRequest::TerminalRead {
            terminal,
            limit,
            environment,
            ..
        } => {
            valid_terminal_id(terminal)
                && limit.map_or(true, |n| (1..=1000).contains(&n))
                && environment
                    .as_deref()
                    .map_or(true, valid_environment_selector)
        }
        SourceRequest::Memory { environment } => environment
            .as_deref()
            .map_or(true, valid_environment_selector),
        SourceRequest::GitStats { worktree_path } => valid_worktree_path(worktree_path),
        _ => true,
    }
}

fn orca_base(words: &[&str]) -> Vec<String> {
    let mut argv = vec!["orca".to_string()];
    argv.extend(words.iter().map(|word| (*word).to_string()));
    argv.push("--environment".to_string());
    argv.push("local".to_string());
    argv
}

/// (extended, plain) argv for `worker-show`. `--full` returns the complete
/// record — assignee handle, provider kind/model, embedded terminal row —
/// which the concise view dropped in newer Orca builds. Older builds may not
/// know the flag, so the plain form rides along as the fallback.
fn worker_show_argvs(dispatch_id: &str) -> (Vec<String>, Vec<String>) {
    let mut argv = orca_base(&["orchestration", "worker-show"]);
    argv.push("--dispatch".to_string());
    argv.push(dispatch_id.to_string());
    let plain = with_json(argv.clone());
    argv.push("--full".to_string());
    (with_json(argv), plain)
}

/// (extended, plain) argv for `worker-list`. `--include-remote` folds in
/// connected-server worker observations so remote dispatches surface at all.
fn worker_list_argvs(run_id: &str) -> (Vec<String>, Vec<String>) {
    let argv = with_run(orca_base(&["orchestration", "worker-list"]), run_id);
    let plain = with_json(argv.clone());
    let mut extended = argv;
    extended.push("--include-remote".to_string());
    (with_json(extended), plain)
}

pub fn orca_argv(req: &SourceRequest) -> Option<Vec<String>> {
    match req {
        SourceRequest::Agents => Some(with_json(orca_base(&["agent", "list"]))),
        SourceRequest::Runs => Some(with_json(orca_base(&["orchestration", "run-list"]))),
        SourceRequest::Workers { run_id } => Some(worker_list_argvs(run_id).0),
        SourceRequest::Tasks { run_id } => Some(with_json(with_run(
            orca_base(&["orchestration", "task-list"]),
            run_id,
        ))),
        SourceRequest::Inbox { run_id, limit } => {
            let mut argv = with_run(orca_base(&["orchestration", "inbox"]), run_id);
            argv.push("--limit".to_string());
            argv.push(limit.to_string());
            Some(with_json(argv))
        }
        SourceRequest::WorkerShow { dispatch_id } => Some(worker_show_argvs(dispatch_id).0),
        SourceRequest::DispatchShow { task_id } => {
            let mut argv = orca_base(&["orchestration", "dispatch-show"]);
            argv.push("--task".to_string());
            argv.push(task_id.clone());
            Some(with_json(argv))
        }
        SourceRequest::Terminals { environment } => {
            let mut argv = vec!["orca".to_string(), "terminal".to_string(), "list".to_string()];
            argv.push("--environment".to_string());
            argv.push(
                environment
                    .clone()
                    .unwrap_or_else(|| "local".to_string()),
            );
            Some(with_json(argv))
        }
        // `environment list` answers from the local pairing store and rejects
        // --environment/--pairing-code outright, so it gets no base flags.
        SourceRequest::Environments => Some(vec![
            "orca".to_string(),
            "environment".to_string(),
            "list".to_string(),
            "--json".to_string(),
        ]),
        SourceRequest::TerminalRead {
            terminal,
            cursor,
            limit,
            environment,
        } => {
            let mut argv = vec!["orca".to_string(), "terminal".to_string(), "read".to_string()];
            argv.push("--environment".to_string());
            argv.push(
                environment
                    .clone()
                    .unwrap_or_else(|| "local".to_string()),
            );
            argv.push("--terminal".to_string());
            argv.push(terminal.clone());
            if let Some(cursor) = cursor {
                argv.push("--cursor".to_string());
                argv.push(cursor.to_string());
            }
            argv.push("--limit".to_string());
            argv.push(limit.unwrap_or(160).to_string());
            Some(with_json(argv))
        }
        SourceRequest::Memory { environment } => {
            let mut argv = vec![
                "orca".to_string(),
                "diagnostics".to_string(),
                "memory".to_string(),
            ];
            argv.push("--environment".to_string());
            argv.push(environment.clone().unwrap_or_else(|| "local".to_string()));
            Some(with_json(argv))
        }
        _ => None,
    }
}

fn with_run(mut argv: Vec<String>, run_id: &str) -> Vec<String> {
    argv.push("--run".to_string());
    argv.push(run_id.to_string());
    argv
}

fn with_json(mut argv: Vec<String>) -> Vec<String> {
    argv.push("--json".to_string());
    argv
}

pub fn devin_models_argv() -> Vec<String> {
    vec!["models".to_string(), "list".to_string()]
}

#[cfg(test)]
pub fn orca_command_words() -> Vec<Vec<&'static str>> {
    vec![
        vec!["agent", "list"],
        vec!["orchestration", "run-list"],
        vec!["orchestration", "worker-list"],
        vec!["orchestration", "task-list"],
        vec!["orchestration", "inbox"],
        vec!["orchestration", "worker-show"],
        vec!["orchestration", "dispatch-show"],
        vec!["terminal", "list"],
        vec!["environment", "list"],
        vec!["terminal", "read"],
        vec!["diagnostics", "memory"],
    ]
}

pub(crate) fn run_executable(kind: Executable, args: &[String]) -> Result<super::run::ProcessOutput, String> {
    let first_path = resolve(kind)?;
    match run_process(&first_path, args) {
        Ok(output) => Ok(output),
        Err(first_error) => {
            invalidate(kind);
            let second_path = resolve(kind)?;
            if second_path == first_path {
                return Err(first_error);
            }
            run_process(&second_path, args)
        }
    }
}

// Flag support verdicts: 0 = untested, 1 = supported, 2 = unsupported. Orca
// CLI versions differ on whether `worker-show --full` and
// `worker-list --include-remote` exist, so each is probed once and cached.
static WORKER_SHOW_FULL: AtomicU8 = AtomicU8::new(0);
static WORKER_LIST_REMOTE: AtomicU8 = AtomicU8::new(0);

/// Runs the flag-augmented argv first; when it exits non-zero the plain form
/// is retried and its answer returned, so a request-level failure (unknown
/// dispatch, missing run) still surfaces its own error rather than the flag
/// rejection. A proven-unsupported flag is not probed again.
fn run_orca_flag_fallback(
    cache: &AtomicU8,
    args_full: &[String],
    args_plain: &[String],
) -> Result<super::run::ProcessOutput, String> {
    if cache.load(Ordering::Relaxed) != 2 {
        if let Ok(full) = run_executable(Executable::Orca, args_full) {
            if full.exit_code == Some(0) {
                cache.store(1, Ordering::Relaxed);
                return Ok(full);
            }
            if let Ok(plain) = run_executable(Executable::Orca, args_plain) {
                if plain.exit_code == Some(0) {
                    cache.store(2, Ordering::Relaxed);
                }
                return Ok(plain);
            }
            return Ok(full);
        }
    }
    run_executable(Executable::Orca, args_plain)
}

fn process_to_result(
    started: Instant,
    process_result: Result<super::run::ProcessOutput, String>,
) -> SourceResult {
    match process_result {
        Err(error) => result(started, false, String::new(), Some(error), None),
        Ok(output) if output.timed_out => result(
            started,
            false,
            output.stdout,
            Some("process timed out after 8 seconds".to_string()),
            output.exit_code,
        ),
        Ok(output) if output.exit_code != Some(0) => {
            let error = if output.stderr.trim().is_empty() {
                format!("process exited with code {:?}", output.exit_code)
            } else {
                output.stderr.trim().to_string()
            };
            result(started, false, output.stdout, Some(error), output.exit_code)
        }
        Ok(output) => result(started, true, output.stdout, None, output.exit_code),
    }
}

fn git_args(path: &str, command: &[&str]) -> Vec<String> {
    let mut args = vec![
        "--no-optional-locks".to_string(),
        "-C".to_string(),
        path.to_string(),
    ];
    args.extend(command.iter().map(|part| (*part).to_string()));
    args
}

fn run_git(path: &str, command: &[&str]) -> Result<String, String> {
    let output = run_executable(Executable::Git, &git_args(path, command))?;
    if output.timed_out {
        return Err("git command timed out".to_string());
    }
    if output.exit_code != Some(0) {
        return Err(if output.stderr.trim().is_empty() {
            format!("git exited with code {:?}", output.exit_code)
        } else {
            output.stderr.trim().to_string()
        });
    }
    Ok(output.stdout.trim_end().to_string())
}

fn git_command_succeeds(path: &str, command: &[&str]) -> bool {
    run_executable(Executable::Git, &git_args(path, command))
        .map(|output| !output.timed_out && output.exit_code == Some(0))
        .unwrap_or(false)
}

type GitCacheEntry = (Instant, Result<String, String>);
static GIT_CACHE: OnceLock<Mutex<HashMap<PathBuf, GitCacheEntry>>> = OnceLock::new();

fn git_cache() -> &'static Mutex<HashMap<PathBuf, GitCacheEntry>> {
    GIT_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn git_stats_json(path: &str) -> Result<String, String> {
    let cache_key = PathBuf::from(path);
    if let Some((at, cached)) = git_cache()
        .lock()
        .expect("git cache poisoned")
        .get(&cache_key)
    {
        if at.elapsed() < Duration::from_secs(5) {
            return cached.clone();
        }
    }

    let computed = compute_git_stats_json(path);
    git_cache()
        .lock()
        .expect("git cache poisoned")
        .insert(cache_key, (Instant::now(), computed.clone()));
    computed
}

fn compute_git_stats_json(path: &str) -> Result<String, String> {
    compute_git_stats_json_with(path, run_git, git_command_succeeds)
}

fn compute_git_stats_json_with(
    path: &str,
    run_git: impl Fn(&str, &[&str]) -> Result<String, String>,
    git_command_succeeds: impl Fn(&str, &[&str]) -> bool,
) -> Result<String, String> {
    let branch = run_git(path, &["rev-parse", "--abbrev-ref", "HEAD"])?;
    let mut default_ref = run_git(
        path,
        &[
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
        ],
    )
    .ok();

    if default_ref.as_deref().map(str::trim) == Some("") {
        default_ref = None;
    }
    if default_ref.is_none() {
        for candidate in ["main", "master", "origin/main", "origin/master"] {
            if git_command_succeeds(path, &["rev-parse", "--verify", "--quiet", candidate]) {
                default_ref = Some(candidate.to_string());
                break;
            }
        }
    }

    let merge_base = default_ref.and_then(|reference| {
        run_git(path, &["merge-base", "HEAD", &reference])
            .ok()
            .filter(|value| !value.trim().is_empty())
    });

    let shortstat_committed = if let Some(base) = &merge_base {
        run_git(path, &["diff", "--shortstat", base, "HEAD"])?
    } else {
        String::new()
    };
    let shortstat_working = run_git(path, &["diff", "--shortstat", "HEAD"])?;
    let commit_count = if let Some(base) = &merge_base {
        let range = format!("{base}..HEAD");
        let count = run_git(path, &["rev-list", "--count", &range])?;
        Some(
            count
                .trim()
                .parse::<i64>()
                .map_err(|error| format!("failed to parse git commit count: {error}"))?,
        )
    } else {
        None
    };
    let log = if let Some(base) = &merge_base {
        let range = format!("{base}..HEAD");
        run_git(
            path,
            &["log", "-n", "5", "--format=%H%x1f%s%x1f%ct", &range],
        )?
    } else {
        run_git(
            path,
            &["log", "-n", "5", "--format=%H%x1f%s%x1f%ct", "HEAD"],
        )?
    };

    let stats = GitStatsRaw {
        branch,
        merge_base,
        shortstat_committed,
        shortstat_working,
        commit_count,
        log,
    };
    serde_json::to_string(&stats).map_err(|error| format!("failed to serialize git stats: {error}"))
}

fn read_git_source(started: Instant, path: &str) -> SourceResult {
    match git_stats_json(path) {
        Ok(stdout) => result(started, true, stdout, None, Some(0)),
        Err(error) => result(started, false, String::new(), Some(error), None),
    }
}

pub fn read_source_sync(req: SourceRequest) -> SourceResult {
    let started = Instant::now();
    if !validate_request(&req) {
        return invalid(started);
    }

    match &req {
        SourceRequest::GitStats { worktree_path } => read_git_source(started, worktree_path),
        SourceRequest::DevinModels => process_to_result(
            started,
            run_executable(Executable::Devin, &devin_models_argv()),
        ),
        SourceRequest::WorkerShow { dispatch_id } => {
            let (mut full, mut plain) = worker_show_argvs(dispatch_id);
            full.remove(0);
            plain.remove(0);
            process_to_result(
                started,
                run_orca_flag_fallback(&WORKER_SHOW_FULL, &full, &plain),
            )
        }
        SourceRequest::Workers { run_id } => {
            let (mut extended, mut plain) = worker_list_argvs(run_id);
            extended.remove(0);
            plain.remove(0);
            process_to_result(
                started,
                run_orca_flag_fallback(&WORKER_LIST_REMOTE, &extended, &plain),
            )
        }
        _ => match orca_argv(&req) {
            Some(mut argv) => {
                argv.remove(0);
                process_to_result(started, run_executable(Executable::Orca, &argv))
            }
            None => invalid(started),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn owned_commands(commands: &[&[&str]]) -> Vec<Vec<String>> {
        commands
            .iter()
            .map(|command| command.iter().map(|part| (*part).to_string()).collect())
            .collect()
    }

    fn argv_strings(req: SourceRequest) -> Vec<String> {
        let mut argv = orca_argv(&req).expect("orca request");
        argv.remove(0);
        argv
    }

    #[test]
    fn exact_orca_argv_for_every_variant() {
        assert_eq!(
            argv_strings(SourceRequest::Agents),
            ["agent", "list", "--environment", "local", "--json"]
        );
        assert_eq!(
            argv_strings(SourceRequest::Runs),
            [
                "orchestration",
                "run-list",
                "--environment",
                "local",
                "--json"
            ]
        );
        assert_eq!(
            argv_strings(SourceRequest::Workers {
                run_id: "run_0123456789ab".into()
            }),
            [
                "orchestration",
                "worker-list",
                "--environment",
                "local",
                "--run",
                "run_0123456789ab",
                "--include-remote",
                "--json"
            ]
        );
        assert_eq!(
            argv_strings(SourceRequest::Tasks {
                run_id: "run_0123456789ab".into()
            }),
            [
                "orchestration",
                "task-list",
                "--environment",
                "local",
                "--run",
                "run_0123456789ab",
                "--json"
            ]
        );
        assert_eq!(
            argv_strings(SourceRequest::Inbox {
                run_id: "run_0123456789ab".into(),
                limit: 42
            }),
            [
                "orchestration",
                "inbox",
                "--environment",
                "local",
                "--run",
                "run_0123456789ab",
                "--limit",
                "42",
                "--json"
            ]
        );
        assert_eq!(
            argv_strings(SourceRequest::WorkerShow {
                dispatch_id: "ctx_0123456789ab".into()
            }),
            [
                "orchestration",
                "worker-show",
                "--environment",
                "local",
                "--dispatch",
                "ctx_0123456789ab",
                "--full",
                "--json"
            ]
        );
        assert_eq!(
            argv_strings(SourceRequest::DispatchShow {
                task_id: "task_0123456789ab".into()
            }),
            [
                "orchestration",
                "dispatch-show",
                "--environment",
                "local",
                "--task",
                "task_0123456789ab",
                "--json"
            ]
        );
        assert_eq!(
            argv_strings(SourceRequest::Terminals { environment: None }),
            ["terminal", "list", "--environment", "local", "--json"]
        );
        assert_eq!(
            argv_strings(SourceRequest::Terminals {
                environment: Some("downstairs".into())
            }),
            [
                "terminal",
                "list",
                "--environment",
                "downstairs",
                "--json"
            ]
        );
        // `environment list` rejects --environment, so it must not carry it.
        assert_eq!(
            argv_strings(SourceRequest::Environments),
            ["environment", "list", "--json"]
        );
        assert_eq!(
            argv_strings(SourceRequest::TerminalRead {
                terminal: "term_9674b79d-3b00-4f7f-82b5-c803b0b89ffb".into(),
                cursor: Some(42),
                limit: Some(200),
                environment: None,
            }),
            [
                "terminal",
                "read",
                "--environment",
                "local",
                "--terminal",
                "term_9674b79d-3b00-4f7f-82b5-c803b0b89ffb",
                "--cursor",
                "42",
                "--limit",
                "200",
                "--json"
            ]
        );
        assert_eq!(
            argv_strings(SourceRequest::Memory { environment: None }),
            ["diagnostics", "memory", "--environment", "local", "--json"]
        );
        assert_eq!(
            argv_strings(SourceRequest::Memory {
                environment: Some("downstairs".into())
            }),
            [
                "diagnostics",
                "memory",
                "--environment",
                "downstairs",
                "--json"
            ]
        );
    }

    #[test]
    fn source_request_deserializes_tagged_camel_case() {
        let req: SourceRequest =
            serde_json::from_str(r#"{"source":"workerShow","dispatchId":"ctx_0123456789ab"}"#)
                .expect("deserialize");
        assert!(matches!(req, SourceRequest::WorkerShow { .. }));
        let req: SourceRequest =
            serde_json::from_str(r#"{"source":"gitStats","worktreePath":"x"}"#)
                .expect("deserialize");
        assert!(matches!(req, SourceRequest::GitStats { .. }));
    }

    #[test]
    fn exact_devin_models_argv() {
        assert_eq!(devin_models_argv(), ["models", "list"]);
    }

    #[test]
    fn allowlist_is_locked_to_read_only_orca_commands() {
        // The exact-equality assertion below fully locks the allowlist: any added
        // verb fails this test. Notably absent are inbox-checking verbs that mark
        // mail handled, and every mutating orchestration subcommand.
        assert_eq!(
            orca_command_words(),
            vec![
                vec!["agent", "list"],
                vec!["orchestration", "run-list"],
                vec!["orchestration", "worker-list"],
                vec!["orchestration", "task-list"],
                vec!["orchestration", "inbox"],
                vec!["orchestration", "worker-show"],
                vec!["orchestration", "dispatch-show"],
                vec!["terminal", "list"],
                vec!["environment", "list"],
                vec!["terminal", "read"],
                vec!["diagnostics", "memory"],
            ]
        );
    }

    #[test]
    fn invalid_ids_limits_and_paths_are_rejected_before_spawning() {
        assert!(!validate_request(&SourceRequest::Workers {
            run_id: "run_0123456789AB".into()
        }));
        assert!(!validate_request(&SourceRequest::Tasks {
            run_id: "xrun_0123456789ab".into()
        }));
        assert!(!validate_request(&SourceRequest::Inbox {
            run_id: "run_0123456789ab".into(),
            limit: 0
        }));
        assert!(!validate_request(&SourceRequest::Inbox {
            run_id: "run_0123456789ab".into(),
            limit: 201
        }));
        assert!(!validate_request(&SourceRequest::WorkerShow {
            dispatch_id: "ctx_bad".into()
        }));
        assert!(!validate_request(&SourceRequest::DispatchShow {
            task_id: "ctx_0123456789ab".into()
        }));
        assert!(!validate_request(&SourceRequest::GitStats {
            worktree_path: "relative/path".into()
        }));
        assert!(!validate_request(&SourceRequest::TerminalRead {
            terminal: "not-a-terminal".into(),
            cursor: None,
            limit: None,
            environment: None,
        }));
        assert!(!validate_request(&SourceRequest::TerminalRead {
            terminal: "term_ok".into(),
            cursor: None,
            limit: Some(0),
            environment: None,
        }));
        assert!(!validate_request(&SourceRequest::Terminals {
            environment: Some("".into())
        }));
        assert!(!validate_request(&SourceRequest::Terminals {
            environment: Some("down;stairs".into())
        }));
        assert!(validate_request(&SourceRequest::Terminals {
            environment: Some("downstairs".into())
        }));
        assert!(validate_request(&SourceRequest::Terminals {
            environment: Some("0aaf1b9f-c9cf-4fe3-a425-bd7d346dfd18".into())
        }));
        assert!(validate_request(&SourceRequest::Terminals {
            environment: None
        }));

        let invalid = read_source_sync(SourceRequest::WorkerShow {
            dispatch_id: "not-a-dispatch".into(),
        });
        assert!(!invalid.ok);
        assert_eq!(invalid.error.as_deref(), Some("invalid request"));
        assert!(invalid.stdout.is_empty());
    }

    #[test]
    fn worktree_validation_accepts_git_file_or_dir_and_rejects_parent_components() {
        let temp = tempfile::tempdir().expect("tempdir");
        std::fs::write(temp.path().join(".git"), "gitdir: elsewhere").expect("git file");
        let path = temp.path().to_string_lossy().into_owned();
        assert!(valid_worktree_path(&path));

        let mut with_parent = path.clone();
        with_parent.push_str(if cfg!(windows) { r"\sub\.." } else { "/sub/.." });
        assert!(!valid_worktree_path(&with_parent));
    }

    #[test]
    fn valid_id_shapes_are_accepted() {
        assert!(valid_run_id("run_0123456789ab"));
        assert!(valid_dispatch_id("ctx_abcdef012345"));
        assert!(valid_terminal_id("term_9674b79d-3b00-4f7f-82b5-c803b0b89ffb"));
        assert!(!valid_terminal_id("term_"));
        assert!(!valid_terminal_id("term_bad id"));
    }

    #[test]
    fn git_base_argv_has_no_optional_locks_and_explicit_path() {
        assert_eq!(
            git_args("C:/repo", &["rev-parse", "--abbrev-ref", "HEAD"]),
            [
                "--no-optional-locks",
                "-C",
                "C:/repo",
                "rev-parse",
                "--abbrev-ref",
                "HEAD"
            ]
        );
    }

    #[test]
    fn git_stats_command_sequence_matches_spec_with_merge_base() {
        use std::cell::RefCell;

        let calls = RefCell::new(Vec::new());
        let run = |_: &str, command: &[&str]| {
            calls.borrow_mut().push(
                command
                    .iter()
                    .map(|part| (*part).to_string())
                    .collect::<Vec<_>>(),
            );
            match command {
                ["rev-parse", "--abbrev-ref", "HEAD"] => Ok("main".to_string()),
                ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"] => {
                    Ok("origin/main".to_string())
                }
                ["merge-base", "HEAD", "origin/main"] => Ok("base0123456789".to_string()),
                ["diff", "--shortstat", "base0123456789", "HEAD"] => {
                    Ok(" 1 file changed".to_string())
                }
                ["diff", "--shortstat", "HEAD"] => Ok("".to_string()),
                ["rev-list", "--count", "base0123456789..HEAD"] => Ok("2".to_string()),
                ["log", "-n", "5", "--format=%H%x1f%s%x1f%ct", "base0123456789..HEAD"] => {
                    Ok("log".to_string())
                }
                _ => Err(format!("unexpected command {command:?}")),
            }
        };
        let succeeds = |_: &str, _: &[&str]| true;
        let json = compute_git_stats_json_with("C:/repo", run, succeeds).expect("git stats");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&json).expect("json")["commitCount"],
            2
        );
        assert_eq!(
            calls.borrow().as_slice(),
            owned_commands(&[
                &["rev-parse", "--abbrev-ref", "HEAD"],
                &[
                    "symbolic-ref",
                    "--quiet",
                    "--short",
                    "refs/remotes/origin/HEAD"
                ],
                &["merge-base", "HEAD", "origin/main"],
                &["diff", "--shortstat", "base0123456789", "HEAD"],
                &["diff", "--shortstat", "HEAD"],
                &["rev-list", "--count", "base0123456789..HEAD"],
                &[
                    "log",
                    "-n",
                    "5",
                    "--format=%H%x1f%s%x1f%ct",
                    "base0123456789..HEAD"
                ],
            ])
        );
    }

    #[test]
    fn git_stats_command_sequence_matches_spec_without_merge_base() {
        use std::cell::RefCell;

        let calls = RefCell::new(Vec::new());
        let run = |_: &str, command: &[&str]| {
            calls.borrow_mut().push(
                command
                    .iter()
                    .map(|part| (*part).to_string())
                    .collect::<Vec<_>>(),
            );
            match command {
                ["rev-parse", "--abbrev-ref", "HEAD"] => Ok("main".to_string()),
                ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"] => {
                    Err("no origin head".to_string())
                }
                ["diff", "--shortstat", "HEAD"] => Ok("working".to_string()),
                ["log", "-n", "5", "--format=%H%x1f%s%x1f%ct", "HEAD"] => Ok("log".to_string()),
                _ => Err(format!("unexpected command {command:?}")),
            }
        };
        let succeeds = |_: &str, _: &[&str]| false;
        let json = compute_git_stats_json_with("C:/repo", run, succeeds).expect("git stats");
        let value = serde_json::from_str::<serde_json::Value>(&json).expect("json");
        assert_eq!(value["mergeBase"], serde_json::Value::Null);
        assert_eq!(value["commitCount"], serde_json::Value::Null);
        assert_eq!(value["shortstatCommitted"], "");
        assert_eq!(
            calls.borrow().as_slice(),
            owned_commands(&[
                &["rev-parse", "--abbrev-ref", "HEAD"],
                &[
                    "symbolic-ref",
                    "--quiet",
                    "--short",
                    "refs/remotes/origin/HEAD"
                ],
                &["diff", "--shortstat", "HEAD"],
                &["log", "-n", "5", "--format=%H%x1f%s%x1f%ct", "HEAD"],
            ])
        );
    }

    #[test]
    fn git_stats_shape_includes_commit_count() {
        let stats = GitStatsRaw {
            branch: "main".into(),
            merge_base: None,
            shortstat_committed: String::new(),
            shortstat_working: String::new(),
            commit_count: Some(3),
            log: String::new(),
        };
        let json = serde_json::to_value(stats).expect("serialize");
        assert_eq!(json["commitCount"], 3);
    }

    #[test]
    #[ignore]
    fn live_read_only_sources() {
        fn print_result(name: &str, result: &SourceResult) {
            println!(
                "live source={name} ok={} latencyMs={} exitCode={:?} error={}",
                result.ok,
                result.latency_ms,
                result.exit_code,
                result.error.as_deref().unwrap_or("")
            );
        }

        let agents = read_source_sync(SourceRequest::Agents);
        print_result("agents", &agents);

        let runs = read_source_sync(SourceRequest::Runs);
        print_result("runs", &runs);
        let run_id = serde_json::from_str::<serde_json::Value>(&runs.stdout)
            .ok()
            .and_then(|value| {
                value
                    .pointer("/result/runs/0/id")
                    .and_then(|id| id.as_str())
                    .map(str::to_string)
            });

        let mut dispatch_id = None;
        if let Some(run_id) = run_id {
            let workers = read_source_sync(SourceRequest::Workers {
                run_id: run_id.clone(),
            });
            print_result("workers", &workers);
            dispatch_id = serde_json::from_str::<serde_json::Value>(&workers.stdout)
                .ok()
                .and_then(|value| {
                    value
                        .pointer("/result/workers/0/dispatchId")
                        .and_then(|id| id.as_str())
                        .map(str::to_string)
                });

            let tasks = read_source_sync(SourceRequest::Tasks {
                run_id: run_id.clone(),
            });
            print_result("tasks", &tasks);
            let inbox = read_source_sync(SourceRequest::Inbox { run_id, limit: 5 });
            print_result("inbox", &inbox);
        } else {
            println!("live source=workers skipped=no-run-id");
            println!("live source=tasks skipped=no-run-id");
            println!("live source=inbox skipped=no-run-id");
        }

        if let Some(dispatch_id) = dispatch_id {
            let worker_show = read_source_sync(SourceRequest::WorkerShow { dispatch_id });
            print_result("workerShow", &worker_show);
        } else {
            println!("live source=workerShow skipped=no-dispatch-id");
        }

        let memory = read_source_sync(SourceRequest::Memory { environment: None });
        print_result("memory", &memory);
        let models = read_source_sync(SourceRequest::DevinModels);
        print_result("devinModels", &models);

        let mut worktree_path = std::env::current_dir().expect("current dir");
        while !worktree_path.join(".git").exists() {
            if !worktree_path.pop() {
                panic!("no git worktree found above test cwd");
            }
        }
        let git_stats = read_source_sync(SourceRequest::GitStats {
            worktree_path: worktree_path.to_string_lossy().into_owned(),
        });
        print_result("gitStats", &git_stats);
    }
}
