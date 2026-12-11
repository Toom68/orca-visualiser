use regex::Regex;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::collections::HashMap;
use std::env;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use super::settings::current_machine_settings;

const MAX_ROW_ID_SQL: &str = "SELECT COALESCE(MAX(row_id), 0) FROM message_nodes;";

const SESSIONS_SQL: &str =
    "SELECT id, working_directory, model, title, created_at, last_activity_at
FROM sessions
WHERE hidden = 0 AND last_activity_at >= ?1
ORDER BY last_activity_at DESC
LIMIT 200;";

const FIRST_USER_SQL: &str = "SELECT substr(json_extract(chat_message, '$.content'), 1, 8000)
FROM message_nodes
WHERE session_id = ?1 AND json_extract(chat_message, '$.role') = 'user'
ORDER BY node_id ASC
LIMIT 1;";

const USAGE_TOTALS_SQL: &str =
    "SELECT json_extract(chat_message, '$.metadata.generation_model') AS model,
       SUM(COALESCE(json_extract(chat_message, '$.metadata.metrics.input_tokens'), 0)),
       SUM(COALESCE(json_extract(chat_message, '$.metadata.metrics.output_tokens'), 0)),
       SUM(COALESCE(json_extract(chat_message, '$.metadata.metrics.cache_read_tokens'), 0)),
       SUM(COALESCE(json_extract(chat_message, '$.metadata.metrics.cache_creation_tokens'), 0)),
       COUNT(*),
       MAX(row_id)
FROM message_nodes
WHERE session_id = ?1 AND row_id <= ?2
  AND json_extract(chat_message, '$.role') = 'assistant'
GROUP BY model;";

const DIALOGUE_SINCE_SQL: &str = "SELECT row_id, session_id, created_at,
       json_extract(chat_message, '$.role'),
       COALESCE(length(COALESCE(json_extract(chat_message, '$.content'), '')) > 0, 0),
       COALESCE(json_type(chat_message, '$.tool_calls') IN ('array', 'object'), 0)
FROM message_nodes
WHERE row_id > ?1 AND json_extract(chat_message, '$.role') IN ('user', 'assistant')
ORDER BY row_id ASC
LIMIT ?2;";

const USAGE_SINCE_SQL: &str = "SELECT row_id, session_id, created_at,
       json_extract(chat_message, '$.metadata.generation_model'),
       COALESCE(json_extract(chat_message, '$.metadata.metrics.input_tokens'), 0),
       COALESCE(json_extract(chat_message, '$.metadata.metrics.output_tokens'), 0),
       COALESCE(json_extract(chat_message, '$.metadata.metrics.cache_read_tokens'), 0),
       COALESCE(json_extract(chat_message, '$.metadata.metrics.cache_creation_tokens'), 0),
       (SELECT group_concat(json_extract(tc.value, '$.name'), ',')
          FROM json_each(chat_message, '$.tool_calls') AS tc)
