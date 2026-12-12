# Orca Visualiser

A native desktop app that turns your running Orca agent
fleet into a live trading-floor wheel: the coordinator in the centre, agents orbiting
on a ring, their branches and worktrees arcing around the outside, messages streaming
between them — and anything stuck, lit up so you cannot miss it.

![Stress mode, 15 agents](docs/screenshots/stress-1920x1080.png)

<p align="center"><em>Stress mode with 15 synthetic agents. Two of them are stalled — see the orange rings.</em></p>

![Stress mode, compact landscape](docs/screenshots/stress-1440x900.png)

<p align="center"><em>The compact 1440×900 layout keeps the wheel, report, tasks, RAM candles
and event feed on one screen without compressing the type.</em></p>

## Why it exists

Orchestrating several AI workers at once means answering the same questions over and
over: *Is it actually working? Did my message even arrive? Which branch is that on?
How much RAM is this eating? What did it last report?* The answers exist — in the Orca
CLI, in Devin's session database, in git — but scattered across tools that each need
polling. Orca Visualiser puts every one of those answers on a single screen, live.

**Every number on screen traces to real data.** If a value can't be read, the app
shows `n/a` and the source-health badge in the header goes red. Nothing is fabricated,
ever — a test in the repo (the read-only guard) enforces the rules mechanically.

## The wheel

- **Centre** — the coordinator, with the run's objective and id.
- **Inner ring** — one node per agent: model label, task title, state tick/cross,
  animated message lines when mail moves.
- **Outer arcs** — branches/worktrees, length-weighted, with real committed (+/−)
  line counts and commit counts from git.
- **Orange rings** — stalled deliveries. More below.
- **Left rail** — agents running, open/completed/failed tasks, messages per minute,
  RAM used.
- **Right rail** — the latest worker report (the actual mail body), task list.
- **Bottom** — RAM usage as candlesticks with start/done/fail/stall markers, and the
  event feed styled as `tail -f orca.log`.

## Stalled-delivery detection

The headline feature. Three rules, all computed from live Orca state:

1. **stuck_starting** — a dispatch sits in `starting` / `awaiting_agent` for over a
   minute. The worker never even booted.
2. **unverifiable_with_mail** — Orca can't verify the worker's liveness *and* it has
   undelivered mail. Fires immediately: that combination is inherently broken.
3. **mail_undelivered** — mail has been queued for over a minute while the agent is
   idle at its prompt.

These were validated by reality while building the app: a worker's model quota ran
out mid-task, its session liveness went `unverifiable`, and a queued message sat
undelivered — exactly the failure this app exists to surface.

## Agent lifecycle control

Live mode has a deliberately narrow write surface. Click a live agent on the
wheel and the shell panel offers:

