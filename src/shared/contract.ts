export const CONTRACT_VERSION = 1 as const;

/** Reserved wheel endpoint for the human operator; never an agent node. */
export const PERSON_NODE_ID = 'person:user' as const;

export type DataMode = 'live' | 'demo' | 'stress';

export type AgentKind = 'devin' | 'claude' | 'codex' | (string & {});

export type AgentState = 'working' | 'idle' | 'waiting' | 'done' | 'failed' | 'unknown' | 'parked';

export type NodeRole = 'coordinator' | 'worker' | 'agent';

export type StallKind = 'stuck_starting' | 'unverifiable_with_mail' | 'mail_undelivered';

export interface Stall {
  kind: StallKind;
  sinceMs: number;
  detail: string;
}

export interface ToolCounts {
  edit: number;
  exec: number;
  search: number;
  other: number;
}

export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface AgentNode {
  id: string;
  role: NodeRole;
  agent: AgentKind;
  model: string | null;
  title: string | null;
  state: AgentState;
  rawState: string | null;
  liveness: string | null;
  host: string;
  /** Canonical host identity: 'local' or a paired environment id. Null when no host attribution exists (hand-built states). */
  hostId: string | null;
  repo: string | null;
  /** Project checkout name used to cluster unaffiliated agents (repo name or checkout dir). */
  project: string | null;
  workspace: string | null;
  worktreeId: string | null;
  worktreePath: string | null;
  branch: string | null;
  terminal: string | null;
  paneKey: string | null;
  devinSessionId: string | null;
  dispatchIds: string[];
  taskIds: string[];
  currentTaskTitle: string | null;
  lastMessage: string | null;
  updatedAtMs: number | null;
  startedAtMs: number | null;
  memoryBytes: number | null;
  cpuPercent: number | null;
  tools: ToolCounts | null;
  tokens: TokenUsage | null;
  spendUsd: number | null;
  unhandledMail: number;
  stall: Stall | null;
}

export interface CommitInfo {
  hash: string;
  subject: string;
  atMs: number;
}

export interface BranchNode {
  id: string;
  name: string;
  repo: string | null;
  worktreePath: string | null;
  agentIds: string[];
  linesAdded: number | null;
  linesRemoved: number | null;
  filesChanged: number | null;
  commits: number | null;
  lastCommit: CommitInfo | null;
}

export type MessageType =
  | 'worker_done'
  | 'question'
  | 'reply'
  | 'handoff'
  | 'status'
  | 'escalation'
  | 'brief'
  | (string & {});

export interface MessageEdge {
  id: string;
  type: MessageType;
  fromId: string | null;
  toId: string | null;
  fromRaw: string;
  toRaw: string;
  subject: string;
  preview: string;
  handled: boolean;
  priority: string | null;
  atMs: number | null;
}

export interface TaskInfo {
  id: string;
  title: string;
  status: string;
  dispatchId: string | null;
  agentId: string | null;
}

export type ReportOutcome = 'succeeded' | 'failed' | 'rejected' | 'unknown';

export interface Report {
  messageId: string;
  agentId: string | null;
  outcome: ReportOutcome;
  subject: string;
  summary: string;
  atMs: number | null;
}

export interface RamStats {
  totalBytes: number;
  freeBytes: number;
  usedPercent: number;
  orcaBytes: number | null;
}

/**
 * Freshness of a paired host, as honestly observed from this machine.
 * `live` answered the last poll; `stale` failed but last-known data still
 * stands (marked as such, never silently frozen); `unreachable` has never
 * answered or the paired env itself is gone.
 */
export type HostState = 'live' | 'stale' | 'unreachable';

export interface HostInfo {
  /** 'local' or a paired environment id. */
  id: string;
  /** Display name ('this machine' locally, env name remotely). */
  name: string;
  local: boolean;
  state: HostState;
  /** Last time this host answered any poll; null when it never has. */
  lastOkMs: number | null;
  /** Last poll error text; null while healthy. */
  detail: string | null;
  /** Whole-host RAM as reported by that host's Orca; null when never observed. */
  ram: RamStats | null;
  /** This host's own RAM history; local mirrors `VizState.ramSeries`. */
  series: RamPoint[];
}

