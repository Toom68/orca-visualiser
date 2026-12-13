use std::path::{Component, Path};

use serde::{Deserialize, Serialize};

use super::exe::Executable;
use super::source::{run_executable, valid_dispatch_id, valid_environment_selector, valid_run_id, valid_terminal_id};

/**
 * The instrument's write path: a fixed allowlist of agent-lifecycle
 * operations. Every arm re-validates its arguments before a process spawns;
 * there is no free-form input on this path. `lifecycle.rs` is the single
 * file exempted by readonly-guard.test.ts — everything else in the app
 * remains mechanically read-only.
 *
 * Primitives (verified against `orca --help` on this build):
 * - park    → `orca terminal close --terminal <handle>`: closes the agent's
 *   terminal. The underlying agent session (Devin/CLI) persists.
 * - resume  → `orca terminal create --worktree path:<dir> --command
 *   "devin --resume <id>"`: a fresh terminal in the same worktree resumes the
 *   recorded Devin session. Only offered when the snapshot carries both.
 * - notify  → `orca orchestration send --to run:<id> --type status`: a
 *   non-waking status mail to the owning run, so the orchestrator can see the
 *   park through the honest existing channel.
 * - message → `orca orchestration send --to dispatch:<id> --type question`:
 *   talk-back — a typed user line delivered as worker mail. `question` is the
 *   gentle "act on this" shape: default queue delivery waits behind a busy
 *   worker's turn instead of interrupting it, and a finished worker receives
 *   it as a follow-up task. `--type status` was rejected because it is
 *   recorded passively and a working agent may never see it.
 */
