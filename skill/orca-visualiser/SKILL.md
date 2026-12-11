---
name: orca-visualiser
description: >-
  Read the machine-local Orca Visualiser realtime state cache before dispatching
  or triaging agents. Use when you need RAM pressure, per-agent memory, stall
  reasons, undelivered mail, fleet activity, branch ownership, source health, or
  machine provisioning on a machine running Orca Visualiser.
---

# orca-visualiser — realtime fleet state cache

Orca Visualiser writes its fused live state to a machine-local JSON file while
the app is running in live mode. Reading this file is usually cheaper and safer
than re-polling Orca, git, Devin's database, and memory diagnostics yourself.

## File and freshness

Paths:

- Windows: `%APPDATA%\orca-visualiser\vizstate.json`
- macOS: `$HOME/Library/Application Support/orca-visualiser/vizstate.json`
- Linux: `${XDG_DATA_HOME:-$HOME/.local/share}/orca-visualiser/vizstate.json`

The file is replaced atomically at most once every ~2 seconds. Its envelope is:

```json
{
  "meta": {
    "schemaVersion": 1,
    "generatedAtMs": 1730000000000,
    "appVersion": "0.1.0"
  },
  "state": { "version": 1, "mode": "live", "generatedAtMs": 1730000000000 }
}
```

`meta.schemaVersion` is the file-envelope schema. `state.version` is the
VizState contract version; both are currently `1`. `meta.generatedAtMs` and
`state.generatedAtMs` are milliseconds since the Unix epoch and should match.

**Freshness is your responsibility.** The file is only fresh while the app is
running and its collector is alive. If `meta.generatedAtMs` is more than ~30
seconds old, treat it as stale: say honestly that Orca Visualiser is not
running, cannot write, or is stalled; do not trust the contents for dispatch
decisions. Freshness of the file also does not prove every upstream source is
fresh — inspect `state.sources` before relying on a field.

If several visualiser instances run at once, they share this path and **last
writer wins**. There is no instance ownership in schema v1.

## Hard rules

- Read-only. Never write, truncate, rename, lock, or delete `vizstate.json`.
- This is a cache, not truth. When a decision really matters, re-derive the
  critical fact from Orca, git, Devin, or the OS.
- Use live data only. If `state.mode` is not `"live"`, do not use it for real
  fleet decisions.
- If the file is missing, malformed, or stale, report that plainly instead of
  filling gaps with guesses.

## What is inside `state`

Compact map of the VizState shape:

- `mode`, `generatedAtMs`, `run`, `runs` — whether this is live data and which
  orchestration run is selected.
- `coordinator` and `agents[]` — one node per coordinator/worker/agent:
  `id`, `role`, `agent`, `model`, `title`, `currentTaskTitle`, `state`
  (`working`, `idle`, `waiting`, `done`, `failed`, `unknown`), `rawState`,
  `liveness`, `host`, `repo`, `workspace`, `worktreePath`, `branch`,
  `terminal`, `dispatchIds`, `taskIds`, `lastMessage`, `memoryBytes`,
  `cpuPercent`, `unhandledMail`, `tokens`, `tools`, `spendUsd`, and `stall`.
- `agents[].stall` — `null` or `{ kind, sinceMs, detail }`. The three rules are:
  1. `stuck_starting`: dispatch stayed in `starting` / `awaiting_agent` over a minute.
  2. `unverifiable_with_mail`: liveness is unverifiable and mail is queued; fires immediately.
  3. `mail_undelivered`: mail stayed queued over a minute while the agent looked idle.
- `branches[]` — branch/worktree ownership and git facts: `name`, `agentIds`,
  `worktreePath`, `linesAdded`, `linesRemoved`, `filesChanged`, `commits`,
  `lastCommit`.
- `tasks[]` — `id`, `title`, `status`, `dispatchId`, `agentId`.
- `messages[]` — mail edges: `type`, `fromId`, `toId`, `fromRaw`, `toRaw`,
  `subject`, `preview`, `handled`, `priority`, `atMs`. `handled: false` is the
  undelivered/queued-mail signal used by stall detection.
- `latestReport` — newest worker report: outcome, subject, summary, timestamp.
- `stats` — fleet totals. For memory pressure use `stats.ram.totalBytes`,
  `stats.ram.freeBytes`, `stats.ram.usedPercent`, and `stats.ram.orcaBytes`;
  `stats.messagesPerMinute` is the recent message rate. `ramSeries[]` is the
  memory history used by the chart.