export interface SpendEstimate {
  usd: number;
  estimated: true;
  basis: string;
}

export interface Stats {
  /** Live agents of the focused run (worker-role nodes). */
  agentsRunningInRun: number;
  agentsTotalInRun: number;
  /** Live agents across the whole machine (worker + satellite roles). */
  agentsRunning: number;
  agentsTotal: number;
  openTasks: number;
  completedTasks: number;
  failedTasks: number;
  messagesPerMinute: number | null;
  ram: RamStats | null;
  spend: SpendEstimate | null;
}

export interface RamPoint {
  atMs: number;
  usedBytes: number;
  totalBytes: number;
  orcaBytes: number | null;
}

export type MarkerKind = 'start' | 'done' | 'fail' | 'stall';

export interface Marker {
  atMs: number;
  kind: MarkerKind;
  agentId: string | null;
  label: string;
}

export type SourceName = 'agents' | 'runs' | 'workers' | 'tasks' | 'inbox' | 'terminals' | 'remoteTerminals' | 'environments' | 'dispatches' | 'memory' | 'git' | 'devin';

export interface SourceStatus {
  ok: boolean;
  lastOkMs: number | null;
  lastError: string | null;
  latencyMs: number | null;
}

export interface RunInfo {
  id: string;
  objective: string;
}

export interface PersonActivity {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  atMs: number;
  /** Wheel agent attributed by session/worktree matching; null means the hub. */
  agentId: string | null;
}

export interface VizState {
  version: typeof CONTRACT_VERSION;
  mode: DataMode;
  generatedAtMs: number;
  run: RunInfo | null;
  runs: RunInfo[];
  /** Run the operator explicitly pinned in the picker; null means the auto view (machine-wide truth). */
  pinnedRunId: string | null;
  coordinator: AgentNode | null;
  agents: AgentNode[];
  branches: BranchNode[];
  tasks: TaskInfo[];
  messages: MessageEdge[];
  personActivity: PersonActivity[];
  latestReport: Report | null;
  stats: Stats;
  ramSeries: RamPoint[];
  /** Every known host, local first — the units RAM lanes and wheel grouping read. */
  hosts: HostInfo[];
  markers: Marker[];
  machine: MachineStatus | null;
  sources: Record<SourceName, SourceStatus>;
}

export type NowPlayingPlaybackStatus = 'playing' | 'paused' | 'unknown';

export type NowPlayingTransportCommand = 'previous' | 'toggle' | 'next';

export interface NowPlayingArtwork {
  /** Base64-encoded image bytes supplied by the operating system, never a network URL. */
  bytesBase64: string;
  mimeType: string | null;
}

export interface NowPlayingCapabilities {
  previous: boolean;
  toggle: boolean;
  next: boolean;
}

export interface NowPlayingSnapshot {
  status: NowPlayingPlaybackStatus;
  title: string;
  artist: string | null;
  album: string | null;
  player: string | null;
  sessionId: string | null;
  durationMs: number | null;
  positionMs: number | null;
  /** Wall-clock time at which positionMs was sampled, in Unix milliseconds. */
  positionUpdatedAtMs: number | null;
  playbackRate: number | null;
  artwork: NowPlayingArtwork | null;
  capabilities: NowPlayingCapabilities;
  updatedAtMs: number;
}

export type EventType =
  | 'agent_started'
  | 'agent_stopped'
  | 'state_changed'
  | 'task_started'
  | 'task_done'
  | 'task_failed'
  | 'message_sent'
  | 'report'
  | 'stall_detected'
  | 'stall_cleared'
  | 'commit'
  | 'tool_call'
  | 'person_message';

export type FeedTag = 'START' | 'SEND' | 'ASK' | 'REPLY' | 'DONE' | 'FAIL' | 'STALL' | 'COMMIT' | 'STATE' | 'TOOL';