- **park** — behind a confirm step that warns when the agent looks mid-work.
  Parking closes the agent`s terminal (`orca terminal close`); its session is
  not destroyed. The agent stays on the ring as a ghost: x-marked, near-empty
  density, 0.0 GB in the RAM list, and never counted as running.
- **dismiss** — a view action, not a delete: the ghost leaves the ring and the
  "show dismissed" toggle in the shell panel brings it back. Dismiss choices
  are kept in memory for the run of the app only.
- **resume** — on a parked ghost that has a recorded Devin session, opens a
  fresh terminal in its own worktree running `devin --resume <session>`.

When a run owns the parked agent, the app also posts one non-waking status mail
(`orchestration send --type status`) so the orchestrator can see the park. Every
write op runs through the Rust bridge as a fixed, re-validated argv; the app can
never type into an agent or send it a task.

## Modes

| Mode | Data | How |
|---|---|---|
| **Live** | Real Orca CLI, Devin `sessions.db`, git | Default inside the native app |
| **Demo** | Scripted replay of captured real fixtures | `?mode=demo` (default in a plain browser) — always labelled DEMO |
| **Stress** | Seeded synthetic fleet, up to 15+ agents | `?mode=stress&agents=15` — always labelled STRESS |

All three run the *same* collector pipeline (parse → normalize → stall detection →
diff → events); only the data bridge differs. Demo/stress can never be mistaken for
live data: the badge reads the source's own mode.

## Now playing

The wheel can carry one small media strip along the bottom edge of the arena. It is
**not a streaming integration**: it follows whatever the operating system itself says
is playing on this machine. On Windows it reads GSMTC through the WinRT
`Windows.Media.Control` API; on macOS it runs the vendored, BSD-3-clause
[`mediaremote-adapter`](third_party/mediaremote-adapter/UPSTREAM.md) against the bundled
MediaRemote framework. There is no account login, no OAuth token, no Web API client, and
no network lookup for metadata or artwork. The CSP still has no remote image or connect
origin; artwork crosses the local Tauri boundary as bytes and is printed as a dithered
monochrome plate.

The strip is absent from layout when no OS media session exists. It uses dot-matrix type
for track and artist, standard UI type for the transport controls and time, a one-pixel
progress hairline, and only back/play-pause/next. When paused it dims rather than
competing with the orange stall alarm. Missing artwork is rendered as a generated print
plate � deliberately not a broken image or a music-note placeholder. Album art is not
signal colour: the source image is downscaled, ordered-Bayer dithered, cached per track,
and never animated. A pure 1-bit plate was tried first; at 54 CSS px real photographic
covers collapsed into illegible speckle, so the shipped plate uses the documented
four-level exception while staying strictly monochrome.

Fixture review is local and deterministic:

- `?demo-music` � playing session cycling two bundled public-domain covers
- `?demo-music=paused` � dimmed paused state
- `?demo-music=no-art` � generated no-artwork plate
- `?demo-music=long-title` � slow marquee; add `&motion=reduced` for ellipsis
- `?demo-music=none` � nothing playing, strip removed

The macOS framework is built from the pinned vendored source by
`scripts/build-mediaremote-adapter.sh`, with both arm64 and x86_64 slices requested for
universal release builds. The adapter's BSD license is bundled beside it. The script and
framework are only used on macOS; Windows uses the native `windows` crate path and needs
no helper process.

## Use it with your own Orca

Orca Visualiser is a local observer for the machine it runs on. It needs:

- **Orca desktop/CLI** installed and usable (`orca` on macOS/Windows, `orca-ide` on Linux).
  Install it from [orca.dev/download](https://orca.dev/download). The app verifies CLI
  command shapes against Orca **1.4.292**; older versions are treated as unverified and
  degrade honestly instead of crashing.
- **git** if you want branch arcs and committed line counts.
- **Devin's local `sessions.db`** if you want token and spend data. Missing or unreadable
  data is shown as `n/a` while the healthy sources keep running.

The app is **local-only** and its reads are read-only. It never writes to git or
Devin`s database; it executes fixed argument arrays without a shell, opens SQLite
read-only with query-only mode, and does not send your paths, sessions, usage, or
repository data anywhere. Its one write surface is the agent lifecycle described
above — park / resume / dismiss / a status notice to the owning run — gated
through a validated allowlist in the Rust bridge, with a confirm step before any
terminal is closed. It can never send tasks, prompts or free-form input to an
agent. Its other intentional local writes are its settings file and the
agent-facing snapshot cache below.

On first launch the app probes the machine once, caches that probe, and explains exactly
where it looked if something is missing. You can open demo mode in one click, re-check after
installing Orca, or point the app at a non-standard installation. Settings persist in the
Tauri app config directory as `machine-settings.json` — never in browser `localStorage`.
An Orca binary override is accepted only after the exact file executes `--version`
successfully; it is passed as a path plus fixed argv, never interpolated into shell text.
A Devin data override may point at the data directory, the `cli` directory, or a
`sessions.db` file directly.

## Agent-facing realtime state

While live mode is running, the app publishes the same fused `VizState` that drives the
instrument to a machine-local JSON cache:

- Windows: `%APPDATA%\orca-visualiser\vizstate.json`
- macOS: `$HOME/Library/Application Support/orca-visualiser/vizstate.json`
- Linux: `${XDG_DATA_HOME:-$HOME/.local/share}/orca-visualiser/vizstate.json`