- `machine` — machine provisioning when known, otherwise `null`: `checkedAtMs`,
  `minimumOrcaVersion`, `orca` probe (`state`, `version`, `usable`, `path`,
  `error`), `git` probe, `devinDb` probe (`state`, `readable`, `path`, `error`),
  `remotes`, and local settings overrides. Probe states include `ok`, `missing`,
  `unusable`, and `below-minimum`.
- `sources` — collector health for `agents`, `runs`, `workers`, `tasks`,
  `inbox`, `memory`, `git`, and `devin`: `ok`, `lastOkMs`, `lastError`,
  `latencyMs`. A red source means related fields may be absent or old.

All textual task/message/repo content is already redacted by the visualiser,
but it is still operational metadata about the user's agents and machine.

## Recipes

The commands assume bash/zsh. Set `FILE` first:

```sh
# Windows, in Git Bash/MSYS:
FILE="$APPDATA/orca-visualiser/vizstate.json"
# macOS:
FILE="$HOME/Library/Application Support/orca-visualiser/vizstate.json"
# Linux:
FILE="${XDG_DATA_HOME:-$HOME/.local/share}/orca-visualiser/vizstate.json"
```

Check freshness before every recipe:

```sh
jq -r '((now * 1000) - .meta.generatedAtMs) as $ageMs | if $ageMs > 30000 then "STALE: snapshot is \($ageMs)ms old; Orca Visualiser is not running, cannot write, or is stalled" else "fresh: snapshot is \($ageMs)ms old" end' "$FILE"
```

### 1. Before dispatching work: memory pressure and per-agent RAM

Use this before spawning a worker. `low_free=true` means free memory is under
15% of total memory: do not spawn into that pressure; offload, wait, or close
something first. Per-agent rows are sorted largest first.

```sh
jq -r '.state as $s | (if $s.stats.ram == null then "host ram=unknown low_free=unknown" else "host free_bytes=\($s.stats.ram.freeBytes) total_bytes=\($s.stats.ram.totalBytes) used_percent=\($s.stats.ram.usedPercent) low_free=\($s.stats.ram.freeBytes < ($s.stats.ram.totalBytes * 0.15))" end), ($s.agents | map(select(.memoryBytes != null)) | sort_by(.memoryBytes) | reverse | .[] | "agent mem_bytes=\(.memoryBytes) state=\(.state) task=\(.currentTaskTitle // .title // .id)")' "$FILE"
```

### 2. Stall triage: which agents are stalled, why, and what mail is queued

`kind` is the rule that fired; `why` is the human-readable detail. Then inspect
the `undelivered` rows for the exact mail edges still unhandled.

```sh
jq -r '.state as $s | (($s.agents | map(select(.stall != null)) | .[]) | "stalled kind=\(.stall.kind) since_ms=\(.stall.sinceMs) why=\(.stall.detail) agent=\(.currentTaskTitle // .title // .id) liveness=\(.liveness) unhandled_mail=\(.unhandledMail)"), (($s.messages | map(select(.handled == false)) | .[]) | "undelivered type=\(.type) from=\(.fromRaw) to=\(.toRaw) subject=\(.subject)")' "$FILE"
```

### 3. Fleet at a glance: who is working on what, and message rate

```sh
jq -r '.state as $s | "mode=\($s.mode) run=\((($s.run // {}).id) // "none") messages_per_minute=\($s.stats.messagesPerMinute // 0) agents_running=\($s.stats.agentsRunning)/\($s.stats.agentsTotal)", ($s.agents | .[] | "agent state=\(.state) kind=\(.agent) branch=\(.branch // "n/a") task=\(.currentTaskTitle // .title // .id) mem_bytes=\(.memoryBytes // 0)")' "$FILE"
```

### Optional: machine provisioning summary

Use this when dispatch depends on whether Orca, git, Devin's database, or
remote machines are provisioned:

```sh
jq -r '.state.machine | if . == null then "machine provisioning unknown" else "orca=\(.orca.state) version=\(.orca.version // "unknown") git=\(.git.state) devin_db=\(.devinDb.state) remotes=\(.remotes.state)" end' "$FILE"
```

### Optional: source health

Do not trust memory, git, or Devin-derived fields when their source is red:

```sh
jq -r '.state.sources | to_entries[] | "source=\(.key) ok=\(.value.ok) last_ok_ms=\(.value.lastOkMs // 0) error=\(.value.lastError // "none")"' "$FILE"
```