#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum LifecycleRequest {
    Park {
        terminal: String,
    },
    #[serde(rename_all = "camelCase")]
    Resume {
        worktree_path: String,
        session_id: String,
    },
    #[serde(rename_all = "camelCase")]
    NotifyParked {
        run_id: String,
        agent: String,
        dispatch_id: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Focus {
        terminal: String,
        environment: Option<String>,
    },
    #[serde(rename_all = "camelCase")]
    Message {
        target: String,
        subject: String,
        body: String,
        environment: Option<String>,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LifecycleResult {
    pub ok: bool,
    pub error: Option<String>,
}

fn valid_session_id(value: &str) -> bool {
    (6..=72).contains(&value.len())
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':')
}

/// A resume target must be an existing absolute directory with no `..`
/// components. Unlike `valid_worktree_path` it does not require a `.git`
/// entry: folder workspaces are resumable too.
fn valid_resume_dir(value: &str) -> bool {
    let path = Path::new(value);
    path.is_absolute()
        && path.is_dir()
        && path
            .components()
            .all(|component| !matches!(component, Component::ParentDir))
}

/// The agent label lands inside the mail subject/body: bounded length, no
/// control characters, so it can never smuggle option parsing or newlines.
fn valid_agent_label(value: &str) -> bool {
    !value.is_empty() && value.len() <= 160 && value.chars().all(|c| !c.is_control())
}

/// A talk-back address: `dispatch:`/`run:`/`bot:` plus the id shape that
/// prefix implies. Passed verbatim as one argv word — the check exists to
/// keep the allowlist closed, not to make the value shell-safe.
fn valid_message_target(value: &str) -> bool {
    if let Some(rest) = value.strip_prefix("dispatch:") {
        return valid_dispatch_id(rest);
    }
    if let Some(rest) = value.strip_prefix("run:") {
        return valid_run_id(rest);
    }
    if let Some(rest) = value.strip_prefix("bot:") {
        return !rest.is_empty()
            && rest.len() <= 64
            && rest
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'));
    }
    false
}

/// Freeform text the user typed: bounded and free of control characters,
/// which a text field cannot express anyway. `allow_newlines` is for the
/// body — a subject must stay a single line.
fn valid_mail_text(value: &str, max: usize, allow_newlines: bool) -> bool {
    !value.is_empty()
        && value.len() <= max
        && value
            .chars()
            .all(|c| !c.is_control() || (allow_newlines && (c == '\n' || c == '\t')))
}

fn base(words: &[&str]) -> Vec<String> {
    let mut argv = vec!["orca".to_string()];
    argv.extend(words.iter().map(|word| (*word).to_string()));
    argv.push("--environment".to_string());
    argv.push("local".to_string());
    argv
}

pub fn lifecycle_argv(req: &LifecycleRequest) -> Result<Vec<String>, String> {
    match req {
        LifecycleRequest::Park { terminal } => {
            if !valid_terminal_id(terminal) {
                return Err("invalid terminal handle".to_string());
            }
            let mut argv = base(&["terminal", "close"]);
            argv.push("--terminal".to_string());
            argv.push(terminal.clone());
            argv.push("--json".to_string());
            Ok(argv)
        }
        LifecycleRequest::Resume {
            worktree_path,
            session_id,
        } => {
            if !valid_resume_dir(worktree_path) {
                return Err("worktree path is not a resumable directory".to_string());
            }
            if !valid_session_id(session_id) {
                return Err("invalid session id".to_string());
            }
            let mut argv = base(&["terminal", "create"]);
            argv.push("--worktree".to_string());
            argv.push(format!("path:{worktree_path}"));
            argv.push("--command".to_string());
            argv.push(format!("devin --resume {session_id}"));
            argv.push("--json".to_string());
            Ok(argv)
        }
        LifecycleRequest::NotifyParked {
            run_id,
            agent,
            dispatch_id,
        } => {
            if !valid_run_id(run_id) {
                return Err("invalid run id".to_string());
            }
            if !valid_agent_label(agent) {
                return Err("invalid agent label".to_string());
            }
            if let Some(dispatch) = dispatch_id {
                if !valid_dispatch_id(dispatch) {
                    return Err("invalid dispatch id".to_string());
                }
            }
            let mut argv = base(&["orchestration", "send"]);
            argv.push("--to".to_string());
            argv.push(format!("run:{run_id}"));
            argv.push("--type".to_string());
            argv.push("status".to_string());
            argv.push("--subject".to_string());
            argv.push(format!("Agent parked: {agent}"));
            argv.push("--body".to_string());
            argv.push(format!(
                "{agent} was parked by the user via Orca Visualiser: its terminal was closed and it \
                 now shows as a parked ghost. The session may be resumable. This is a status notice \
                 only — no input was sent to the agent."
            ));
            if let Some(dispatch) = dispatch_id {
                argv.push("--dispatch-id".to_string());
                argv.push(dispatch.clone());
            }
            argv.push("--json".to_string());
            Ok(argv)
        }
        LifecycleRequest::Focus {
            terminal,
            environment,
        } => {
            if !valid_terminal_id(terminal) {
                return Err("invalid terminal handle".to_string());
            }
            let env = environment.as_deref().unwrap_or("local");
            if !valid_environment_selector(env) {
                return Err("invalid environment selector".to_string());
            }
            // Unlike park/notify, focus is environment-scoped: a remote agent's
            // terminal belongs to the paired Orca that issued it.
            let mut argv = vec![
                "orca".to_string(),
                "terminal".to_string(),
                "switch".to_string(),
            ];
            argv.push("--environment".to_string());
            argv.push(env.to_string());
            argv.push("--terminal".to_string());
            argv.push(terminal.clone());
            argv.push("--json".to_string());
            Ok(argv)
        }
        LifecycleRequest::Message {
            target,
            subject,
            body,
            environment,
        } => {
            if !valid_message_target(target) {
                return Err("invalid message target".to_string());
            }
            if !valid_mail_text(subject, 120, false) {
                return Err("invalid subject".to_string());
            }
            if !valid_mail_text(body, 2000, true) {
                return Err("invalid body".to_string());
            }
            let env = environment.as_deref().unwrap_or("local");
            if !valid_environment_selector(env) {
                return Err("invalid environment selector".to_string());
            }
            // Same environment scoping as focus: a remote agent's dispatch
            // belongs to the paired Orca that issued it.
            let mut argv = vec![
                "orca".to_string(),
                "orchestration".to_string(),
                "send".to_string(),
            ];
            argv.push("--environment".to_string());
            argv.push(env.to_string());
            argv.push("--to".to_string());
            argv.push(target.clone());
            argv.push("--type".to_string());
            argv.push("question".to_string());
            argv.push("--subject".to_string());
            argv.push(subject.clone());
            argv.push("--body".to_string());
            argv.push(body.clone());
            argv.push("--json".to_string());
            Ok(argv)
        }
    }
}

pub fn agent_lifecycle_sync(req: LifecycleRequest) -> LifecycleResult {
    let mut argv = match lifecycle_argv(&req) {
        Ok(argv) => argv,
        Err(error) => {
            return LifecycleResult {
                ok: false,
                error: Some(error),
            }
        }
    };
    // lifecycle_argv follows the source.rs convention of including the
    // executable name at index 0, but run_executable resolves the binary
    // itself — the name must be stripped or orca receives "orca" as its
    // first argument and rejects the line as an unknown command.
    argv.remove(0);
    match run_executable(Executable::Orca, &argv) {
        Err(error) => LifecycleResult {
            ok: false,
            error: Some(error),
        },
        Ok(output) if output.timed_out => LifecycleResult {
            ok: false,
            error: Some("process timed out after 8 seconds".to_string()),
        },
        Ok(output) if output.exit_code != Some(0) => {
            let detail = if output.stderr.trim().is_empty() {
                output.stdout.trim().to_string()
            } else {
                output.stderr.trim().to_string()
            };
            LifecycleResult {
                ok: false,
                error: Some(if detail.is_empty() {
                    format!("process exited with code {:?}", output.exit_code)
                } else {
                    detail.chars().take(500).collect()
                }),
            }
        }
        Ok(_) => LifecycleResult {
            ok: true,
            error: None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(req: LifecycleRequest) -> Result<Vec<String>, String> {
        lifecycle_argv(&req)
    }

    #[test]
    fn park_builds_terminal_close() {
        let out = argv(LifecycleRequest::Park {
            terminal: "term_abc-123_XYZ".to_string(),
        })
        .expect("valid terminal");
        assert_eq!(
            out,
            vec![
                "orca",
                "terminal",
                "close",
                "--environment",
                "local",
                "--terminal",
                "term_abc-123_XYZ",
                "--json"
            ]
        );
    }

    #[test]
    fn park_rejects_non_terminal_handles() {
        for bad in [
            "",
            "term_",
            "ctx_0123456789ab",
            "term_$(rm -rf /)",
            "term_a;b",
            "term spaces",
        ] {
            let req = LifecycleRequest::Park {
                terminal: bad.to_string(),
            };
            assert!(argv(req).is_err(), "expected rejection for {bad:?}");
        }
    }

    #[test]
    fn resume_rejects_bad_inputs() {
        let good_dir = std::env::temp_dir().to_string_lossy().to_string();
        for (dir, session) in [
            ("relative/dir", "sess_abc123"),
            (good_dir.as_str(), ""),
            (good_dir.as_str(), "id with spaces"),
            (good_dir.as_str(), "a"),
        ] {
            let req = LifecycleRequest::Resume {
                worktree_path: dir.to_string(),
                session_id: session.to_string(),
            };
            assert!(argv(req).is_err(), "expected rejection for {dir} {session}");
        }
    }

    #[test]
    fn resume_builds_terminal_create_for_real_dir() {
        let dir = std::env::temp_dir().to_string_lossy().to_string();
        let out = argv(LifecycleRequest::Resume {
            worktree_path: dir.clone(),
            session_id: "sess_0123456789abcdef".to_string(),
        })
        .expect("valid resume");
        assert!(out.contains(&format!("path:{dir}")));
        assert!(out.contains(&"devin --resume sess_0123456789abcdef".to_string()));
        assert_eq!(&out[1..3], &["terminal", "create"]);
    }

    #[test]
    fn notify_builds_status_mail() {
        let out = argv(LifecycleRequest::NotifyParked {
            run_id: "run_0123456789ab".to_string(),
            agent: "SWE-2.1 Max".to_string(),
            dispatch_id: Some("ctx_0123456789ab".to_string()),
        })
        .expect("valid notify");
        assert_eq!(&out[1..3], &["orchestration", "send"]);
        assert!(out.contains(&"run:run_0123456789ab".to_string()));
        assert!(out.contains(&"status".to_string()));
        assert!(out.contains(&"ctx_0123456789ab".to_string()));
    }

    #[test]
    fn notify_rejects_bad_ids_and_labels() {
        for (run_id, agent, dispatch) in [
            ("run_bad", "agent", None),
            ("run_0123456789ab", "", None),
            ("run_0123456789ab", "line\nbreak", None),
            ("run_0123456789ab", "agent", Some("ctx_bad")),
        ] {
            let req = LifecycleRequest::NotifyParked {
                run_id: run_id.to_string(),
                agent: agent.to_string(),
                dispatch_id: dispatch.map(|d| d.to_string()),
            };
            assert!(argv(req).is_err(), "expected rejection");
        }
    }

    #[test]
    fn focus_builds_environment_scoped_switch() {
        let out = argv(LifecycleRequest::Focus {
            terminal: "term_abc-123".to_string(),
            environment: Some("env-downstairs".to_string()),
        })
        .expect("valid focus");
        assert_eq!(
            out,
            vec![
                "orca",
                "terminal",
                "switch",
                "--environment",
                "env-downstairs",
                "--terminal",
                "term_abc-123",
                "--json"
            ]
        );
        let local = argv(LifecycleRequest::Focus {
            terminal: "term_abc-123".to_string(),
            environment: None,
        })
        .expect("valid default focus");
        assert!(local.contains(&"local".to_string()));
        assert!(argv(LifecycleRequest::Focus {
            terminal: "not-a-handle".to_string(),
            environment: None,
        })
        .is_err());
        assert!(argv(LifecycleRequest::Focus {
            terminal: "term_abc-123".to_string(),
            environment: Some("bad\nenv".to_string()),
        })
        .is_err());
    }

    #[test]
    fn message_builds_question_send() {
        let out = argv(LifecycleRequest::Message {
            target: "dispatch:ctx_0123456789ab".to_string(),
            subject: "status check".to_string(),
            body: "one-line status, please".to_string(),
            environment: None,
        })
        .expect("valid message");
        assert_eq!(
            out,
            vec![
                "orca",
                "orchestration",
                "send",
                "--environment",
                "local",
                "--to",
                "dispatch:ctx_0123456789ab",
                "--type",
                "question",
                "--subject",
                "status check",
                "--body",
                "one-line status, please",
                "--json"
            ]
        );
    }

    #[test]
    fn message_accepts_each_target_shape_and_scopes_environment() {
        for target in ["run:run_0123456789ab", "dispatch:ctx_0123456789ab", "bot:devin-cli_2"] {
            let out = argv(LifecycleRequest::Message {
                target: target.to_string(),
                subject: "s".to_string(),
                body: "b".to_string(),
                environment: None,
            })
            .expect("valid target");
            assert!(out.contains(&target.to_string()));
        }
        let remote = argv(LifecycleRequest::Message {
            target: "dispatch:ctx_0123456789ab".to_string(),
            subject: "s".to_string(),
            body: "b".to_string(),
            environment: Some("env-upstairs".to_string()),
        })
        .expect("valid remote message");
        assert_eq!(&remote[3..5], &["--environment", "env-upstairs"]);
    }

    #[test]
    fn message_rejects_bad_targets_text_and_environment() {
        let msg = |target: &str, subject: &str, body: &str| LifecycleRequest::Message {
            target: target.to_string(),
            subject: subject.to_string(),
            body: body.to_string(),
            environment: None,
        };
        for req in [
            msg("", "s", "b"),
            msg("dispatch:", "s", "b"),
            msg("dispatch:ctx_bad", "s", "b"),
            msg("dispatch:ctx_0123456789ab extra", "s", "b"),
            msg("run_run_0123456789ab", "s", "b"),
            msg("term_abc-123", "s", "b"),
            msg("bot:", "s", "b"),
            msg("dispatch:ctx_0123456789ab", "", "b"),
            msg("dispatch:ctx_0123456789ab", "s", ""),
            msg("dispatch:ctx_0123456789ab", "sub\nject", "b"),
            msg("dispatch:ctx_0123456789ab", "s", "bad\x07bell"),
        ] {
            assert!(argv(req).is_err(), "expected rejection");
        }
        let long_subject = "x".repeat(121);
        let long_body = "x".repeat(2001);
        assert!(argv(msg("dispatch:ctx_0123456789ab", &long_subject, "b")).is_err());
        assert!(argv(msg("dispatch:ctx_0123456789ab", "s", &long_body)).is_err());
        // Newlines are legitimate mail body content.
        assert!(argv(msg("dispatch:ctx_0123456789ab", "s", "line one\nline two")).is_ok());
        assert!(argv(LifecycleRequest::Message {
            target: "dispatch:ctx_0123456789ab".to_string(),
            subject: "s".to_string(),
            body: "b".to_string(),
            environment: Some("bad\nenv".to_string()),
        })
        .is_err());
    }

    #[test]
    fn unknown_ops_fail_deserialization() {
        let parsed: Result<LifecycleRequest, _> =
            serde_json::from_str(r#"{"op":"kill","target":"x"}"#);
        assert!(parsed.is_err());
    }
}
