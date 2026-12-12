import {
  CONTRACT_VERSION,
  type AgentNode,
  type AgentState,
  type BranchNode,
  type CommitInfo,
  type DataMode,
  type DevinDialogueRow,
  type DevinSessionRow,
  type DevinUsageRow,
  type DevinUsageTotal,
  type GitStatsRaw,
  type HostInfo,
  type MachineStatus,
  type MessageEdge,
  type PersonActivity,
  type RamPoint,
  type RamStats,
  type Report,
  type SourceName,
  type SourceStatus,
  type SpendEstimate,
  type Stats,
  type TaskInfo,
  type TokenUsage,
  type ToolCounts,
  type VizState,
} from '../shared/contract';
import { estimateSpend, modelLabel, type ModelCatalog, type UsageTotalLike } from './models';
import { agentKindFromSessionId, type OrcaAgent, type OrcaDispatchShow, type OrcaEnvironment, type OrcaInboxMessage, type OrcaMemory, type OrcaRun, type OrcaTask, type OrcaTerminal, type OrcaWorker, type OrcaWorkerShow } from './parse';
import { redact } from './redact';
import { StallTracker } from './stall';

export interface NormalizeRaw {
  agents?: OrcaAgent[];
  runs?: OrcaRun[];
  workers?: OrcaWorker[];
  workersByRun?: Record<string, OrcaWorker[]> | Map<string, OrcaWorker[]>;
  tasks?: OrcaTask[];
  tasksByRun?: Record<string, OrcaTask[]> | Map<string, OrcaTask[]>;
  messages?: OrcaInboxMessage[];
  inboxByRun?: Record<string, OrcaInboxMessage[]> | Map<string, OrcaInboxMessage[]>;
  workerShows?: Record<string, OrcaWorkerShow> | Map<string, OrcaWorkerShow>;
  terminals?: OrcaTerminal[];
  /** Saved paired Orca environments (`environment list`). */
  environments?: OrcaEnvironment[];
  /** Terminal rows fetched from each reachable remote environment. */
  remoteTerminals?: OrcaTerminal[];
  /** Last-good `diagnostics memory` answer per environment, keyed by env id. */
  remoteMemory?: Record<string, { memory: OrcaMemory; observedAtMs: number }> | Map<string, { memory: OrcaMemory; observedAtMs: number }>;
  /** Reachability of each saved environment from the last remote poll. */
  envHealth?: Record<string, EnvHealth> | Map<string, EnvHealth>;
  dispatchShows?: Record<string, OrcaDispatchShow> | Map<string, OrcaDispatchShow>;
  memory?: OrcaMemory | null;
  memoryObservedAtMs?: number | null;
  gitStats?: Record<string, GitStatsRaw | null> | Map<string, GitStatsRaw | null>;
  devinSessions?: DevinSessionRow[];
  devinUsageTotals?: Record<string, DevinUsageTotal[]> | Map<string, DevinUsageTotal[]>;
  devinUsageRows?: DevinUsageRow[];
  devinDialogueRows?: DevinDialogueRow[];
  devinModels?: ModelCatalog | null;
  devinDefaultModel?: string | null;
  machineStatus?: MachineStatus | null;
}

export interface NormalizeOptions {
  mode?: DataMode;
  pinnedRunId?: string | null;
  stallTracker?: StallTracker;
  observationStartedAtMs?: number | null;
  sources?: Partial<Record<SourceName, SourceStatus>>;
}

/** Reachability of one paired environment, observed by the last remote poll round. */
export interface EnvHealth {
  /** False when the last poll to this host failed entirely. */
  reachable: boolean;
  /** Last time this host answered anything; null when it never has. */
  lastOkMs: number | null;
  /** Last poll error text; null while healthy. */
  lastError: string | null;
}

interface WorkerGroup {
  id: string;
  terminal: string | null;
  workspace: string | null;
  host: string;
  workers: OrcaWorker[];
}

interface EffectiveWorker {
  worker: OrcaWorker;
  show: OrcaWorkerShow | null;
  state: string;
  stage: string | null;
  activity: string | null;
  liveness: string | null;
  terminal: string | null;
  terminalState: string | null;
  workspace: string | null;
  settled: boolean;
  waitingOnHuman: boolean;
}

interface SessionUsage {
  tokens: TokenUsage | null;
  tools: ToolCounts | null;
  spendUsd: number | null;
  usageByModel: Map<string, TokenUsage>;
}

const SOURCE_NAMES: SourceName[] = ['agents', 'runs', 'workers', 'tasks', 'inbox', 'terminals', 'remoteTerminals', 'environments', 'dispatches', 'memory', 'git', 'devin'];
const trackerByState = new WeakMap<VizState, StallTracker>();

function lookup<T>(input: Record<string, T> | Map<string, T> | undefined, key: string): T | undefined {
  if (!input) {
    return undefined;
  }
  return input instanceof Map ? input.get(key) : input[key];
}

function normalizePathKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();
}

function splitWorktreeId(worktreeId: string | null): { repoId: string | null; path: string | null } {
  if (!worktreeId) {
    return { repoId: null, path: null };
  }
  const index = worktreeId.indexOf('::');
  if (index < 0) {
    return { repoId: null, path: worktreeId };
  }
  return { repoId: worktreeId.slice(0, index), path: worktreeId.slice(index + 2) };
}

function samePath(left: string | null | undefined, right: string | null | undefined): boolean {
  return Boolean(left && right && normalizePathKey(left) === normalizePathKey(right));
}

/**
 * Path portion of a worktree id with Orca's nested-context encoding removed:
 * `<repo>::<path>::workspace:<uuid>` and `<repo>::<path>` name the same checkout.
 * A second `::` is never legal inside a path, so everything after it is encoding.
 */
function worktreePathKey(worktreeId: string | null | undefined): string | null {
  const path = worktreeId ? splitWorktreeId(worktreeId).path : null;
  if (!path) {
    return null;
  }
  const nested = path.indexOf('::');
  return normalizePathKey(nested >= 0 ? path.slice(0, nested) : path);
}

function pathBasename(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/g, '');
  return normalized.slice(normalized.lastIndexOf('/') + 1) || normalized;
}

export function mapAgentState(rawState: string | null | undefined): AgentState {
  const state = (rawState ?? '').toLowerCase();
  if (['running', 'working', 'active', 'busy', 'ready'].includes(state)) {
    return 'working';
  }
  if (['starting', 'pending', 'queued', 'dispatched', 'assigned'].includes(state)) {
    return 'idle';
  }
  if (['blocked', 'waiting', 'needs_input', 'waiting_on_human'].includes(state)) {
    return 'waiting';
  }
  if (['succeeded', 'completed', 'done', 'settled'].includes(state)) {
    return 'done';
  }
  if (['failed', 'error', 'lost', 'exited', 'cancelled', 'abandoned', 'stopped'].includes(state)) {
    return 'failed';
  }
  return 'unknown';
}

/**
 * Pane-title reads for agent terminals. Orca names an agent's terminal after
 * the chat it runs, so the pane's own banner ("Devin ready", a bare "Devin",
 * or a spinner glyph) is state and kind noise — never a real title.
 */
function cleanPaneTitle(title: string | null): string | null {
  if (!title) return null;
  const cleaned = title.replace(/^[^\p{L}\p{N}]+/u, '').trim();
  return cleaned || null;
}