export interface VizEvent {
  id: string;
  seq: number;
  atMs: number;
  type: EventType;
  tag: FeedTag;
  agentId: string | null;
  targetId: string | null;
  text: string;
  messageId?: string;
  messageType?: MessageType;
  taskId?: string;
  branchId?: string;
  toolKind?: keyof ToolCounts;
  sessionId?: string;
}

/** Read state of an agent terminal as the source last saw it. */
export type ShellStatus = 'running' | 'exited' | 'unknown' | 'none' | 'error';

export interface ShellUpdate {
  agentId: string;
  terminal: string | null;
  status: ShellStatus;
  /** Scrollback tail, oldest first. Empty for 'none' and usually for 'error'. */
  lines: string[];
  /** Older output exists but was cut by the read budget. */
  truncated: boolean;
  atMs: number;
  /** Human-readable detail for 'none'/'error'/'exited', else null. */
  detail: string | null;
}

export type StreamMessage =
  | { kind: 'hello'; version: typeof CONTRACT_VERSION; mode: DataMode; atMs: number }
  | { kind: 'snapshot'; state: VizState }
  | { kind: 'events'; events: VizEvent[] }
  | { kind: 'shell'; shell: ShellUpdate };

export interface VizSource {
  readonly mode: DataMode;
  start(onMessage: (msg: StreamMessage) => void): void;
  stop(): void;
  setPinnedRun(runId: string | null): void;
  /**
   * Tells the source which agent the user selected, so it can stream that
   * agent's terminal scrollback as 'shell' messages. Read-only observation.
   */
  setSelectedAgent?(agentId: string | null): void;
}

export type SourceRequest =
  | { source: 'agents' }
  | { source: 'runs' }
  | { source: 'workers'; runId: string }
  | { source: 'tasks'; runId: string }
  | { source: 'inbox'; runId: string; limit: number }
  | { source: 'workerShow'; dispatchId: string }
  | { source: 'dispatchShow'; taskId: string }
  /** `environment` selects a saved paired Orca server (id or name); absent = local. */
  | { source: 'terminals'; environment?: string }
  | { source: 'environments' }
  | { source: 'terminalRead'; terminal: string; cursor?: number | null; limit?: number; environment?: string }
  /** `environment` selects a saved paired Orca server (id or name); absent = local. */
  | { source: 'memory'; environment?: string }
  | { source: 'devinModels' }
  | { source: 'gitStats'; worktreePath: string };

export interface SourceResult {
  ok: boolean;
  stdout: string;
  error: string | null;
  exitCode: number | null;
  latencyMs: number;
  atMs: number;
}

export interface GitStatsRaw {
  branch: string;
  mergeBase: string | null;
  shortstatCommitted: string;
  shortstatWorking: string;
  commitCount: number | null;
  log: string;
}

export interface DevinSessionRow {
  id: string;
  workingDirectory: string;
  model: string;
  title: string | null;
  createdAtSec: number;
  lastActivityAtSec: number;
  firstUserDispatchIds: string[];
}

export interface DevinUsageTotal {
  sessionId: string;
  model: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  messages: number;
  maxRowId: number;
}

export interface DevinUsageRow {
  rowId: number;
  sessionId: string;
  createdAtSec: number;
  model: string | null;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  toolNames: string[];
}

export interface DevinDialogueRow {
  rowId: number;
  sessionId: string;
  createdAtSec: number;
  role: 'user' | 'assistant';
  hasContent: boolean;
  hasToolCalls: boolean;
}

export type MachineProbeState = 'ok' | 'missing' | 'unusable' | 'below-minimum';
export type DiscoverySource = 'override' | 'path' | 'standard' | 'login-shell';

export interface LookedPath {
  kind: string;
  path: string;
  outcome: string;
}

export interface ExecutableProbe {
  state: MachineProbeState;
  found: boolean;
  usable: boolean;
  version: string | null;
  runtimeVersion: string | null;
  runtimeState: string | null;
  path: string | null;
  source: DiscoverySource | null;
  looked: LookedPath[];
  error: string | null;
}

export interface DevinDbProbe {
  state: MachineProbeState;
  found: boolean;
  readable: boolean;
  path: string | null;
  looked: LookedPath[];
  error: string | null;
}