FROM message_nodes
WHERE row_id > ?1 AND json_extract(chat_message, '$.role') = 'assistant'
ORDER BY row_id ASC
LIMIT ?2;";

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevinSessionRow {
    pub id: String,
    pub working_directory: String,
    pub model: String,
    pub title: Option<String>,
    pub created_at_sec: i64,
    pub last_activity_at_sec: i64,
    pub first_user_dispatch_ids: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevinUsageTotal {
    pub session_id: String,
    pub model: Option<String>,
    pub input: i64,
    pub output: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub messages: i64,
    pub max_row_id: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevinDialogueRow {
    pub row_id: i64,
    pub session_id: String,
    pub created_at_sec: i64,
    pub role: String,
    pub has_content: bool,
    pub has_tool_calls: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevinUsageRow {
    pub row_id: i64,
    pub session_id: String,
    pub created_at_sec: i64,
    pub model: Option<String>,
    pub input: i64,
    pub output: i64,
    pub cache_read: i64,
    pub cache_write: i64,
    pub tool_names: Vec<String>,
}

pub struct DevinDb {
    conn: Connection,
    first_user_cache: HashMap<String, Vec<String>>,
}

impl DevinDb {
    pub fn open_path(path: &std::path::Path) -> rusqlite::Result<Self> {
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(Duration::from_secs(2))?;
        conn.execute_batch("PRAGMA query_only = 1")?;
        Ok(Self {
            conn,
            first_user_cache: HashMap::new(),
        })
    }

    pub fn max_row_id(&self) -> rusqlite::Result<i64> {
        self.conn.query_row(MAX_ROW_ID_SQL, [], |row| row.get(0))
    }

    pub fn sessions(&mut self, since_sec: i64) -> rusqlite::Result<Vec<DevinSessionRow>> {
        let mut stmt = self.conn.prepare(SESSIONS_SQL)?;
        let rows = stmt
            .query_map(params![since_sec], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);

        let mut sessions = Vec::with_capacity(rows.len());
        for (id, working_directory, model, title, created_at_sec, last_activity_at_sec) in rows {
            let first_user_dispatch_ids = self.first_user_dispatch_ids(&id)?;
            sessions.push(DevinSessionRow {
                id,
                working_directory,
                model,
                title,
                created_at_sec,
                last_activity_at_sec,
                first_user_dispatch_ids,
            });
        }
        Ok(sessions)
    }

    fn first_user_dispatch_ids(&mut self, session_id: &str) -> rusqlite::Result<Vec<String>> {
        if let Some(ids) = self.first_user_cache.get(session_id) {
            return Ok(ids.clone());
        }

        let content: Option<String> = self
            .conn
            .query_row(FIRST_USER_SQL, params![session_id], |row| row.get(0))
            .optional()?;

        if let Some(content) = content {
            let ids = extract_dispatch_ids(&content);
            self.first_user_cache
                .insert(session_id.to_string(), ids.clone());
            Ok(ids)
        } else {
            Ok(Vec::new())
        }
    }

    pub fn usage_totals(
        &self,
        session_id: &str,
        up_to_row_id: i64,
    ) -> rusqlite::Result<Vec<DevinUsageTotal>> {
        let mut stmt = self.conn.prepare(USAGE_TOTALS_SQL)?;
        let rows = stmt.query_map(params![session_id, up_to_row_id], |row| {
            Ok(DevinUsageTotal {
                session_id: session_id.to_string(),
                model: row.get(0)?,
                input: row.get(1)?,
                output: row.get(2)?,
                cache_read: row.get(3)?,
                cache_write: row.get(4)?,
                messages: row.get(5)?,
                max_row_id: row.get::<_, Option<i64>>(6)?.unwrap_or(0),
            })
        })?;
        rows.collect()
    }

    pub fn dialogue_since(
        &self,
        after_row_id: i64,
        limit: i64,
    ) -> rusqlite::Result<Vec<DevinDialogueRow>> {
        let limit = limit.clamp(1, 1000);
        let mut stmt = self.conn.prepare(DIALOGUE_SINCE_SQL)?;
        let rows = stmt.query_map(params![after_row_id, limit], |row| {
            Ok(DevinDialogueRow {
                row_id: row.get(0)?,
                session_id: row.get(1)?,
                created_at_sec: row.get(2)?,
                role: row.get(3)?,
                has_content: row.get::<_, i64>(4)? != 0,
                has_tool_calls: row.get::<_, i64>(5)? != 0,
            })
        })?;
        rows.collect()
    }

    pub fn usage_since(
        &self,
        after_row_id: i64,
        limit: i64,
    ) -> rusqlite::Result<Vec<DevinUsageRow>> {
        let limit = limit.clamp(1, 1000);
        let mut stmt = self.conn.prepare(USAGE_SINCE_SQL)?;
        let rows = stmt.query_map(params![after_row_id, limit], |row| {
            let tool_list: Option<String> = row.get(8)?;
            Ok(DevinUsageRow {
                row_id: row.get(0)?,
                session_id: row.get(1)?,
                created_at_sec: row.get(2)?,
                model: row.get(3)?,
                input: row.get(4)?,
                output: row.get(5)?,
                cache_read: row.get(6)?,
                cache_write: row.get(7)?,
                tool_names: tool_list
                    .map(|tools| {
                        tools
                            .split(',')
                            .filter(|tool| !tool.is_empty())
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default(),
            })
        })?;
        rows.collect()
    }
}

fn extract_dispatch_ids(content: &str) -> Vec<String> {
    static DISPATCH_RE: OnceLock<Regex> = OnceLock::new();
    let regex =
        DISPATCH_RE.get_or_init(|| Regex::new(r"\bctx_[0-9a-f]{12}\b").expect("dispatch regex"));
    let mut ids = Vec::new();
    for capture in regex.find_iter(content) {
        let id = capture.as_str().to_string();
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

#[cfg(windows)]
fn default_db_candidates() -> Vec<PathBuf> {
    env::var_os("APPDATA")
        .map(PathBuf::from)
        .map(|path| vec![path.join("devin").join("cli").join("sessions.db")])
        .unwrap_or_default()
}

#[cfg(target_os = "macos")]
fn default_db_candidates() -> Vec<PathBuf> {
    let Some(home) = env::var_os("HOME").map(PathBuf::from) else {
        return Vec::new();
    };
    vec![
        home.join("Library/Application Support/devin/cli/sessions.db"),
        home.join(".config/devin/cli/sessions.db"),
    ]
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn default_db_candidates() -> Vec<PathBuf> {
    Vec::new()
}

#[cfg(windows)]
fn default_config_candidates() -> Vec<PathBuf> {
    env::var_os("APPDATA")
        .map(PathBuf::from)
        .map(|path| vec![path.join("devin").join("config.json")])
        .unwrap_or_default()
}

#[cfg(target_os = "macos")]
fn default_config_candidates() -> Vec<PathBuf> {
    let Some(home) = env::var_os("HOME").map(PathBuf::from) else {
        return Vec::new();
    };
    vec![
        home.join("Library/Application Support/devin/config.json"),
        home.join(".config/devin/config.json"),
    ]
}

#[cfg(all(not(windows), not(target_os = "macos")))]
fn default_config_candidates() -> Vec<PathBuf> {
    Vec::new()
}

fn override_data_dir() -> Option<PathBuf> {
    current_machine_settings().devin_data_dir.map(PathBuf::from)
}

pub(crate) fn devin_db_candidates() -> Vec<PathBuf> {
    if let Some(data_dir) = override_data_dir() {
        if data_dir.file_name().is_some_and(|name| name == "sessions.db") {
            return vec![data_dir];
        }
        return vec![
            data_dir.join("sessions.db"),
            data_dir.join("cli").join("sessions.db"),
        ];
    }
    default_db_candidates()
}

pub(crate) fn devin_config_candidates() -> Vec<PathBuf> {
    if let Some(data_dir) = override_data_dir() {
        let mut candidates = vec![data_dir.join("config.json")];
        if data_dir.file_name().is_some_and(|name| name == "cli") {
            if let Some(parent) = data_dir.parent() {
                candidates.push(parent.join("config.json"));
            }
        }
        return candidates;
    }
    default_config_candidates()
}

struct DefaultDbState {
    db: Option<DevinDb>,
}

static DEFAULT_DB: OnceLock<Mutex<DefaultDbState>> = OnceLock::new();

fn default_db_state() -> &'static Mutex<DefaultDbState> {
    DEFAULT_DB.get_or_init(|| Mutex::new(DefaultDbState { db: None }))
}

pub fn invalidate_default_db() {
    default_db_state()
        .lock()
        .expect("devin db mutex poisoned")
        .db = None;
}

fn open_default_db() -> Result<DevinDb, String> {
    let candidates = devin_db_candidates();
    for path in candidates {
        if path.is_file() {
            return DevinDb::open_path(&path)
                .map_err(|error| format!("failed to open {}: {error}", path.display()));
        }
    }
    Err("devin sessions.db not found".to_string())
}

fn with_default_db<T>(default: T, operation: impl Fn(&mut DevinDb) -> rusqlite::Result<T>) -> T {
    let mut state = default_db_state().lock().expect("devin db mutex poisoned");
    if state.db.is_none() {
        match open_default_db() {
            Ok(db) => state.db = Some(db),
            Err(error) => {
                eprintln!("devin db unavailable: {error}");
                return default;
            }
        }
    }

    let Some(db) = state.db.as_mut() else {
        return default;
    };
    match operation(db) {
        Ok(value) => value,
        Err(error) => {
            eprintln!("devin db error: {error}; reopening");
            state.db = None;
            match open_default_db() {
                Ok(reopened) => {
                    state.db = Some(reopened);
                    let Some(db) = state.db.as_mut() else {
                        return default;
                    };
                    operation(db).unwrap_or(default)
                }
                Err(reopen_error) => {
                    eprintln!("devin db reopen failed: {reopen_error}");
                    default
                }
            }
        }
    }
}

pub fn devin_max_row_id() -> i64 {
    with_default_db(0, |db| db.max_row_id())
}

pub fn devin_sessions(since_sec: i64) -> Vec<DevinSessionRow> {
    with_default_db(Vec::new(), |db| db.sessions(since_sec))
}

pub fn devin_usage_totals(session_id: String, up_to_row_id: i64) -> Vec<DevinUsageTotal> {
    with_default_db(Vec::new(), |db| db.usage_totals(&session_id, up_to_row_id))
}

pub fn devin_usage_since(after_row_id: i64, limit: i64) -> Vec<DevinUsageRow> {
    with_default_db(Vec::new(), |db| db.usage_since(after_row_id, limit))
}

pub fn devin_dialogue_since(after_row_id: i64, limit: i64) -> Vec<DevinDialogueRow> {
    with_default_db(Vec::new(), |db| db.dialogue_since(after_row_id, limit))
}

pub fn devin_default_model() -> Option<String> {
    for path in devin_config_candidates() {
        let Ok(contents) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(config) = serde_json::from_str::<serde_json::Value>(&contents) else {
            continue;
        };
        if let Some(model) = config
            .get("agent")
            .and_then(|agent| agent.get("model"))
            .and_then(|model| model.as_str())
        {
            return Some(model.to_string());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    const DDL: &str = "
CREATE TABLE sessions ( id TEXT PRIMARY KEY, working_directory TEXT NOT NULL, backend_type TEXT NOT NULL, model TEXT NOT NULL, agent_mode TEXT NOT NULL, created_at INTEGER NOT NULL, last_activity_at INTEGER NOT NULL, title TEXT, main_chain_id INTEGER, shell_last_seen_index INTEGER DEFAULT 0, cogs_json TEXT, workspace_dirs TEXT, hidden INTEGER NOT NULL DEFAULT 0, metadata TEXT);
CREATE TABLE message_nodes ( row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, node_id INTEGER NOT NULL, parent_node_id INTEGER, chat_message TEXT NOT NULL, created_at INTEGER NOT NULL, metadata TEXT, UNIQUE(session_id, node_id) );
CREATE INDEX idx_message_nodes_session ON message_nodes(session_id);
CREATE INDEX idx_sessions_activity ON sessions(last_activity_at DESC);
";

    fn fixture_db() -> (tempfile::TempDir, PathBuf) {
        let temp = tempfile::tempdir().expect("tempdir");
        let path = temp.path().join("sessions.db");
        let conn = Connection::open(&path).expect("create fixture db");
        conn.execute_batch(DDL).expect("fixture ddl");
        conn.execute(
            "INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, hidden) VALUES (?1, ?2, 'devin', ?3, 'mode', 100, 200, ?4, 0)",
            params!["s1", "C:/repo", "fixture-model", "Visible session"],
        )
        .expect("insert visible session");
        conn.execute(
            "INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at, title, hidden) VALUES ('hidden-s', 'C:/repo', 'devin', 'fixture-model', 'mode', 100, 300, 'Hidden', 1)",
            [],
        )
        .expect("insert hidden session");
        let user = r#"{"message_id":"u1","role":"user","content":"Run `orca orchestration brief --dispatch ctx_9a59d2cb344a`, then ctx_111111111111 and ctx_9a59d2cb344a again.","metadata":{}}"#;
        conn.execute(
            "INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at, metadata) VALUES ('s1', 1, NULL, ?1, 101, NULL)",
            params![user],
        )
        .expect("insert user");
        let assistant = r#"{"message_id":"a1","role":"assistant","content":"","tool_calls":[{"id":"toolu_1","name":"edit","arguments":{},"index":0,"kind":"function"},{"id":"toolu_2","name":"exec","arguments":{},"index":1,"kind":"function"}],"metadata":{"num_tokens":1736,"metrics":{"input_tokens":2,"output_tokens":1736,"cache_read_tokens":106596,"cache_creation_tokens":13668,"context_input_tokens":120266},"generation_model":"claude-opus-5-5-max"}}"#;
        conn.execute(
            "INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at, metadata) VALUES ('s1', 2, 1, ?1, 102, NULL)",
            params![assistant],
        )
        .expect("insert assistant");
        let assistant_null_model = r#"{"message_id":"a2","role":"assistant","content":"","metadata":{"metrics":{"input_tokens":5,"output_tokens":7,"cache_read_tokens":11,"cache_creation_tokens":13}}}"#;
        conn.execute(
            "INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at, metadata) VALUES ('s1', 3, 2, ?1, 103, NULL)",
            params![assistant_null_model],
        )
        .expect("insert second assistant");
        let tool = r#"{"message_id":"t1","role":"tool","content":"ok","tool_call_id":"toolu_1","metadata":{}}"#;
        conn.execute(
            "INSERT INTO message_nodes (session_id, node_id, parent_node_id, chat_message, created_at, metadata) VALUES ('s1', 4, 3, ?1, 104, NULL)",
            params![tool],
        )
        .expect("insert tool");
        drop(conn);
        (temp, path)
    }

    #[test]
    fn sessions_exclude_hidden_and_extract_deduped_dispatch_ids() {
        let (_temp, path) = fixture_db();
        let mut db = DevinDb::open_path(&path).expect("open fixture");
        let sessions = db.sessions(0).expect("sessions");
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].id, "s1");
        assert_eq!(sessions[0].working_directory, "C:/repo");
        assert_eq!(
            sessions[0].first_user_dispatch_ids,
            ["ctx_9a59d2cb344a", "ctx_111111111111"]
        );
        assert!(db.sessions(201).expect("sessions since").is_empty());
    }

    #[test]
    fn usage_totals_group_by_model_and_respect_up_to_row_id() {
        let (_temp, path) = fixture_db();
        let db = DevinDb::open_path(&path).expect("open fixture");
        let totals = db.usage_totals("s1", 99).expect("totals");
        assert_eq!(totals.len(), 2);
        let opus = totals
            .iter()
            .find(|row| row.model.as_deref() == Some("claude-opus-5-5-max"))
            .expect("opus total");
        assert_eq!(
            (
                opus.input,
                opus.output,
                opus.cache_read,
                opus.cache_write,
                opus.messages
            ),
            (2, 1736, 106596, 13668, 1)
        );
        let null_model = totals
            .iter()
            .find(|row| row.model.is_none())
            .expect("null model total");
        assert_eq!(
            (
                null_model.input,
                null_model.output,
                null_model.cache_read,
                null_model.cache_write
            ),
            (5, 7, 11, 13)
        );
        let only_first = db.usage_totals("s1", 2).expect("limited totals");
        assert_eq!(only_first.len(), 1);
        assert_eq!(only_first[0].max_row_id, 2);
    }

    #[test]
    fn usage_since_pages_and_splits_tool_names() {
        let (_temp, path) = fixture_db();
        let db = DevinDb::open_path(&path).expect("open fixture");
        let rows = db.usage_since(0, 1).expect("first page");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].row_id, 2);
        assert_eq!(rows[0].tool_names, ["edit", "exec"]);
        let rows = db.usage_since(rows[0].row_id, 1000).expect("second page");
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].row_id, 3);
        assert!(rows[0].tool_names.is_empty());
        assert_eq!(rows[0].created_at_sec, 103);
    }

    #[test]
    fn max_row_id_uses_message_node_row_id() {
        let (_temp, path) = fixture_db();
        let db = DevinDb::open_path(&path).expect("open fixture");
        assert_eq!(db.max_row_id().expect("max row"), 4);
    }

    #[test]
    fn connection_is_query_only() {
        let (_temp, path) = fixture_db();
        let db = DevinDb::open_path(&path).expect("open fixture");
        let result = db.conn.execute("INSERT INTO sessions (id, working_directory, backend_type, model, agent_mode, created_at, last_activity_at) VALUES ('x', 'x', 'x', 'x', 'x', 1, 1)", []);
        assert!(result.is_err());
    }

    #[test]
    fn dispatch_extraction_uses_exact_shape() {
        assert_eq!(
            extract_dispatch_ids("ctx_0123456789ab ctx_0123456789ab nope ctx_0123456789abc"),
            ["ctx_0123456789ab"]
        );
    }

    #[test]
    #[ignore]
    fn live_devin_db_read_only_queries() {
        let max = devin_max_row_id();
        println!("live devinMaxRowId value={max}");
        let started = std::time::Instant::now();
        let sessions = devin_sessions(0);
        println!(
            "live devinSessions count={} latencyMs={}",
            sessions.len(),
            started.elapsed().as_millis()
        );
        if let Some(session) = sessions.first() {
            let started = std::time::Instant::now();
            let totals = devin_usage_totals(session.id.clone(), max);
            println!(
                "live devinUsageTotals count={} latencyMs={}",
                totals.len(),
                started.elapsed().as_millis()
            );
        }
        let started = std::time::Instant::now();
        let rows = devin_usage_since(max.saturating_sub(100), 10);
        println!(
            "live devinUsageSince count={} latencyMs={}",
            rows.len(),
            started.elapsed().as_millis()
        );
        println!(
            "live devinDefaultModel present={}",
            devin_default_model().is_some()
        );
    }
}