Writes are throttled to at most once every ~2 seconds and are atomic (a temporary file is
written and then renamed over the previous snapshot), so readers never see a partially
written JSON document. The envelope carries a compact `meta` header with schema version,
generation timestamp, and app version; the state itself is under `state`. If several app
instances run at once they share the path and the last writer wins. If the timestamp is more
than ~30 seconds old, treat the cache as stale: the app is not running, cannot write, or is
stalled.

Agents can read the fleet's state, liveness and stall reasons, queued message traffic,
branches and tasks, host and per-agent RAM, machine provisioning, and per-source health.
A ready-to-install skill lives at [`skill/orca-visualiser/SKILL.md`](skill/orca-visualiser/SKILL.md);
it documents the schema and gives orchestrator agents exact `jq` recipes for memory-aware
dispatch, stall triage, and fleet inspection. There is deliberately no HTTP server in v1;
the cache is a file, not a control channel.

**Privacy:** the snapshot never leaves the machine and there is no network listener, but it
does contain operational metadata about *your* agents — redacted task and message text,
workspace paths, branch names, RAM use, token use, and machine provisioning. Treat the file
as local operational data. Agents are instructed to read it only and to re-derive critical
facts from source when correctness matters.

## Honest-data engineering

- The Rust bridge executes a fixed allowlist of **read-only** Orca/git commands —
  no shell, 8 s timeout, output caps, concurrency limited to 2. Even `orca
  orchestration check` is excluded from reads: it marks mail as handled, which is
  a mutation.
- The bridge`s only write path is `agent_lifecycle`, in
  `src-tauri/src/bridge/lifecycle.rs`: a closed set of ops (park via
  `terminal close`, resume via `terminal create` + `devin --resume`, one
  `orchestration send --type status` notice). Arguments are validated again in
  Rust before anything spawns; unknown ops fail deserialization.
- A repo-wide test (`readonly-guard.test.ts`) scans every TypeScript and Rust source
  for mutating orchestration subcommands and shell-spawn imports, and fails the build
  if any appear — with exactly one named exemption, `bridge/lifecycle.rs`.
- Devin's `sessions.db` is opened read-only (`SQLITE_OPEN_READ_ONLY` + `PRAGMA
  query_only`). Token usage and per-model spend come straight from message metadata;
  free models (like SWE-2.1 Max) cost nothing and are counted as nothing.
- RAM figures come from `orca diagnostics memory`; branch stats from `git` itself.

## Performance

Measured with 15 agents and a busy feed at 1920×1080: average frame **16.7 ms
(~60 fps)**, p99 16.8 ms, with instrumented JS work of ~1.2 ms/frame — over 6×
headroom inside the frame budget. Canvas sprites are pre-rendered; there is no
per-frame shadow blur; one `requestAnimationFrame` loop drives everything. Reduced
motion is respected: no rotation, no pulses, instant fades.

## Auto-updates

The app uses the Tauri updater signed with a minisign keypair. Public-key verification
is baked into the binary; release artifacts are built and signed by GitHub Actions
(`.github/workflows/release.yml`) and published to GitHub Releases for Windows and
macOS (universal binary). The app checks on launch and every 6 hours, and offers a
restart-to-update toast.

## Development

```sh
npm install
npm start          # tauri dev: native window, live mode
npm run dev        # vite only: browser, demo mode
npm test           # vitest: collector, renderer, read-only guard
npm run typecheck
npm run build
npm run test:rust  # cargo unit tests for the bridge
```

Layout:

```
src/shared/contract.ts   the data contract every layer codes against
src/collector/           parsing, normalization, stall detection, diffing, polling
src/renderer/            canvas wheel, HUD, feed, RAM candles
src/controls/            liquid-glass React island (mode tabs, run picker, record)
src/demo/                fixture-derived demo replay + synthetic stress source
src-tauri/src/bridge/    read-only process execution + sessions.db access
```

## Status

Windows is the primary development platform and is verified end-to-end. macOS builds
(runner: `macos-latest`, universal) are produced by CI; runtime verification on real
Apple silicon hardware is pending. Update artifacts are signed independently of Apple
code signing; Gatekeeper friction on macOS is expected until the app is notarized
with a paid Apple Developer certificate.