export type RemoteListState = 'ok' | 'unavailable' | 'not-probed';
export type RemoteReachability = 'reachable' | 'unreachable' | 'unknown';

export interface RemoteEnvironmentStatus {
  id: string;
  name: string;
  state: RemoteReachability;
  version: string | null;
  detail: string | null;
  probed: boolean;
}

export interface RemoteEnvironmentsProbe {
  state: RemoteListState;
  error: string | null;
  environments: RemoteEnvironmentStatus[];
}

export interface CollectorCapabilities {
  git?: boolean;
  devin?: boolean;
}

export interface MachineSettings {
  orcaBinary?: string | null;
  devinDataDir?: string | null;
  /** Voice master switch; absent means on. */
  voiceEnabled?: boolean | null;
  /** Voice volume 0–1; absent means 0.8. */
  voiceVolume?: number | null;
}

export interface MachineStatus {
  checkedAtMs: number;
  elapsedMs: number;
  minimumOrcaVersion: string;
  minimumVersionReason: string;
  orca: ExecutableProbe;
  git: ExecutableProbe;
  devinDb: DevinDbProbe;
  remotes: RemoteEnvironmentsProbe;
  settings: MachineSettings;
}

/**
 * The instrument's write path: the only agent-lifecycle operations the bridge
 * will ever run, picked from a fixed list with validated arguments. The Rust
 * side re-validates everything; there is no free-form input.
 */
export type LifecycleRequest =
  | { op: 'park'; terminal: string }
  | { op: 'resume'; worktreePath: string; sessionId: string }
  | { op: 'notifyParked'; runId: string; agent: string; dispatchId?: string }
  /** Ask the Orca window that owns `terminal` to show its tab. `environment` is the paired server id/name ('local' for this machine). */
  | { op: 'focus'; terminal: string; environment?: string }
  /**
   * Talk-back: mail the agent through the honest channel. `target` is a
   * `dispatch:`/`run:`/`bot:` address resolved frontend-side; the bridge
   * re-validates prefix and id shape before anything spawns. `environment`
   * is the paired server id/name ('local' for this machine).
   */
  | { op: 'message'; target: string; subject: string; body: string; environment?: string };

export interface LifecycleResult {
  ok: boolean;
  /** Combined stderr/stdout when ok is false. */
  error: string | null;
}

export interface Bridge {
  readSource(req: SourceRequest): Promise<SourceResult>;
  /** Present only where lifecycle control is supported (the native bridge). */
  agentLifecycle?(req: LifecycleRequest): Promise<LifecycleResult>;
  devinMaxRowId(): Promise<number>;
  devinSessions(sinceSec: number): Promise<DevinSessionRow[]>;
  devinUsageTotals(sessionId: string, upToRowId: number): Promise<DevinUsageTotal[]>;
  devinUsageSince(afterRowId: number, limit: number): Promise<DevinUsageRow[]>;
  devinDialogueSince(afterRowId: number, limit: number): Promise<DevinDialogueRow[]>;
  devinDefaultModel(): Promise<string | null>;
  machineStatus(force?: boolean): Promise<MachineStatus>;
  machineSettings(): Promise<MachineSettings>;
  saveMachineSettings(settings: MachineSettings): Promise<MachineStatus>;
  writeVizStateSnapshot?(state: VizState): Promise<void>;
  nowPlaying?(): Promise<NowPlayingSnapshot | null>;
  controlNowPlaying?(command: NowPlayingTransportCommand): Promise<boolean>;
  /**
   * Speech fallback where the webview has no voices: spawns a platform TTS
   * one-shot (PowerShell System.Speech / `say`). Resolves false when the
   * platform has no speech backend — the caller then marks voice unavailable.
   */
  voiceSpeak?(text: string, volume: number): Promise<boolean>;
  /**
   * Seconds since the last OS-level user input on this machine; `null` where
   * the platform cannot answer. `null` is honest unavailability — never zero.
   */
  systemIdle?(): Promise<number | null>;
}