/** `<kind> ready` (optionally dash-separated) — the agent sits at its prompt. */
function paneTitleIsReady(title: string | null, agentIdentity: string | null): boolean {
  if (!title || !agentIdentity) return false;
  const kind = agentIdentity.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^${kind}\\s*(?:[—–-]\\s*)?ready$`, 'i').test(title);
}

/** A pane title that only restates the agent kind carries no information. */
function paneTitleIsBareKind(title: string | null, agentIdentity: string | null): boolean {
  return title !== null && agentIdentity !== null && title.toLowerCase() === agentIdentity.toLowerCase();
}

function isFailedStatus(status: string): boolean {
  return ['failed', 'error', 'cancelled', 'abandoned', 'stopped'].includes(status.toLowerCase());
}

function isCompletedStatus(status: string): boolean {
  return ['completed', 'complete', 'done', 'succeeded'].includes(status.toLowerCase());
}

function isSettledEffective(state: string | null, stage: string | null): boolean {
  if ((stage ?? '').toLowerCase() === 'settled') {
    return true;
  }
  const mapped = mapAgentState(state);
  return mapped === 'done' || mapped === 'failed';
}

function newestSessions(sessions: DevinSessionRow[]): DevinSessionRow[] {
  return [...sessions].sort((left, right) => right.lastActivityAtSec - left.lastActivityAtSec);
}

function sessionForDispatchIds(sessions: DevinSessionRow[], dispatchIds: string[]): DevinSessionRow | null {
  const wanted = new Set(dispatchIds);
  return newestSessions(sessions.filter((session) => session.firstUserDispatchIds.some((id) => wanted.has(id))))[0] ?? null;
}

function normalizedModelName(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function modelFromTitle(title: string | null, models: ModelCatalog | null | undefined): string | null {
  if (!title || !models) {
    return null;
  }
  const match = /\(([^()]+)\)\s*$/.exec(title);
  const suffix = match?.[1]?.trim();
  if (!suffix) {
    return null;
  }
  const normalized = normalizedModelName(suffix);
  for (const [id, info] of models) {
    if (normalizedModelName(id) === normalized || normalizedModelName(info.name) === normalized) {
      return info.name;
    }
  }
  return null;
}

function emptyToolCounts(): ToolCounts {
  return { edit: 0, exec: 0, search: 0, other: 0 };
}

function toolKind(toolName: string): keyof ToolCounts {
  if (['edit', 'write', 'notebook_edit', 'write_plan'].includes(toolName)) {
    return 'edit';
  }
  if (['exec', 'get_output', 'kill_shell'].includes(toolName)) {
    return 'exec';
  }
  if (['read', 'grep', 'find_file_by_name', 'find_code_context', 'web_search', 'webfetch'].includes(toolName)) {
    return 'search';
  }
  return 'other';
}

function addUsage(target: TokenUsage, usage: TokenUsage): void {
  target.input += usage.input;
  target.output += usage.output;
  target.cacheRead += usage.cacheRead;
  target.cacheWrite += usage.cacheWrite;
}

function parseShortstatPart(value: string): { files: number; insertions: number; deletions: number; present: boolean } {
  const filesMatch = /(\d+)\s+files?\s+changed/.exec(value);
  const insertionsMatch = /(\d+)\s+insertions?\(\+\)/.exec(value);
  const deletionsMatch = /(\d+)\s+deletions?\(-\)/.exec(value);
  const present = Boolean(filesMatch || insertionsMatch || deletionsMatch);
  return {
    files: filesMatch?.[1] ? Number.parseInt(filesMatch[1], 10) : 0,
    insertions: insertionsMatch?.[1] ? Number.parseInt(insertionsMatch[1], 10) : 0,
    deletions: deletionsMatch?.[1] ? Number.parseInt(deletionsMatch[1], 10) : 0,
    present,
  };
}

export function parseGitShortstat(committed: string, working: string): { filesChanged: number | null; linesAdded: number | null; linesRemoved: number | null } {
  const committedStats = parseShortstatPart(committed);
  const workingStats = parseShortstatPart(working);
  if (!committedStats.present && !workingStats.present) {
    return { filesChanged: null, linesAdded: null, linesRemoved: null };
  }
  return {
    filesChanged: committedStats.files + workingStats.files,
    linesAdded: committedStats.insertions + workingStats.insertions,
    linesRemoved: committedStats.deletions + workingStats.deletions,
  };
}

function parseLastCommit(log: string): CommitInfo | null {
  const firstLine = log.split(/\r?\n/).find((line) => line.trim().length > 0);
  if (!firstLine) {
    return null;
  }
  const [hash, subject, seconds] = firstLine.split('\x1f');
  if (!hash || !subject || !seconds) {
    return null;
  }
  const unixSeconds = Number.parseFloat(seconds);
  return {
    hash,
    subject: redact(subject),
    atMs: Number.isFinite(unixSeconds) ? unixSeconds * 1000 : 0,
  };
}

function stripTruncationSuffix(body: string): string {
  return body.replace(/\s*…\s*\(truncated; --full\)\s*$/u, '').trim();
}

function firstSentence(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  const match = /^(.+?[.!?])(?:\s|$)/.exec(compact);
  return match?.[1] ?? compact;
}

function groupWorkers(workers: OrcaWorker[]): WorkerGroup[] {
  const groups: WorkerGroup[] = [];
  for (const worker of workers) {
    if (worker.terminal) {
      const existing = groups.find((group) => group.terminal === worker.terminal);
      if (existing) {
        existing.workers.push(worker);
      } else {
        groups.push({
          id: `w:${worker.terminal}`,
          terminal: worker.terminal,
          workspace: worker.workspace,
          host: worker.host,
          workers: [worker],
        });
      }
      continue;
    }

    const joinable = groups.find((group) => group.workspace && group.workspace === worker.workspace);
    if (joinable) {
      joinable.workers.push(worker);
    } else {
      groups.push({
        id: `w:${worker.dispatchId}`,
        terminal: null,
        workspace: worker.workspace,
        host: worker.host,
        workers: [worker],
      });
    }
  }
  // Retried dispatches often receive a fresh terminal even though they are one
  // logical worker lineage in one worktree. Collapse exact same-path groups so a
  // zombie retry can never occupy a second full node; pickRepresentative below
  // then shows the non-settled/current member of that lineage.
  const byPath = new Map<string, WorkerGroup>();
  const collapsed: WorkerGroup[] = [];
  for (const group of groups) {
    const path = group.workspace ? normalizePathKey(splitWorktreeId(group.workspace).path ?? group.workspace) : null;
    if (!path) {
      collapsed.push(group);
      continue;
    }
    const existing = byPath.get(path);
    if (!existing) {
      byPath.set(path, group);
      collapsed.push(group);
      continue;
    }
    existing.workers.push(...group.workers);
    existing.terminal ??= group.terminal;
  }
  return collapsed;
}

function selectRunId(runs: OrcaRun[], workersForRun: (runId: string) => OrcaWorker[], pinnedRunId: string | null | undefined): string | null {
  if (pinnedRunId && runs.some((run) => run.id === pinnedRunId)) {
    return pinnedRunId;
  }
  for (const run of runs) {
    if (workersForRun(run.id).some((worker) => !isSettledEffective(worker.state, null))) {
      return run.id;
    }
  }
  return runs[0]?.id ?? null;
}

function sourceStatuses(rawSources: NormalizeOptions['sources'], prev: VizState | null): Record<SourceName, SourceStatus> {
  const output = {} as Record<SourceName, SourceStatus>;
  for (const source of SOURCE_NAMES) {
    const supplied = rawSources?.[source] ?? prev?.sources[source];
    output[source] = supplied
      ? {
          ok: supplied.ok,
          lastOkMs: supplied.lastOkMs,
          lastError: supplied.lastError ? redact(supplied.lastError) : null,
          latencyMs: supplied.latencyMs,
        }
      : { ok: true, lastOkMs: null, lastError: null, latencyMs: null };
  }
  return output;
}

function endpointNodeId(rawEndpoint: string, runId: string | null, byTerminal: Map<string, string>, byDispatch: Map<string, string>, coordinatorPeers: Set<string>): string | null {
  if (rawEndpoint.startsWith('term_')) {
    return byTerminal.get(rawEndpoint) ?? null;
  }
  if (rawEndpoint.startsWith('run:')) {
    return runId && rawEndpoint === `run:${runId}` ? `run:${runId}` : null;
  }
  if (rawEndpoint.startsWith('dispatch:')) {
    return byDispatch.get(rawEndpoint.slice('dispatch:'.length)) ?? null;
  }
  // A paired coordinator addresses workers as `peer:<conv>` — that is the
  // run's coordinator node, matching the dispatch creator handle.
  if (rawEndpoint.startsWith('peer:') && runId && coordinatorPeers.has(rawEndpoint)) {
    return `run:${runId}`;
  }
  return null;
}

function mergeUsageByModel(target: Map<string, TokenUsage>, source: Map<string, TokenUsage>): void {
  for (const [model, usage] of source) {
    const existing = target.get(model) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    addUsage(existing, usage);
    target.set(model, existing);
  }
}

function pickRepresentative(group: WorkerGroup, effective: EffectiveWorker[]): EffectiveWorker {
  return effective.find((item) => !item.settled) ?? effective[0] ?? {
    worker: group.workers[0] as OrcaWorker,
    show: null,
    state: 'unknown',
    stage: null,
    activity: null,
    liveness: null,
    terminal: group.terminal,
    terminalState: null,
    workspace: group.workspace,
    settled: false,
    waitingOnHuman: false,
  };
}

/**
 * Worktree ids can differ in nested-context encoding (`id::path::workspace:uuid`
 * vs `id::path`) even when they name the same checkout, so match on the stripped
 * path. Several agents can share one worktree; the freshest reporter wins.
 */
function relatedAgentForWorktree(agents: OrcaAgent[], worktreeId: string | null): OrcaAgent | null {
  const key = worktreePathKey(worktreeId);
  if (!key) {
    return null;
  }
  const matches = agents.filter((agent) => worktreePathKey(agent.worktreeId) === key);
  if (matches.length === 0) {
    return null;
  }
  return matches.reduce((best, agent) => ((agent.updatedAt ?? 0) > (best.updatedAt ?? 0) ? agent : best));
}

/** Match a host name/id (`host`, `server`, `coordinatedFrom`, host_scope `hostId`) to a saved environment. `local`/`unknown` never match. */
function envMatching(environments: OrcaEnvironment[], selector: string | null | undefined): OrcaEnvironment | null {
  const key = (selector ?? '').toLowerCase();
  if (!key || key === 'local' || key === 'unknown') {
    return null;
  }
  return environments.find((environment) => environment.id.toLowerCase() === key || environment.name.toLowerCase() === key) ?? null;
}

/** `coordinatedFrom`/`host` values as displayed: env ids render as env names. */
function displayHost(value: string | null | undefined, environments: OrcaEnvironment[]): string | null {
  if (!value) {
    return null;
  }
  return envMatching(environments, value)?.name ?? value;
}

interface TerminalIndex {
  all: OrcaTerminal[];
  local: OrcaTerminal[];
  remote: OrcaTerminal[];
  byHandle: Map<string, OrcaTerminal>;
  byPaneKey: Map<string, OrcaTerminal>;
  remoteByEnv: Map<string, OrcaTerminal[]>;
}

function buildTerminalIndex(raw: NormalizeRaw): TerminalIndex {
  const local = raw.terminals ?? [];
  const remote = raw.remoteTerminals ?? [];
  const remoteByEnv = new Map<string, OrcaTerminal[]>();
  for (const terminal of remote) {
    if (!terminal.environmentId) {
      continue;
    }
    remoteByEnv.set(terminal.environmentId, [...(remoteByEnv.get(terminal.environmentId) ?? []), terminal]);
  }
  return {
    all: [...local, ...remote],
    local,
    remote,
    byHandle: new Map([...remote, ...local].map((terminal) => [terminal.handle, terminal])),
    byPaneKey: new Map(
      [...remote, ...local]
        .filter((terminal) => terminal.paneKey !== null)
        .map((terminal) => [terminal.paneKey!, terminal]),
    ),
    remoteByEnv,
  };
}

/** Non-local host names a worker record carries, most authoritative first. */
function remoteHostSelectors(worker: OrcaWorker, show: OrcaWorkerShow | null, dispatch: OrcaDispatchShow | null): string[] {
  return [dispatch?.hostId, show?.host, worker.host].filter(
    (host): host is string => Boolean(host && host !== 'local' && host !== 'unknown'),
  );
}

/**
 * The dispatch → terminal link. Handles are checked in order: the worker row's
 * own `terminal`, worker-show's (which carries `agentTerminalHandle` under
 * `--full`), the task's `assignee`, and dispatch-show's `assignee_handle` —
 * then dispatch `process_incarnation` ↔ terminal `ptyId:incarnationId`, and
 * finally a unique worktree-path match. Handles are globally unique, so they
 * search every environment; worktree matches are scoped to the dispatch's
 * environment to avoid cross-host collisions.
 */
function resolveWorkerTerminal(
  worker: OrcaWorker,
  show: OrcaWorkerShow | null,
  task: OrcaTask | null,
  dispatch: OrcaDispatchShow | null,
  index: TerminalIndex,
  environments: OrcaEnvironment[],
): { terminal: OrcaTerminal | null; env: OrcaEnvironment | null } {
  const selectors = remoteHostSelectors(worker, show, dispatch);
  let env: OrcaEnvironment | null = null;
  for (const selector of selectors) {
    env = envMatching(environments, selector);
    if (env) {
      break;
    }
  }
  const isRemote = env !== null || selectors.length > 0;

  const handles = [worker.terminal, show?.terminal, show?.assigneeHandle, dispatch?.assigneeHandle, task?.assignee]
    .filter((handle): handle is string => typeof handle === 'string' && handle.startsWith('term_'));
  for (const handle of handles) {
    const hit = index.byHandle.get(handle);
    if (hit) {
      return { terminal: hit, env };
    }
  }

  const incarnation = dispatch?.processIncarnation ?? show?.processIncarnation ?? null;
  if (incarnation) {
    const hit = index.all.find((terminal) => {
      if (!terminal.incarnationId) {
        return false;
      }
      if (terminal.ptyId) {
        return incarnation === `${terminal.ptyId}:${terminal.incarnationId}`;
      }
      return incarnation.endsWith(`:${terminal.incarnationId}`);
    });
    if (hit) {
      return { terminal: hit, env };
    }
  }

  const pathKey = worktreePathKey(show?.workspace ?? worker.workspace);
  if (pathKey) {
    const pool = env ? index.remoteByEnv.get(env.id) ?? [] : isRemote ? index.remote : index.local;
    const matches = pool.filter(
      (terminal) =>
        worktreePathKey(terminal.worktreeId) === pathKey ||
        (terminal.worktreePath !== null && normalizePathKey(terminal.worktreePath) === pathKey),
    );
    if (matches.length === 1) {
      return { terminal: matches[0] ?? null, env };
    }
  }
  return { terminal: null, env };
}

/**
 * Names that contain projects rather than name one (`…/workspaces/<project>/<worktree>`,
 * `…/projects/<project>`). When a checkout's parent is one of these, the
 * checkout's own basename is the project name.
 */
const CONTAINER_DIRS = new Set([
  'workspaces',
  'workspace',
  'worktrees',
  'worktree',
  'projects',
  'project',
  'repos',
  'repo',
  'repositories',
  'code',
  'src',
  'dev',
  'orca',
  'users',
  'home',
  'downloads',
  'desktop',
  'documents',
  'tmp',
]);

/**
 * The project a checkout belongs to, from its path. `…/workspaces/profitroblox/main`
 * is project `profitroblox`; `…/projects/rshunter` is project `rshunter`.
 */
export function projectNameForPath(path: string | null | undefined): string | null {
  if (!path) {
    return null;
  }
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/g, '');
  const base = normalized.slice(normalized.lastIndexOf('/') + 1);
  const parentPath = normalized.slice(0, normalized.lastIndexOf('/'));
  const parent = parentPath.slice(parentPath.lastIndexOf('/') + 1);
  if (parent && !CONTAINER_DIRS.has(parent.toLowerCase())) {
    return parent;
  }
  return base || null;
}

/** The project checkout directory name shared by the run's workers, e.g. `orca-visualiser` in `…/orca-visualiser/borrow-w-…`. */
function projectDirName(paths: string[]): string | null {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const normalized = path.replace(/\\/g, '/').replace(/\/+$/g, '');
    const parent = normalized.slice(0, normalized.lastIndexOf('/'));
    const name = parent.slice(parent.lastIndexOf('/') + 1).toLowerCase();
    if (name) {
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function buildMemoryLookup(memory: OrcaMemory | null | undefined): {
  sessionByPane: Map<string, { sessionMemory: number | null; sessionCpu: number | null }>;
  worktreeByKey: Map<string, { memory: number | null; cpu: number | null; repoName: string | null; worktreeName: string | null }>;
} {
  const sessionByPane = new Map<string, { sessionMemory: number | null; sessionCpu: number | null }>();
  const worktreeByKey = new Map<string, { memory: number | null; cpu: number | null; repoName: string | null; worktreeName: string | null }>();
  for (const worktree of memory?.worktrees ?? []) {
    worktreeByKey.set(normalizePathKey(worktree.worktreeId), {
      memory: worktree.memory,
      cpu: worktree.cpu,
      repoName: worktree.repoName,
      worktreeName: worktree.worktreeName,
    });
    for (const session of worktree.sessions) {
      if (session.paneKey) {
        sessionByPane.set(session.paneKey, { sessionMemory: session.memory, sessionCpu: session.cpu });
      }
    }
  }
  return { sessionByPane, worktreeByKey };
}

function gitForPath(gitStats: NormalizeRaw['gitStats'], path: string | null): GitStatsRaw | null {
  if (!path || !gitStats) {
    return null;
  }
  if (gitStats instanceof Map) {
    for (const [key, value] of gitStats) {
      if (samePath(key, path)) {
        return value;
      }
    }
    return null;
  }
  for (const [key, value] of Object.entries(gitStats)) {
    if (samePath(key, path)) {
      return value;
    }
  }
  return null;
}

/** Terminal output fresher than this reads as a working agent; older reads as idle. */
const TERMINAL_LIVE_MS = 120_000;

/** Whole-host RAM from one `diagnostics memory` answer; null when the host block is incomplete. */
function ramStatsFor(memory: OrcaMemory | null | undefined): RamStats | null {
  const host = memory?.host;
  const totalBytes = host?.totalMemory ?? null;
  const freeBytes = host?.freeMemory ?? host?.availableMemory ?? null;
  const usedBytes = host?.usedMemory ?? (totalBytes !== null && freeBytes !== null ? totalBytes - freeBytes : null);
  if (totalBytes === null || freeBytes === null || usedBytes === null) {
    return null;
  }
  return {
    totalBytes,
    freeBytes,
    usedPercent: host?.memoryUsagePercent ?? (totalBytes > 0 ? (usedBytes / totalBytes) * 100 : 0),
    orcaBytes: memory?.app?.memory ?? null,
  };
}

export function buildState(raw: NormalizeRaw, prev: VizState | null, nowMs: number, options: NormalizeOptions = {}): VizState {
  const mode = options.mode ?? prev?.mode ?? 'live';
  const agentsInput = raw.agents ?? [];
  const runsInput = raw.runs ?? [];
  const firstRunId = runsInput[0]?.id ?? null;
  const workersForRun = (runId: string): OrcaWorker[] => lookup(raw.workersByRun, runId) ?? (runId === firstRunId ? raw.workers ?? [] : []);
  const selectedRunId = selectRunId(runsInput, workersForRun, options.pinnedRunId);
  const selectedRun = runsInput.find((run) => run.id === selectedRunId) ?? null;
  const workers = selectedRunId ? workersForRun(selectedRunId) : [];
  const tasksInput = (selectedRunId ? lookup(raw.tasksByRun, selectedRunId) : undefined) ?? raw.tasks ?? [];
  const inboxInput = (selectedRunId ? lookup(raw.inboxByRun, selectedRunId) : undefined) ?? raw.messages ?? [];
  const sessions = raw.devinSessions ?? [];
  const usageRows = raw.devinUsageRows ?? [];
  const models = raw.devinModels ?? null;
  const memoryLookup = buildMemoryLookup(raw.memory);

  const groups = groupWorkers(workers);
  const taskById = new Map(tasksInput.map((task) => [task.id, task]));
  const nodes: AgentNode[] = [];
  const workerContexts = new Map<string, { group: WorkerGroup; representative: EffectiveWorker; relatedAgent: OrcaAgent | null }>();

  const usageForSession = (sessionId: string | null, sessionModel: string | null): SessionUsage => {
    if (!sessionId) {
      return { tokens: null, tools: null, spendUsd: null, usageByModel: new Map() };
    }
    const totals = lookup(raw.devinUsageTotals, sessionId) ?? [];
    const rows = usageRows.filter((row) => row.sessionId === sessionId);
    const usageByModel = new Map<string, TokenUsage>();

    for (const total of totals) {
      const model = total.model ?? sessionModel ?? 'unattributed';
      const existing = usageByModel.get(model) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      addUsage(existing, total);
      usageByModel.set(model, existing);
    }
    const maxTotalRowId = totals.reduce((highest, total) => Math.max(highest, total.maxRowId), 0);
    const incrementalRows = totals.length > 0 ? rows.filter((row) => row.rowId > maxTotalRowId) : rows;
    const byModelRows: UsageTotalLike[] = incrementalRows.map((row) => ({ ...row, model: row.model ?? sessionModel }));
    for (const row of byModelRows) {
      const model = row.model ?? 'unattributed';
      const existing = usageByModel.get(model) ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      addUsage(existing, row);
      usageByModel.set(model, existing);
    }

    const tokens = [...usageByModel.values()].reduce<TokenUsage | null>((acc, usage) => {
      const next = acc ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
      addUsage(next, usage);
      return next;
    }, null);

    const tools = rows.length > 0 ? emptyToolCounts() : null;
    if (tools) {
      for (const row of rows) {
        for (const toolName of row.toolNames) {
          tools[toolKind(toolName)] += 1;
        }
      }
    }

    const spend = estimateSpend(usageByModel, models);
    return {
      tokens,
      tools,
      spendUsd: spend.includedModels.length > 0 ? spend.usd : null,
      usageByModel,
    };
  };

  const prevNodeById = new Map((prev?.agents ?? []).map((node) => [node.id, node]));
  if (prev?.coordinator) {
    prevNodeById.set(prev.coordinator.id, prev.coordinator);
  }

  const environments = raw.environments ?? [];
  const terminalIndex = buildTerminalIndex(raw);
  const terminalByHandle = terminalIndex.byHandle;

  // Per-host lookups: remote memory attribution keys off the env id, and host
  // state (live/stale/unreachable) decides how last-known data is presented.
  const remoteMemoryLookups = new Map<string, ReturnType<typeof buildMemoryLookup>>();
  const remoteMemoryInput = raw.remoteMemory instanceof Map ? [...raw.remoteMemory.entries()] : Object.entries(raw.remoteMemory ?? {});
  for (const [envId, entry] of remoteMemoryInput) {
    remoteMemoryLookups.set(envId, buildMemoryLookup(entry.memory));
  }
  const prevHostsById = new Map((prev?.hosts ?? []).map((host) => [host.id, host]));
  const hostStateById = new Map<string, { state: HostInfo['state']; lastOkMs: number | null; detail: string | null }>();
  hostStateById.set('local', {
    state: 'live',
    lastOkMs: raw.memoryObservedAtMs ?? raw.memory?.collectedAt ?? prevHostsById.get('local')?.lastOkMs ?? null,
    detail: null,
  });
  for (const env of environments) {
    const health = lookup(raw.envHealth, env.id);
    const mem = lookup(raw.remoteMemory, env.id);
    const probe = raw.machineStatus?.remotes.environments.find((entry) => entry.id === env.id || entry.name === env.name) ?? null;
    const lastOkMs = health?.lastOkMs ?? mem?.observedAtMs ?? prevHostsById.get(env.id)?.lastOkMs ?? null;
    let state: HostInfo['state'];
    let detail: string | null = null;
    if (health) {
      if (health.reachable) {
        state = 'live';
      } else {
        const known = lastOkMs !== null || mem !== undefined || (terminalIndex.remoteByEnv.get(env.id)?.length ?? 0) > 0;
        state = known ? 'stale' : 'unreachable';
        detail = health.lastError;
      }
    } else if (probe?.probed && probe.state === 'unreachable') {
      // envHealth absent (remote poll hasn't run yet) but the machine probe
      // already found this env unreachable — that is a real observation.
      state = 'unreachable';
      detail = probe.detail;
    } else {
      state = 'live';
    }
    hostStateById.set(env.id, { state, lastOkMs, detail });
  }
  const hostStateOf = (hostId: string | null | undefined): HostInfo['state'] =>
    !hostId || hostId === 'local' ? 'live' : hostStateById.get(hostId)?.state ?? 'unreachable';

  for (const group of groups) {
    const effective = group.workers.map((worker) => {
      const show = lookup(raw.workerShows, worker.dispatchId) ?? null;
      let state = show?.state ?? worker.state;
      const stage = show?.stage ?? null;
      const terminalState = show?.terminalState ?? worker.terminalState ?? null;
      // A dead terminal is dead even when the orchestration row still says
      // working; otherwise zombie lineage reads as an active fleet.
      if (['exited', 'dead', 'closed', 'stopped', 'released'].includes((terminalState ?? '').toLowerCase()) && !isSettledEffective(state, stage)) {
        state = 'exited';
      }
      const agentWait = show?.agentWait;
      const waitingOnHuman =
        (show?.waitingOnHuman ?? '').toLowerCase() === 'yes' ||
        (agentWait !== null && agentWait !== undefined && agentWait !== false);
      return {
        worker,
        show,
        state,
        stage,
        activity: show?.activity ?? null,
        liveness: show?.liveness ?? worker.liveness,
        terminal: show?.terminal ?? worker.terminal,
        terminalState,
        workspace: show?.workspace ?? worker.workspace,
        settled: isSettledEffective(state, stage),
        waitingOnHuman,
      } satisfies EffectiveWorker;
    });
    const representative = pickRepresentative(group, effective);
    const newestWorker = group.workers[0] ?? representative.worker;
    const split = splitWorktreeId(representative.workspace);
    const task = taskById.get(newestWorker.taskId) ?? null;
    const representativeTask = taskById.get(representative.worker.taskId) ?? task;
    const representativeDispatch = representativeTask ? lookup(raw.dispatchShows, representativeTask.id) ?? null : null;
    const { terminal: resolvedTerminal, env: workerEnv } = resolveWorkerTerminal(
      representative.worker,
      representative.show,
      representativeTask,
      representativeDispatch,
      terminalIndex,
      environments,
    );
    // A worker pinned to another host gets no local Devin/git attribution — the
    // session database and git worktrees polled here belong to this machine
    // only. Its memory numbers come from that host's own diagnostics instead.
    const workerSelectors = remoteHostSelectors(representative.worker, representative.show, representativeDispatch);
    const workerRemote = workerEnv !== null || workerSelectors.length > 0;
    const workerHostId = workerEnv?.id ?? (workerRemote ? workerSelectors[0] ?? 'local' : 'local');
    const relatedAgent = workerRemote ? null : relatedAgentForWorktree(agentsInput, representative.workspace);
    const session = workerRemote ? null : sessionForDispatchIds(sessions, group.workers.map((worker) => worker.dispatchId));
    const currentTaskTitle = task ? redact(task.title) : null;
    const sessionModel = session ? modelLabel(session.model, models) : null;
    const showModel = representative.show?.model ? modelLabel(representative.show.model, models) : null;
    const model = sessionModel ?? showModel ?? modelFromTitle(relatedAgent?.title ?? null, models);
    const usage: SessionUsage = workerRemote
      ? { tokens: null, tools: null, spendUsd: null, usageByModel: new Map() }
      : usageForSession(session?.id ?? null, session?.model ?? null);
    const git = workerRemote ? null : gitForPath(raw.gitStats, split.path);
    const prevNode = prevNodeById.get(group.id);
    // worker-show's `activity` is the observed truth; the list row's `state`
    // word is the fallback. `ready` means a live retained dispatch, i.e. working.
    const mappedState = representative.waitingOnHuman ? 'waiting' : mapAgentState(representative.activity ?? representative.state);
    const workerMemoryLookup = workerRemote ? remoteMemoryLookups.get(workerHostId) ?? null : memoryLookup;
    const memoryWorktree = representative.workspace && workerMemoryLookup ? workerMemoryLookup.worktreeByKey.get(normalizePathKey(representative.workspace)) : undefined;
    const terminalIdentity = resolvedTerminal?.agentIdentity ?? representative.show?.agentIdentity ?? null;
    const agentKind =
      (representative.worker.agent && representative.worker.agent !== 'unknown' ? representative.worker.agent : null) ??
      (representative.show?.agent && representative.show.agent !== 'unknown' ? representative.show.agent : null) ??
      (session ? 'devin' : null) ??
      terminalIdentity ??
      relatedAgent?.agent ??
      'unknown';
    const nodeHost =
      displayHost(
        representative.worker.host !== 'unknown' && representative.worker.host !== ''
          ? representative.worker.host
          : representative.show?.host ?? representativeDispatch?.hostId,
        environments,
      ) ?? representative.worker.host;

    nodes.push({
      id: group.id,
      role: 'worker',
      agent: agentKind,
      model,
      title: currentTaskTitle ?? (relatedAgent?.title ? redact(relatedAgent.title) : null),
      state: mappedState,
      rawState: representative.state,
      liveness: representative.liveness,
      host: nodeHost,
      hostId: workerHostId,
      repo: relatedAgent?.repo ?? memoryWorktree?.repoName ?? null,
      project: relatedAgent?.repo ?? memoryWorktree?.repoName ?? projectNameForPath(split.path),
      workspace: relatedAgent?.workspace ?? memoryWorktree?.worktreeName ?? null,
      worktreeId: representative.workspace,
      worktreePath: split.path,
      branch: git?.branch || resolvedTerminal?.branch || null,
      terminal: resolvedTerminal?.handle ?? representative.terminal ?? group.terminal,
      paneKey: relatedAgent?.paneKey ?? resolvedTerminal?.paneKey ?? representative.show?.paneKey ?? null,
      devinSessionId: session?.id ?? null,
      dispatchIds: group.workers.map((worker) => worker.dispatchId),
      taskIds: group.workers.map((worker) => worker.taskId),
      currentTaskTitle,
      lastMessage:
        (relatedAgent?.lastAssistantMessage ? redact(relatedAgent.lastAssistantMessage) : null) ??
        (representative.show?.note ? redact(representative.show.note) : null) ??
        (representative.show?.lastReport ? redact(representative.show.lastReport) : null),
      updatedAtMs: relatedAgent?.updatedAt ?? null,
      startedAtMs: prevNode?.startedAtMs ?? nowMs,
      memoryBytes: null,
      cpuPercent: null,
      tools: usage.tools,
      tokens: usage.tokens,
      spendUsd: usage.spendUsd,
      unhandledMail: 0,
      stall: null,
    });
    workerContexts.set(group.id, { group, representative, relatedAgent });
  }

  const workerNodes = nodes.filter((node) => node.role === 'worker');
  const nonSettledWorkerExists = workerContexts.size > 0 && [...workerContexts.values()].some(({ representative }) => !representative.settled);
  const workerPaths = [...workerContexts.values()]
    .map(({ representative }) => splitWorktreeId(representative.workspace).path)
    .filter((path): path is string => Boolean(path));
  const coordinatorCandidates = newestSessions(sessions.filter((session) => {
    if (session.firstUserDispatchIds.length > 0) {
      return false;
    }
    return workerPaths.some((path) => samePath(session.workingDirectory, path));
  }));
  const coordinatorSession = coordinatorCandidates[0] ?? null;

  // Coordinator identity comes from dispatch provenance: the shallowest
  // dispatches of this run were created by the coordinator itself. worker-list's
  // `coordinatedFrom` names the machine that coordinator runs on.
  const allDispatchShows = raw.dispatchShows instanceof Map ? [...raw.dispatchShows.values()] : Object.values(raw.dispatchShows ?? {});
  const runDispatches = allDispatchShows.filter((record) => !selectedRunId || !record.runId || record.runId === selectedRunId);
  const minDepth = runDispatches.reduce((lowest, record) => Math.min(lowest, record.depth ?? Number.MAX_SAFE_INTEGER), Number.MAX_SAFE_INTEGER);
  const rootDispatches = runDispatches.filter((record) => (record.depth ?? minDepth) === minDepth);
  const creatorCounts = new Map<string, number>();
  for (const record of rootDispatches) {
    if (record.creatorHandle) {
      creatorCounts.set(record.creatorHandle, (creatorCounts.get(record.creatorHandle) ?? 0) + 1);
    }
  }
  const creatorHandle = [...creatorCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const creatorRecord = rootDispatches.find((record) => record.creatorHandle === creatorHandle) ?? rootDispatches[0] ?? null;
  const creatorAgent = creatorRecord?.creatorOrcaSessionId
    ? agentsInput.find((agent) => agent.orcaSessionId === creatorRecord.creatorOrcaSessionId) ?? null
    : creatorRecord?.creatorPaneKey
      ? agentsInput.find((agent) => agent.paneKey === creatorRecord.creatorPaneKey) ?? null
      : null;
  const creatorDevinSession = creatorRecord?.creatorOrcaSessionId ? sessions.find((session) => session.id === creatorRecord.creatorOrcaSessionId) ?? null : null;
  const coordinatorHost =
    [...workers.reduce((counts, worker) => {
      if (worker.coordinatedFrom) {
        counts.set(worker.coordinatedFrom, (counts.get(worker.coordinatedFrom) ?? 0) + 1);
      }
      return counts;
    }, new Map<string, number>()).entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'local';
  // A `term_` creator handle resolves in whichever environment issued it;
  // byHandle already covers local plus every polled remote.
  const creatorTerminal = creatorHandle?.startsWith('term_') ? terminalByHandle.get(creatorHandle) ?? null : null;
  // A `peer:` creator is a chat agent on the host `coordinatedFrom` names. Its
  // terminal lives on that environment's Orca: correlate it through the project
  // checkout the run's workers share. Zero or multiple agent terminals in the
  // project means the link is not provable — stay unknown rather than guess.
  const coordinatorEnv = envMatching(environments, coordinatorHost);
  let peerCoordinatorTerminal: OrcaTerminal | null = null;
  if (creatorHandle?.startsWith('peer:') && coordinatorEnv) {
    const repoName = projectDirName(workerPaths);
    if (repoName) {
      const candidates = (terminalIndex.remoteByEnv.get(coordinatorEnv.id) ?? []).filter(
        (terminal) =>
          terminal.agentIdentity !== null &&
          terminal.worktreePath !== null &&
          pathBasename(terminal.worktreePath).toLowerCase() === repoName,
      );
      peerCoordinatorTerminal = candidates.length === 1 ? candidates[0] ?? null : null;
    }
  }
  const coordinatorAgent =
    (creatorAgent && creatorAgent.agent !== 'unknown' ? creatorAgent.agent : null) ??
    agentKindFromSessionId(creatorRecord?.creatorOrcaSessionId) ??
    (creatorDevinSession ? 'devin' : null) ??
    creatorTerminal?.agentIdentity ??
    peerCoordinatorTerminal?.agentIdentity ??
    (coordinatorSession ? 'devin' : null) ??
    'unknown';
  const coordinatorDevinSession = coordinatorSession ?? creatorDevinSession;
  const coordinatorUsage = usageForSession(coordinatorDevinSession?.id ?? null, coordinatorDevinSession?.model ?? null);
  const coordinatorPrev = prev?.coordinator ?? null;
  const coordinator: AgentNode | null = selectedRun
    ? {
        id: `run:${selectedRun.id}`,
        role: 'coordinator',
        agent: coordinatorAgent,
        model: (coordinatorDevinSession ? modelLabel(coordinatorDevinSession.model, models) : null) ?? modelFromTitle(creatorAgent?.title ?? null, models),
        title: redact(selectedRun.objective),
        state: nonSettledWorkerExists ? 'working' : 'done',
        rawState: null,
        liveness: null,
        host: coordinatorHost,
        hostId: coordinatorEnv?.id ?? (coordinatorHost !== 'local' && coordinatorHost !== 'unknown' ? coordinatorHost : 'local'),
        repo: null,
        project: null,
        workspace: null,
        worktreeId: null,
        worktreePath: coordinatorDevinSession?.workingDirectory ?? null,
        branch: null,
        terminal: (creatorHandle?.startsWith('term_') ? creatorHandle : null) ?? peerCoordinatorTerminal?.handle ?? null,
        paneKey: creatorAgent?.paneKey ?? creatorRecord?.creatorPaneKey ?? peerCoordinatorTerminal?.paneKey ?? null,
        devinSessionId: coordinatorDevinSession?.id ?? null,
        dispatchIds: [],
        taskIds: [],
        currentTaskTitle: null,
        lastMessage: null,
        updatedAtMs: coordinatorDevinSession ? coordinatorDevinSession.lastActivityAtSec * 1000 : creatorAgent?.updatedAt ?? null,
        startedAtMs: coordinatorPrev?.startedAtMs ?? nowMs,
        memoryBytes: null,
        cpuPercent: null,
        tools: coordinatorUsage.tools,
        tokens: coordinatorUsage.tokens,
        spendUsd: coordinatorUsage.spendUsd,
        unhandledMail: 0,
        stall: null,
      }
    : null;

  const liveAgentCutoff = nowMs - 15 * 60_000;
  for (const agent of agentsInput) {
    const agentState = (agent.state ?? '').toLowerCase();
    if (!['working', 'blocked', 'waiting'].includes(agentState)) {
      continue;
    }
    if (agent.updatedAt === null || agent.updatedAt < liveAgentCutoff) {
      continue;
    }
    const split = splitWorktreeId(agent.worktreeId);
    const overlapsActiveWorker = workerNodes.some((node) => {
      const context = workerContexts.get(node.id);
      return !context?.representative.settled && node.worktreeId === agent.worktreeId;
    });
    if (overlapsActiveWorker || (coordinatorDevinSession && agent.orcaSessionId === coordinatorDevinSession.id) || (creatorAgent && agent === creatorAgent)) {
      continue;
    }
    const agentHostId = envMatching(environments, agent.hostId)?.id ?? 'local';
    const agentRemote = agentHostId !== 'local';
    const directSession = agentRemote ? null : agent.orcaSessionId ? sessions.find((session) => session.id === agent.orcaSessionId) ?? null : null;
    const usage = agentRemote
      ? { tokens: null, tools: null, spendUsd: null, usageByModel: new Map() }
      : usageForSession(directSession?.id ?? null, directSession?.model ?? null);
    const nodeId = `a:${agent.orcaSessionId ?? agent.paneKey ?? agent.worktreeId ?? agent.workspace ?? 'unknown'}`;
    const prevNode = prevNodeById.get(nodeId);
    const git = agentRemote ? null : gitForPath(raw.gitStats, split.path);
    const paneTerminal = agent.paneKey ? terminalIndex.byPaneKey.get(agent.paneKey) ?? null : null;
    nodes.push({
      id: nodeId,
      role: 'agent',
      agent: agent.agent || 'unknown',
      model: (directSession ? modelLabel(directSession.model, models) : null) ?? modelFromTitle(agent.title, models),
      title: agent.title ? redact(agent.title) : null,
      state: mapAgentState(agent.state),
      rawState: agent.state,
      liveness: null,
      host: agent.hostId,
      hostId: agentHostId,
      repo: agent.repo,
      project: agent.repo ?? projectNameForPath(split.path),
      workspace: agent.workspace,
      worktreeId: agent.worktreeId,
      worktreePath: split.path,
      branch: git?.branch || paneTerminal?.branch || null,
      terminal: paneTerminal?.handle ?? null,
      paneKey: agent.paneKey,
      devinSessionId: directSession?.id ?? null,
      dispatchIds: [],
      taskIds: [],
      currentTaskTitle: null,
      lastMessage: agent.lastAssistantMessage ? redact(agent.lastAssistantMessage) : null,
      updatedAtMs: agent.updatedAt,
      startedAtMs: prevNode?.startedAtMs ?? nowMs,
      memoryBytes: null,
      cpuPercent: null,
      tools: usage.tools,
      tokens: usage.tokens,
      spendUsd: usage.spendUsd,
      unhandledMail: 0,
      stall: null,
    });
  }

  // Machine-wide truth: every connected agent terminal on every reachable
  // environment becomes a satellite node, whether or not the selected run owns
  // it. Terminals already claimed — by a run worker, the coordinator, or an
  // agent-list pane — are skipped so nothing renders twice.
  const claimedHandles = new Set<string>();
  const claimedPaneKeys = new Set<string>();
  for (const node of nodes) {
    if (node.terminal) {
      claimedHandles.add(node.terminal);
    }
    if (node.paneKey) {
      claimedPaneKeys.add(node.paneKey);
    }
  }
  if (coordinator?.terminal) {
    claimedHandles.add(coordinator.terminal);
  }
  if (coordinator?.paneKey) {
    claimedPaneKeys.add(coordinator.paneKey);
  }
  for (const terminal of terminalIndex.all) {
    if (terminal.agentIdentity === null || !terminal.connected) {
      continue;
    }
    if (claimedHandles.has(terminal.handle) || (terminal.paneKey !== null && claimedPaneKeys.has(terminal.paneKey))) {
      continue;
    }
    const split = splitWorktreeId(terminal.worktreeId);
    const worktreePath = terminal.worktreePath ?? split.path;
    const satHostId = terminal.environmentId && terminal.environmentId !== 'local' ? terminal.environmentId : 'local';
    const satLookup = satHostId === 'local' ? memoryLookup : remoteMemoryLookups.get(satHostId) ?? null;
    const memoryWorktree = satLookup
      ? (terminal.worktreeId ? satLookup.worktreeByKey.get(normalizePathKey(terminal.worktreeId)) : undefined) ??
        (worktreePath ? satLookup.worktreeByKey.get(normalizePathKey(worktreePath)) : undefined)
      : undefined;
    const freshOutput = terminal.lastOutputAt !== null && nowMs - terminal.lastOutputAt < TERMINAL_LIVE_MS;
    // The chat title belongs to the pane's Orca agent; the pane's own banner
    // is a state readout — "<kind> ready" means the agent sits at its prompt,
    // which is idle, no matter how recently output flowed.
    const paneAgent = terminal.paneKey ? (agentsInput.find((agent) => agent.paneKey === terminal.paneKey) ?? null) : null;
    const paneTitle = cleanPaneTitle(terminal.title);
    const atPrompt = paneTitleIsReady(paneTitle, terminal.agentIdentity);
    const nodeId = `t:${terminal.handle}`;
    const prevNode = prevNodeById.get(nodeId);
    nodes.push({
      id: nodeId,
      role: 'agent',
      agent: terminal.agentIdentity,
      model: modelFromTitle(paneAgent?.title ?? null, models),
      title: paneAgent?.title
        ? redact(paneAgent.title)
        : paneTitle && !atPrompt && !paneTitleIsBareKind(paneTitle, terminal.agentIdentity)
          ? redact(paneTitle)
          : null,
      state: atPrompt ? 'idle' : freshOutput ? 'working' : 'idle',
      rawState: 'live',
      liveness: null,
      host:
        (terminal.environmentName && terminal.environmentName !== 'local' ? terminal.environmentName : null) ??
        displayHost(terminal.executionHostId, environments) ??
        'local',
      hostId: satHostId,
      repo: memoryWorktree?.repoName ?? null,
      project: memoryWorktree?.repoName ?? projectNameForPath(worktreePath),
      workspace: memoryWorktree?.worktreeName ?? (worktreePath ? pathBasename(worktreePath) : null),
      worktreeId: terminal.worktreeId,
      worktreePath,
      branch: terminal.branch,
      terminal: terminal.handle,
      paneKey: terminal.paneKey,
      devinSessionId: null,
      dispatchIds: [],
      taskIds: [],
      currentTaskTitle: null,
      lastMessage: null,
      updatedAtMs: terminal.lastOutputAt,
      startedAtMs: prevNode?.startedAtMs ?? nowMs,
      memoryBytes: null,
      cpuPercent: null,
      tools: null,
      tokens: null,
      spendUsd: null,
      unhandledMail: 0,
      stall: null,
    });
    claimedHandles.add(terminal.handle);
    if (terminal.paneKey) {
      claimedPaneKeys.add(terminal.paneKey);
    }
  }

  const nodesByWorktree = new Map<string, AgentNode[]>();
  for (const node of nodes) {
    if (!node.worktreePath) {
      continue;
    }
    const key = normalizePathKey(node.worktreePath);
    nodesByWorktree.set(key, [...(nodesByWorktree.get(key) ?? []), node]);
  }

  for (const node of nodes) {
    // Memory belongs to the host that reported it: remote nodes read their
    // env's diagnostics so a same-named local worktree can't misattribute.
    const nodeLookup = node.hostId && node.hostId !== 'local' ? remoteMemoryLookups.get(node.hostId) ?? null : memoryLookup;
    if (!nodeLookup) {
      continue;
    }
    const sessionMemory = node.paneKey ? nodeLookup.sessionByPane.get(node.paneKey) : undefined;
    if (sessionMemory) {
      node.memoryBytes = sessionMemory.sessionMemory;
      node.cpuPercent = sessionMemory.sessionCpu;
      continue;
    }
    if (!node.worktreePath) {
      continue;
    }
    const key = normalizePathKey(node.worktreePath);
    const hosted = nodesByWorktree.get(key) ?? [];
    if (hosted.length === 1 && node.worktreeId) {
      const worktreeMemory = nodeLookup.worktreeByKey.get(normalizePathKey(node.worktreeId));
      if (worktreeMemory) {
        node.memoryBytes = worktreeMemory.memory;
        node.cpuPercent = worktreeMemory.cpu;
      }
    }
  }

  const byTerminal = new Map<string, string>();
  const byDispatch = new Map<string, string>();
  for (const node of workerNodes) {
    if (node.terminal) {
      byTerminal.set(node.terminal, node.id);
    }
    for (const dispatchId of node.dispatchIds) {
      byDispatch.set(dispatchId, node.id);
    }
  }

  const coordinatorPeers = new Set(rootDispatches.map((record) => record.creatorHandle).filter((handle): handle is string => Boolean(handle?.startsWith('peer:'))));
  const prevMessages = new Map((prev?.messages ?? []).map((message) => [message.id, message]));
  const messages: MessageEdge[] = inboxInput.map((message) => {
    const prior = prevMessages.get(message.id);
    return {
      id: message.id,
      type: message.type,
      fromId: endpointNodeId(message.from, selectedRunId, byTerminal, byDispatch, coordinatorPeers),
      toId: endpointNodeId(message.to, selectedRunId, byTerminal, byDispatch, coordinatorPeers),
      fromRaw: message.from,
      toRaw: message.to,
      subject: redact(message.subject),
      preview: redact(stripTruncationSuffix(message.body)),
      handled: message.handled,
      priority: message.priority,
      atMs: prior ? prior.atMs : prev ? nowMs : null,
    };
  });

  const tracker = options.stallTracker ?? (prev ? trackerByState.get(prev) : undefined) ?? new StallTracker();
  const activeWorkerKeys: string[] = [];
  for (const node of workerNodes) {
    const context = workerContexts.get(node.id);
    if (!context) {
      continue;
    }
    const unhandled = messages.filter((message) => {
      if (message.handled) {
        return false;
      }
      return Boolean(
        (node.terminal && message.toRaw === node.terminal) ||
        node.dispatchIds.some((dispatchId) => message.toRaw === `dispatch:${dispatchId}`),
      );
    }).length;
    node.unhandledMail = unhandled;
    activeWorkerKeys.push(node.id);
    if (hostStateOf(node.hostId) !== 'live') {
      // The host stopped answering — the node's last stall verdict is
      // last-known too, so hold it rather than evaluating frozen inputs.
      node.stall = prevNodeById.get(node.id)?.stall ?? null;
    } else {
      node.stall = tracker.evaluate({
        key: node.id,
        state: context.representative.state,
        stage: context.representative.stage,
        liveness: context.representative.liveness,
        settled: context.representative.settled,
        agentState: context.relatedAgent?.state ?? null,
        hasUnhandledMail: unhandled > 0,
        nowMs,
      });
    }
  }
  tracker.forgetMissing(activeWorkerKeys);

  const tasks: TaskInfo[] = tasksInput.map((task) => {
    // task-list's dispatchId is authoritative; fall back to matching a
    // worker node whose taskIds contain this task.
    const taskDispatchId = task.dispatchId;
    const owner = (taskDispatchId ? workerNodes.find((node) => node.dispatchIds.includes(taskDispatchId)) : undefined) ?? workerNodes.find((node) => node.taskIds.includes(task.id));
    const dispatchId = task.dispatchId ?? (owner ? owner.dispatchIds[owner.taskIds.indexOf(task.id)] ?? null : null);
    return {
      id: task.id,
      title: redact(task.title),
      status: task.status,
      dispatchId,
      agentId: owner?.id ?? null,
    };
  });

  const workerDone = messages.find((message) => message.type === 'worker_done') ?? null;
  let latestReport: Report | null = null;
  if (workerDone) {
    const rawMessage = inboxInput.find((message) => message.id === workerDone.id);
    const reportTask = rawMessage?.payload?.taskId ? taskById.get(rawMessage.payload.taskId) : undefined;
    const rejected = workerDone.subject.toLowerCase().startsWith('rejected worker_done');
    latestReport = {
      messageId: workerDone.id,
      agentId: workerDone.fromId,
      outcome: rejected ? 'rejected' : reportTask && isCompletedStatus(reportTask.status) ? 'succeeded' : reportTask && isFailedStatus(reportTask.status) ? 'failed' : 'unknown',
      subject: workerDone.subject,
      summary: firstSentence(workerDone.preview),
      atMs: workerDone.atMs,
    };
  }

  const branchPaths = new Map<string, string>();
  for (const node of nodes) {
    // The branch ring belongs to the focused run's topology; satellite
    // worktrees cluster on the satellite ring instead of minting arcs here.
    if (node.role === 'agent') {
      continue;
    }
    if (node.worktreePath) {
      branchPaths.set(normalizePathKey(node.worktreePath), node.worktreePath);
    }
  }
  const branches: BranchNode[] = [...branchPaths.entries()].map(([key, path]) => {
    const git = gitForPath(raw.gitStats, path);
    const stats = git ? parseGitShortstat(git.shortstatCommitted, git.shortstatWorking) : { filesChanged: null, linesAdded: null, linesRemoved: null };
    const hosted = nodesByWorktree.get(key) ?? [];
    const memoryWorktree = hosted[0]?.worktreeId ? memoryLookup.worktreeByKey.get(normalizePathKey(hosted[0].worktreeId)) : undefined;
    return {
      id: `b:${key}`,
      name: git?.branch || pathBasename(path),
      repo: hosted.find((node) => node.repo)?.repo ?? memoryWorktree?.repoName ?? null,
      worktreePath: path,
      agentIds: hosted.map((node) => node.id),
      linesAdded: stats.linesAdded,
      linesRemoved: stats.linesRemoved,
      filesChanged: stats.filesChanged,
      commits: git?.commitCount ?? null,
      lastCommit: git ? parseLastCommit(git.log) : null,
    };
  });

  const combinedUsage = new Map<string, TokenUsage>();
  for (const node of nodes) {
    const sessionId = node.devinSessionId;
    if (!sessionId) {
      continue;
    }
    const session = sessions.find((item) => item.id === sessionId) ?? null;
    mergeUsageByModel(combinedUsage, usageForSession(sessionId, session?.model ?? null).usageByModel);
  }
  if (coordinator?.devinSessionId) {
    mergeUsageByModel(combinedUsage, coordinatorUsage.usageByModel);
  }
  const spendCalculation = estimateSpend(combinedUsage, models);
  const nodeSpendTotal = [...nodes, ...(coordinator ? [coordinator] : [])].reduce<number | null>((acc, node) => {
    if (node.spendUsd === null) {
      return acc;
    }
    return (acc ?? 0) + node.spendUsd;
  }, null);
  const remoteNodeSeen = nodes.some((node) => node.hostId !== null && node.hostId !== 'local') || (coordinator !== null && coordinator.hostId !== 'local');
  const spend: SpendEstimate | null = nodeSpendTotal === null || spendCalculation.includedModels.length === 0
    ? null
    : { usd: nodeSpendTotal, estimated: true, basis: `${spendCalculation.basis}${remoteNodeSeen ? '; covers this machine only — remote sessions are not readable' : ''}` };

  let ramSeries: RamPoint[] = prev ? [...prev.ramSeries] : [];
  const host = raw.memory?.host;
  const totalBytes = host?.totalMemory ?? null;
  const freeBytes = host?.freeMemory ?? host?.availableMemory ?? null;
  const usedBytes = host?.usedMemory ?? (totalBytes !== null && freeBytes !== null ? totalBytes - freeBytes : null);
  if (raw.memory && totalBytes !== null && usedBytes !== null) {
    const atMs = raw.memoryObservedAtMs ?? raw.memory.collectedAt ?? nowMs;
    const last = ramSeries[ramSeries.length - 1];
    if (!last || last.atMs !== atMs || last.usedBytes !== usedBytes) {
      ramSeries.push({ atMs, usedBytes, totalBytes, orcaBytes: raw.memory.app?.memory ?? null });
    }
  }
  ramSeries = ramSeries.slice(-360);

  // Messages per minute is a rate over the window we've actually observed —
  // the last 60 s, or the whole session so far when younger than a minute.
  // Null only when the window is too thin to carry a rate honestly (<10 s).
  const observationStartedAtMs = options.observationStartedAtMs ?? null;
  const mpmWindowMs = Math.min(60_000, observationStartedAtMs !== null ? Math.max(0, nowMs - observationStartedAtMs) : 60_000);
  const messagesPerMinute = mpmWindowMs >= 10_000
    ? messages.filter((message) => message.atMs !== null && message.atMs >= nowMs - mpmWindowMs).length / (mpmWindowMs / 60_000)
    : null;

  const openTasks = tasks.filter((task) => !isCompletedStatus(task.status) && !isFailedStatus(task.status)).length;
  const completedTasks = tasks.filter((task) => isCompletedStatus(task.status)).length;
  const failedTasks = tasks.filter((task) => isFailedStatus(task.status)).length;
  const stats: Stats = {
    agentsRunningInRun: workerNodes.filter((node) => ['working', 'waiting', 'idle'].includes(node.state)).length,
    agentsTotalInRun: workerNodes.length,
    agentsRunning: nodes.filter((node) => (node.role === 'worker' || node.role === 'agent') && ['working', 'waiting', 'idle'].includes(node.state)).length,
    agentsTotal: nodes.filter((node) => node.role === 'worker' || node.role === 'agent').length,
    openTasks,
    completedTasks,
    failedTasks,
    messagesPerMinute,
    ram: ramStatsFor(raw.memory),
    spend,
  };

  // Every known host is a first-class lane: local first (its series is the
  // signature RAM chart), then each paired environment with its own RAM and
  // series, then host ids claimed by nodes that match no paired env — those
  // get an honest unreachable lane rather than silently borrowing local data.
  const hosts: HostInfo[] = [];
  const localHostState = hostStateById.get('local');
  hosts.push({
    id: 'local',
    name: 'this machine',
    local: true,
    state: 'live',
    lastOkMs: localHostState?.lastOkMs ?? null,
    detail: null,
    ram: stats.ram,
    series: ramSeries,
  });
  for (const env of environments) {
    const entry = lookup(raw.remoteMemory, env.id);
    const ram = ramStatsFor(entry?.memory ?? null);
    let series = prevHostsById.get(env.id)?.series ?? [];
    if (entry && ram) {
      const atMs = entry.observedAtMs || entry.memory.collectedAt || nowMs;
      const last = series[series.length - 1];
      const used = ram.totalBytes - ram.freeBytes;
      if (!last || last.atMs !== atMs || last.usedBytes !== used) {
        series = [...series, { atMs, usedBytes: used, totalBytes: ram.totalBytes, orcaBytes: ram.orcaBytes }];
      }
    }
    series = series.slice(-240);
    const envState = hostStateById.get(env.id);
    hosts.push({
      id: env.id,
      name: env.name,
      local: false,
      state: envState?.state ?? 'live',
      lastOkMs: envState?.lastOkMs ?? null,
      detail: envState?.detail ?? null,
      ram,
      series,
    });
  }
  const claimedHostIds = new Map<string, string>();
  for (const node of [...nodes, ...(coordinator ? [coordinator] : [])]) {
    if (node.hostId && node.hostId !== 'local' && !hosts.some((host) => host.id === node.hostId)) {
      claimedHostIds.set(node.hostId, node.host || node.hostId);
    }
  }
  for (const [hostId, displayName] of claimedHostIds) {
    hosts.push({
      id: hostId,
      name: displayName,
      local: false,
      state: 'unreachable',
      lastOkMs: null,
      detail: 'not a paired environment on this machine',
      ram: null,
      series: [],
    });
  }

  const markers = prev ? [...prev.markers] : [];
  if (prev) {
    const previousById = new Map(prev.agents.map((node) => [node.id, node]));
    for (const node of nodes) {
      const prior = previousById.get(node.id);
      const label = node.currentTaskTitle ?? node.title ?? node.id;
      if (!prior) {
        markers.push({ atMs: nowMs, kind: 'start', agentId: node.id, label });
      } else if (prior.state !== node.state && node.state === 'done') {
        markers.push({ atMs: nowMs, kind: 'done', agentId: node.id, label });
      } else if (prior.state !== node.state && node.state === 'failed') {
        markers.push({ atMs: nowMs, kind: 'fail', agentId: node.id, label });
      }
      if (!prior?.stall && node.stall) {
        markers.push({ atMs: nowMs, kind: 'stall', agentId: node.id, label: node.stall.detail });
      }
    }
  }

  // Person traffic uses only message_nodes rows that Devin actually recorded.
  // Attribution is deliberately conservative: a direct session match wins; failing
  // that, the session working directory is compared with known worktree paths. When
  // neither is certain the packet is attributed to the hub rather than inventing a
  // worker. Burst coalescing is a rendering concern in the wheel, not a data rewrite.
  const ownerBySession = new Map<string, string | null>();
  const ownerForSession = (sessionId: string): string | null => {
    if (ownerBySession.has(sessionId)) return ownerBySession.get(sessionId) ?? null;
    let owner: string | null = null;
    for (const node of [...nodes, ...(coordinator ? [coordinator] : [])]) {
      if (node.devinSessionId === sessionId) {
        owner = node.id;
        break;
      }
    }
    const session = sessions.find((item) => item.id === sessionId) ?? null;
    if (!owner && session) {
      const matched = nodes.find((node) =>
        node.dispatchIds.some((dispatchId) => session.firstUserDispatchIds.includes(dispatchId)) ||
        samePath(session.workingDirectory, node.worktreePath),
      );
      if (matched) owner = matched.id;
    }
    ownerBySession.set(sessionId, owner);
    return owner;
  };
  const personCutoffMs = nowMs - 20 * 60_000;
  const personActivity: PersonActivity[] = (raw.devinDialogueRows ?? [])
    .filter((row) => row.createdAtSec * 1000 >= personCutoffMs)
    .filter((row) => row.role === 'user' ? row.hasContent : row.hasContent || row.hasToolCalls)
    .map((row) => ({
      id: `person:${row.rowId}`,
      sessionId: row.sessionId,
      role: row.role,
      atMs: row.createdAtSec * 1000,
      agentId: ownerForSession(row.sessionId),
    }))
    .slice(-240);

  const state: VizState = {
    version: CONTRACT_VERSION,
    mode,
    generatedAtMs: nowMs,
    run: selectedRun ? { id: selectedRun.id, objective: redact(selectedRun.objective) } : null,
    runs: runsInput.slice(0, 20).map((run) => ({ id: run.id, objective: redact(run.objective) })),
    pinnedRunId: options.pinnedRunId ?? null,
    coordinator,
    agents: nodes,
    branches,
    tasks,
    messages,
    personActivity,
    latestReport,
    stats,
    ramSeries,
    hosts,
    markers: markers.slice(-200),
    machine: raw.machineStatus !== undefined ? raw.machineStatus : prev?.machine ?? null,
    sources: sourceStatuses(options.sources, prev),
  };
  trackerByState.set(state, tracker);
  return state;
}
