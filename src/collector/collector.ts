import {
  CONTRACT_VERSION,
  type Bridge,
  type CollectorCapabilities,
  type DataMode,
  type DevinDialogueRow,
  type DevinSessionRow,
  type DevinUsageRow,
  type DevinUsageTotal,
  type GitStatsRaw,
  type MachineStatus,
  type SourceName,
  type SourceStatus,
  type StreamMessage,
  type VizEvent,
  type VizSource,
  type VizState,
} from '../shared/contract';
import { diffStates } from './diff';
import { parseModelsList, type ModelCatalog } from './models';
import { createVizStateSnapshotter } from './vizstate-snapshot';
import { buildState, type EnvHealth, type NormalizeRaw } from './normalize';
import {
  ParseError,
  parseAgentsSource,
  parseDispatchShowSource,
  parseEnvironmentsSource,
  parseGitStatsSource,
  parseInboxSource,
  parseMemorySource,
  parseRunsSource,
  parseSourceResult,
  parseTasksSource,
  parseTerminalReadSource,
  parseTerminalsSource,
  parseWorkerShowSource,
  parseWorkersSource,
  type OrcaAgent,
  type OrcaDispatchShow,
  type OrcaEnvironment,
  type OrcaInboxMessage,
  type OrcaMemory,
  type OrcaRun,
  type OrcaTask,
  type OrcaTerminal,
  type OrcaWorker,
  type OrcaWorkerShow,
} from './parse';

export interface CollectorClock {
  now(): number;
}

export interface CollectorTimers {
  setTimeout(handler: () => void, timeoutMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface CreateCollectorOptions {
  bridge: Bridge;
  mode: DataMode;
  clock?: CollectorClock;
  timers?: CollectorTimers;
  pinnedRunId?: string | null;
  random?: () => number;
  capabilities?: CollectorCapabilities;
  machineStatus?: MachineStatus | null;
  machineStatusProvider?: () => MachineStatus | null;
}

interface Poller {
  key: string;
  statusSource: SourceName;
  baseIntervalMs: number;
  currentIntervalMs: number;
  failures: number;
  running: boolean;
  runningPromise: Promise<void> | null;
  immediate: boolean;
  run: () => Promise<void>;
}

const DEFAULT_TIMERS: CollectorTimers = {
  setTimeout(handler, timeoutMs) {
    return setTimeout(handler, timeoutMs);
  },
  clearTimeout(handle) {
    clearTimeout(handle as number);
  },
};

const SOURCE_NAMES: SourceName[] = ['agents', 'runs', 'workers', 'tasks', 'inbox', 'terminals', 'remoteTerminals', 'environments', 'dispatches', 'memory', 'git', 'devin'];

function defaultStatuses(): Record<SourceName, SourceStatus> {
  return Object.fromEntries(SOURCE_NAMES.map((source) => [source, { ok: true, lastOkMs: null, lastError: null, latencyMs: null }])) as Record<SourceName, SourceStatus>;
}

function settledState(state: string | null | undefined): boolean {
  const normalized = (state ?? '').toLowerCase();
  return ['succeeded', 'completed', 'done', 'settled', 'failed', 'error', 'lost', 'exited', 'cancelled', 'abandoned', 'stopped'].includes(normalized);
}

function splitWorktreePath(worktreeId: string | null | undefined): string | null {
  if (!worktreeId) {
    return null;
  }
  const index = worktreeId.indexOf('::');
  let path = index < 0 ? worktreeId : worktreeId.slice(index + 2);
  // Orca encodes nested folder-context workspaces as "<uuid>::<path>::workspace:<uuid>".
  // A second "::" is never legal in a Windows path (only one colon, after the drive
  // letter), so anything from the next "::" onward is Orca-internal encoding.
  const nested = path.indexOf('::');
  if (nested >= 0) {
    path = path.slice(0, nested);
  }
  return path;
}

function plausibleAbsolutePath(path: string): boolean {
  return /^([A-Za-z]:[\\/]|\/)/.test(path) && !/[\n\r]/.test(path);
}

function normalizePathKey(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/g, '').toLowerCase();
}

function samePath(left: string | null | undefined, right: string | null | undefined): boolean {
  return Boolean(left && right && normalizePathKey(left) === normalizePathKey(right));
}

function comparableState(state: VizState): string {
  return JSON.stringify({ ...state, generatedAtMs: 0 });
}

export function createCollector(options: CreateCollectorOptions): VizSource {
  const bridge = options.bridge;
  const clock = options.clock ?? { now: () => Date.now() };
  const timers = options.timers ?? DEFAULT_TIMERS;
  const random = options.random ?? Math.random;
  let pinnedRunId = options.pinnedRunId ?? null;
  let onMessage: ((msg: StreamMessage) => void) | null = null;
  let started = false;
  let stopped = false;
  let state: VizState | null = null;
  let lastSnapshotAtMs: number | null = null;
  let pendingSnapshot: VizState | null = null;
  let snapshotTimer: unknown = null;
  let pinResetActive = false;
  let pinResetNoticePending = false;
  let pinResetFinalizeNext = false;
  let pinGeneration = 0;
  let workerRunRotation = 0;
  let usageCursor: number | null = null;
  let dialogueCursor: number | null = null;
  let runsLoaded = false;
  let selectedAgentId: string | null = null;
  let shellTimer: unknown = null;
  let shellInFlight = false;
  let shellCursor: number | null = null;
  let shellTail: string[] = [];
  let shellEmitKey = '';
  let memoryObservedAtMs: number | null = null;
  let observationStartedAtMs: number | null = null;
  const events: VizEvent[] = [];
  const timersInFlight = new Set<unknown>();
  const statuses = defaultStatuses();
  const capabilities = { git: true, devin: true, ...options.capabilities };
  if (!capabilities.git) {
    statuses.git = { ok: true, lastOkMs: null, lastError: 'n/a: git unavailable', latencyMs: null };
  }
  if (!capabilities.devin) {
    statuses.devin = { ok: true, lastOkMs: null, lastError: 'n/a: Devin database unavailable', latencyMs: null };
  }

  let snapshotWriteErrorLoggedAtMs: number | null = null;
  const writeVizStateSnapshot = bridge.writeVizStateSnapshot?.bind(bridge);
  const vizStateSnapshotter = writeVizStateSnapshot
    ? createVizStateSnapshotter({
        write: writeVizStateSnapshot,
        clock,
        timers,
        onError(error) {
          const now = clock.now();
          if (snapshotWriteErrorLoggedAtMs === null || now - snapshotWriteErrorLoggedAtMs >= 60_000) {
            snapshotWriteErrorLoggedAtMs = now;
            console.debug('vizstate snapshot write failed', error);
          }
        },
      })
    : null;

  const agentsData: { value: OrcaAgent[] } = { value: [] };
  const runsData: { value: OrcaRun[] } = { value: [] };
  const workersByRun = new Map<string, OrcaWorker[]>();
  const tasksByRun = new Map<string, OrcaTask[]>();
  const inboxByRun = new Map<string, OrcaInboxMessage[]>();
  const workerShows = new Map<string, OrcaWorkerShow>();
  const terminalsData: { value: OrcaTerminal[] } = { value: [] };
  const environmentsData: { value: OrcaEnvironment[] } = { value: [] };
  /** Last-good terminal rows per saved environment, keyed by env id. */
  const remoteTerminalsByEnv = new Map<string, OrcaTerminal[]>();
  /** Last-good `diagnostics memory` answer per saved environment, keyed by env id. */
  const remoteMemoryByEnv = new Map<string, { memory: OrcaMemory; observedAtMs: number }>();
  /** Reachability of each saved environment from the last remote poll. */
  const envHealth = new Map<string, EnvHealth>();
  const dispatchShows = new Map<string, OrcaDispatchShow>();
  const dispatchShowMisses = new Map<string, number>();
  const gitStats = new Map<string, GitStatsRaw | null>();
  const devinSessionsData: { value: DevinSessionRow[] } = { value: [] };
  const devinUsageTotals = new Map<string, DevinUsageTotal[]>();
  const devinUsageRowsById = new Map<number, DevinUsageRow>();
  const devinDialogueRowsById = new Map<number, DevinDialogueRow>();
  const bootstrappedUsageSessions = new Set<string>();
  let memoryData: OrcaMemory | null = null;
  let devinModels: ModelCatalog = new Map();
  let devinDefaultModel: string | null = null;

  let bridgeInFlight = 0;
  const bridgeQueue: Array<{
    operation: () => Promise<unknown>;
    resolve: (value: unknown) => void;
    reject: (error: unknown) => void;
  }> = [];

  function pumpBridgeQueue(): void {
    while (bridgeInFlight < 2 && bridgeQueue.length > 0) {
      const item = bridgeQueue.shift();
      if (!item) {
        return;
      }
      bridgeInFlight += 1;
      item.operation().then(item.resolve, item.reject).finally(() => {
        bridgeInFlight -= 1;
        pumpBridgeQueue();
      });
    }
  }

  function callBridge<T>(operation: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      bridgeQueue.push({ operation: operation as () => Promise<unknown>, resolve: resolve as (value: unknown) => void, reject });
      pumpBridgeQueue();
    });
  }

  function setManagedTimeout(handler: () => void, timeoutMs: number): unknown {
    if (stopped) {
      return null;
    }
    let handle: unknown = null;
    handle = timers.setTimeout(() => {
      timersInFlight.delete(handle);
      if (!stopped) {
        handler();
      }
    }, Math.max(0, timeoutMs));
    timersInFlight.add(handle);
    return handle;
  }

  function clearManagedTimeout(handle: unknown): void {
    if (handle !== null && handle !== undefined) {
      timersInFlight.delete(handle);
      timers.clearTimeout(handle);
    }
  }

  function selectedRunForScopedPolls(): string | null {
    if (pinnedRunId && runsData.value.some((run) => run.id === pinnedRunId)) {
      return pinnedRunId;
    }
    return state?.run?.id ?? runsData.value[0]?.id ?? null;
  }

  function workerRunToPoll(): string | null {
    const runs = runsData.value;
    if (runs.length === 0) {
      return null;
    }
    if (pinnedRunId && runs.some((run) => run.id === pinnedRunId)) {
      return pinnedRunId;
    }
    const selected = selectedRunForScopedPolls();
    if (selected) {
      const workers = workersByRun.get(selected);
      if (!workers || workers.some((worker) => !settledState(worker.state))) {
        return selected;
      }
    }
    const candidates = runs.slice(0, 5);
    if (candidates.length === 0) {
      return selected;
    }
    const index = workerRunRotation % candidates.length;
    workerRunRotation += 1;
    return candidates[index]?.id ?? selected;
  }

  async function pollAgents(): Promise<void> {
    const result = await callBridge(() => bridge.readSource({ source: 'agents' }));
    agentsData.value = parseSourceResult(result, parseAgentsSource, 'agents');
  }

  async function pollRuns(): Promise<void> {
    const result = await callBridge(() => bridge.readSource({ source: 'runs' }));
    runsData.value = parseSourceResult(result, parseRunsSource, 'runs');
    runsLoaded = true;
  }

  async function pollWorkers(): Promise<void> {
    const runId = workerRunToPoll();
    if (!runId) {
      return;
    }
    const result = await callBridge(() => bridge.readSource({ source: 'workers', runId }));
    workersByRun.set(runId, parseSourceResult(result, parseWorkersSource, 'workers'));
  }

  async function pollTasks(): Promise<void> {
    const runId = selectedRunForScopedPolls();
    if (!runId) {
      return;
    }
    const result = await callBridge(() => bridge.readSource({ source: 'tasks', runId }));
    tasksByRun.set(runId, parseSourceResult(result, parseTasksSource, 'tasks'));
  }

  async function pollInbox(): Promise<void> {
    const runId = selectedRunForScopedPolls();
    if (!runId) {
      return;
    }
    const result = await callBridge(() => bridge.readSource({ source: 'inbox', runId, limit: 100 }));
    inboxByRun.set(runId, parseSourceResult(result, parseInboxSource, 'inbox'));
  }

  async function pollMemory(): Promise<void> {
    const result = await callBridge(() => bridge.readSource({ source: 'memory' }));
    memoryData = parseSourceResult(result, parseMemorySource, 'memory');
    memoryObservedAtMs = memoryData.collectedAt ?? clock.now();
  }

  /* ------------------------------------------------- selected-agent shell */

  const SHELL_LIMIT = 220;
  const SHELL_CAP = 260;
  const SHELL_POLL_MS = 1_800;

  function emitShell(agentId: string, terminal: string | null, status: 'running' | 'exited' | 'unknown' | 'none' | 'error', detail: string | null, truncated = false, force = false): void {
    if (!onMessage || selectedAgentId !== agentId) {
      return;
    }
    const key = `${agentId}|${status}|${shellTail.length}|${shellTail[shellTail.length - 1] ?? ''}|${truncated}|${detail ?? ''}`;
    if (!force && key === shellEmitKey) {
      return;
    }
    shellEmitKey = key;
    onMessage({
      kind: 'shell',
      shell: {
        agentId,
        terminal,
        status,
        lines: [...shellTail],
        truncated,
        atMs: clock.now(),
        detail,
      },
    });
  }

  function scheduleShellPoll(delayMs = SHELL_POLL_MS): void {
    if (!selectedAgentId || stopped || shellTimer !== null) {
      return;
    }
    shellTimer = setManagedTimeout(() => {
      shellTimer = null;
      void pollShell();
    }, delayMs);
  }

  async function pollShell(): Promise<void> {
    const agentId = selectedAgentId;
    if (!agentId || stopped) {
      return;
    }
    const node = state?.agents.find((agent) => agent.id === agentId) ?? (state?.coordinator?.id === agentId ? state.coordinator : null);
    if (!node) {
      shellTail = [];
      emitShell(agentId, null, 'none', 'agent is not on the wheel right now');
      scheduleShellPoll();
      return;
    }
    if (!node.terminal) {
      shellTail = [];
      emitShell(agentId, null, 'none', 'this agent has no terminal');
      scheduleShellPoll();
      return;
    }
    if (shellInFlight) {
      scheduleShellPoll(400);
      return;
    }
    shellInFlight = true;
    const terminal = node.terminal;
    // Remote terminals must be read through their own environment's Orca.
    const environment = [...remoteTerminalsByEnv.entries()].find(([, rows]) => rows.some((row) => row.handle === terminal))?.[0];
    try {
      // Page forward once more while the last read was cut short — keeps the
      // tail complete without re-fetching retained output every poll.
      for (let hop = 0; hop < 3; hop++) {
        const result = await callBridge(() => bridge.readSource({ source: 'terminalRead', terminal, cursor: shellCursor, limit: SHELL_LIMIT, environment }));
        if (selectedAgentId !== agentId || stopped) {
          return;
        }
        const read = parseSourceResult(result, parseTerminalReadSource, 'terminalRead');
        if (shellCursor === null || read.nextCursor === null) {
          shellTail = read.tail.slice(-SHELL_CAP);
        } else {
          shellTail = [...shellTail, ...read.tail].slice(-SHELL_CAP);
        }
        if (read.nextCursor !== null) {
          shellCursor = read.nextCursor;
        }
        const detail = read.status === 'exited' ? 'terminal exited' : read.truncated ? 'older output no longer retained' : null;
        emitShell(agentId, terminal, read.status, detail, read.truncated);
        if (!read.limited || read.nextCursor === null || read.nextCursor === read.latestCursor) {
          break;
        }
      }
    } catch (error) {
      if (selectedAgentId === agentId) {
        emitShell(agentId, terminal, 'error', `terminal unreadable: ${errorText(error)}`);
      }
    } finally {
      shellInFlight = false;
      if (selectedAgentId === agentId) {
        scheduleShellPoll();
      }
    }
  }

  /**
   * True when the worker record names a non-local host. Such workspaces live on
   * that host's filesystem — polling local git or the local Devin database for
   * them would attribute the wrong machine's data.
   */
  function workerIsRemote(worker: OrcaWorker): boolean {
    const hosts = [
      dispatchShows.get(worker.taskId)?.hostId,
      workerShows.get(worker.dispatchId)?.host,
      worker.host,
    ];
    return hosts.some((host) => Boolean(host && host !== 'local' && host !== 'unknown'));
  }

  function collectWorktreePaths(): string[] {
    const paths = new Map<string, string>();
    for (const workers of workersByRun.values()) {
      for (const worker of workers) {
        if (workerIsRemote(worker)) {
          continue;
        }
        const path = splitWorktreePath(worker.workspace);
        if (path) {
          paths.set(normalizePathKey(path), path);
        }
      }
    }
    for (const agent of agentsData.value) {
      const path = splitWorktreePath(agent.worktreeId);
      if (path) {
        paths.set(normalizePathKey(path), path);
      }
    }
    return [...paths.values()].filter(plausibleAbsolutePath).slice(0, 20);
  }

  async function pollGit(): Promise<void> {
    const paths = collectWorktreePaths();
    let firstError: unknown = null;
    let succeeded = 0;
    for (const path of paths) {
      try {
        const result = await callBridge(() => bridge.readSource({ source: 'gitStats', worktreePath: path }));
        gitStats.set(path, parseSourceResult(result, parseGitStatsSource, 'gitStats'));
        succeeded += 1;
      } catch (error) {
        // One bad worktree (deleted, malformed, not a repo) means n/a for that
        // branch, not a git-source outage. Only a total wipeout fails the source.
        gitStats.set(path, null);
        firstError ??= error;
      }
    }
    if (firstError && paths.length > 0 && succeeded === 0) {
      throw firstError;
    }
  }

  async function pollDevinSessions(): Promise<void> {
    const sinceSec = Math.floor(clock.now() / 1000) - 7 * 24 * 60 * 60;
    devinSessionsData.value = await callBridge(() => bridge.devinSessions(sinceSec));
  }

  function mappedDevinSessions(): DevinSessionRow[] {
    const dispatchIds = new Set<string>();
    const worktreePaths: string[] = [];
    for (const workers of workersByRun.values()) {
      for (const worker of workers) {
        dispatchIds.add(worker.dispatchId);
        if (workerIsRemote(worker)) {
          continue;
        }
        const path = splitWorktreePath(worker.workspace);
        if (path) {
          worktreePaths.push(path);
        }
      }
    }
    const mapped = devinSessionsData.value.filter((session) => {
      if (session.firstUserDispatchIds.some((dispatchId) => dispatchIds.has(dispatchId))) {
        return true;
      }
      return session.firstUserDispatchIds.length === 0 && worktreePaths.some((path) => samePath(session.workingDirectory, path));
    });
    return mapped.slice(0, 25);
  }

  async function pollDevinUsage(): Promise<void> {
    if (usageCursor === null) {
      usageCursor = await callBridge(() => bridge.devinMaxRowId());
    }

    for (const session of mappedDevinSessions()) {
      if (bootstrappedUsageSessions.has(session.id)) {
        continue;
      }
      const totals = await callBridge(() => bridge.devinUsageTotals(session.id, usageCursor ?? 0));
      devinUsageTotals.set(session.id, totals);
      bootstrappedUsageSessions.add(session.id);
    }

    let after = usageCursor;
    while (after !== null) {
      const rows = await callBridge(() => bridge.devinUsageSince(after, 500));
      let highest = after;
      for (const row of rows) {
        devinUsageRowsById.set(row.rowId, row);
        highest = Math.max(highest, row.rowId);
      }
      usageCursor = Math.max(usageCursor, highest);
      if (rows.length < 500) {
        break;
      }
      after = usageCursor;
    }

    if (dialogueCursor === null) {
      // Person traffic is an activity signal, not a historical reconstruction.
      // Start at the current head and then follow row ids exactly; no invented timing.
      dialogueCursor = usageCursor;
    }
    let dialogueAfter = dialogueCursor;
    while (dialogueAfter !== null) {
      const rows = await callBridge(() => bridge.devinDialogueSince(dialogueAfter, 500));
      let highest = dialogueAfter;
      for (const row of rows) {
        devinDialogueRowsById.set(row.rowId, row);
        highest = Math.max(highest, row.rowId);
      }
      dialogueCursor = Math.max(dialogueCursor, highest);
      if (rows.length < 500) {
        break;
      }
      dialogueAfter = dialogueCursor;
    }
  }

  async function pollDevinModels(): Promise<void> {
    const result = await callBridge(() => bridge.readSource({ source: 'devinModels' }));
    const text = parseSourceResult(result, (stdout) => stdout, 'devinModels');
    devinModels = parseModelsList(text);
    devinDefaultModel = await callBridge(() => bridge.devinDefaultModel());
  }

  function nonSettledDispatches(): OrcaWorker[] {
    const runId = selectedRunForScopedPolls();
    const workers = runId ? workersByRun.get(runId) ?? [] : [...workersByRun.values()].flat();
    return workers.filter((worker) => {
      const show = workerShows.get(worker.dispatchId);
      return !settledState(show?.state ?? worker.state) && (show?.stage ?? '').toLowerCase() !== 'settled';
    }).slice(0, 15);
  }

  async function pollWorkerShows(): Promise<void> {
    // Tolerate per-dispatch failures: a dispatch that settled between the
    // worker-list and worker-show polls, or one owned by an unreachable remote
    // host, must not take down the whole worker source.
    let firstError: unknown = null;
    let attempted = 0;
    let succeeded = 0;
    for (const worker of nonSettledDispatches()) {
      attempted += 1;
      try {
        const result = await callBridge(() => bridge.readSource({ source: 'workerShow', dispatchId: worker.dispatchId }));
        workerShows.set(worker.dispatchId, parseSourceResult(result, parseWorkerShowSource, 'workerShow'));
        succeeded += 1;
      } catch (error) {
        firstError ??= error;
      }
    }
    if (attempted > 0 && succeeded === 0 && firstError) {
      throw firstError;
    }
  }

  async function pollTerminals(): Promise<void> {
    const result = await callBridge(() => bridge.readSource({ source: 'terminals' }));
    terminalsData.value = parseSourceResult(result, parseTerminalsSource, 'terminals').map((terminal) => ({
      ...terminal,
      environmentId: 'local',
      environmentName: 'local',
    }));
  }

  async function pollEnvironments(): Promise<void> {
    const result = await callBridge(() => bridge.readSource({ source: 'environments' }));
    environmentsData.value = parseSourceResult(result, parseEnvironmentsSource, 'environments');
    const liveIds = new Set(environmentsData.value.map((environment) => environment.id));
    for (const envId of [...remoteTerminalsByEnv.keys()]) {
      if (!liveIds.has(envId)) {
        remoteTerminalsByEnv.delete(envId);
      }
    }
    for (const envId of [...remoteMemoryByEnv.keys()]) {
      if (!liveIds.has(envId)) {
        remoteMemoryByEnv.delete(envId);
      }
    }
    for (const envId of [...envHealth.keys()]) {
      if (!liveIds.has(envId)) {
        envHealth.delete(envId);
      }
    }
  }

  async function pollRemoteTerminals(): Promise<void> {
    const environments = environmentsData.value;
    if (environments.length === 0) {
      return;
    }
    // Remote terminals and memory live on their host's Orca; every saved
    // environment is queried in parallel (the bridge queue bounds concurrency)
    // and unreachable ones are tolerated — last-good rows stay until the env
    // itself disappears from `environment list`, and envHealth records who
    // actually answered so the wheel can mark last-known data honestly.
    let firstError: unknown = null;
    const results = await Promise.all(
      environments.slice(0, 8).map(async (environment) => {
        let envError: unknown = null;
        let answered = false;
        try {
          const result = await callBridge(() => bridge.readSource({ source: 'terminals', environment: environment.id }));
          remoteTerminalsByEnv.set(
            environment.id,
            parseSourceResult(result, parseTerminalsSource, 'terminals').map((terminal) => ({
              ...terminal,
              environmentId: environment.id,
              environmentName: environment.name,
            })),
          );
          answered = true;
        } catch (error) {
          envError ??= error;
          firstError ??= error;
        }
        try {
          const result = await callBridge(() => bridge.readSource({ source: 'memory', environment: environment.id }));
          const memory = parseSourceResult(result, parseMemorySource, 'memory');
          remoteMemoryByEnv.set(environment.id, { memory, observedAtMs: memory.collectedAt ?? clock.now() });
          answered = true;
        } catch (error) {
          envError ??= error;
          firstError ??= error;
        }
        const previous = envHealth.get(environment.id);
        envHealth.set(environment.id, {
          reachable: answered,
          lastOkMs: answered ? clock.now() : previous?.lastOkMs ?? null,
          lastError: answered ? null : errorText(envError),
        });
        return answered;
      }),
    );
    if (!results.some(Boolean) && firstError) {
      throw firstError;
    }
  }

  async function pollDispatchShows(): Promise<void> {
    const runId = selectedRunForScopedPolls();
    const tasks = runId ? tasksByRun.get(runId) ?? [] : [];
    if (dispatchShows.size >= 40) {
      const liveTasks = new Set(tasks.map((task) => task.id));
      for (const taskId of [...dispatchShows.keys()]) {
        if (!liveTasks.has(taskId)) {
          dispatchShows.delete(taskId);
        }
      }
    }
    // Creator provenance never changes, so only fetch tasks without a record.
    let fetched = 0;
    let firstError: unknown = null;
    let succeeded = 0;
    for (const task of tasks) {
      if (dispatchShows.has(task.id) || (dispatchShowMisses.get(task.id) ?? 0) >= 3 || fetched >= 6) {
        continue;
      }
      try {
        const result = await callBridge(() => bridge.readSource({ source: 'dispatchShow', taskId: task.id }));
        dispatchShows.set(task.id, parseSourceResult(result, parseDispatchShowSource, 'dispatchShow'));
        succeeded += 1;
      } catch (error) {
        // One stale or pruned task row means no record for that task, not a
        // dispatch-show outage. Retry it a few times, then drop it quietly.
        dispatchShowMisses.set(task.id, (dispatchShowMisses.get(task.id) ?? 0) + 1);
        firstError ??= error;
      }
      fetched += 1;
      if (dispatchShows.size >= 40) {
        break;
      }
    }
    if (firstError && succeeded === 0 && dispatchShows.size === 0) {
      throw firstError;
    }
  }

  function makeRaw(): NormalizeRaw {
    return {
      agents: agentsData.value,
      runs: runsData.value,
      workersByRun,
      tasksByRun,
      inboxByRun,
      workerShows,
      terminals: terminalsData.value,
      environments: environmentsData.value,
      remoteTerminals: [...remoteTerminalsByEnv.values()].flat(),
      remoteMemory: remoteMemoryByEnv,
      envHealth,
      dispatchShows,
      memory: memoryData,
      memoryObservedAtMs,
      gitStats,
      devinSessions: devinSessionsData.value,
      devinUsageTotals,
      devinUsageRows: [...devinUsageRowsById.values()].sort((left, right) => left.rowId - right.rowId),
      devinDialogueRows: [...devinDialogueRowsById.values()].sort((left, right) => left.rowId - right.rowId),
      devinModels,
      devinDefaultModel,
      machineStatus: options.machineStatusProvider ? options.machineStatusProvider() : options.machineStatus ?? null,
    };
  }

  function emitEvents(newEvents: VizEvent[]): void {
    if (!onMessage || newEvents.length === 0) {
      return;
    }
    events.push(...newEvents);
    if (events.length > 500) {
      events.splice(0, events.length - 500);
    }
    onMessage({ kind: 'events', events: newEvents });
  }

  function emitSnapshotNow(snapshot: VizState): void {
    if (!onMessage) {
      return;
    }
    lastSnapshotAtMs = clock.now();
    pendingSnapshot = null;
    onMessage({ kind: 'snapshot', state: snapshot });
    vizStateSnapshotter?.submit(snapshot);
  }

  function scheduleSnapshot(snapshot: VizState): void {
    const now = clock.now();
    if (lastSnapshotAtMs === null || now - lastSnapshotAtMs >= 500) {
      emitSnapshotNow(snapshot);
      return;
    }
    pendingSnapshot = snapshot;
    if (snapshotTimer !== null) {
      return;
    }
    const waitMs = 500 - (now - lastSnapshotAtMs);
    snapshotTimer = setManagedTimeout(() => {
      snapshotTimer = null;
      if (pendingSnapshot) {
        emitSnapshotNow(pendingSnapshot);
      }
    }, waitMs);
  }

  function rebuildAndEmit(): void {
    if (!onMessage || !runsLoaded) {
      return;
    }
    const now = clock.now();
    const resettingBaseline = pinResetActive || pinResetFinalizeNext;
    const baseline = resettingBaseline ? null : state;
    const next = buildState(makeRaw(), baseline, now, {
      mode: options.mode,
      pinnedRunId,
      observationStartedAtMs,
      sources: statuses,
    });

    let newEvents = diffStates(baseline, next, now);
    if (pinResetActive) {
      newEvents = [];
    } else if (pinResetFinalizeNext && pinResetNoticePending) {
      const workers = next.agents.filter((node) => node.role === 'worker').length;
      const text = next.run ? `watching ${next.run.id}: ${workers} worker${workers === 1 ? '' : 's'}` : 'watching: no active run';
      newEvents = newEvents.slice(0, 1).map((event) => ({
        ...event,
        id: `watching:${next.run?.id ?? 'none'}:${now}`,
        text,
      }));
      pinResetNoticePending = false;
      pinResetFinalizeNext = false;
    } else if (pinResetFinalizeNext) {
      newEvents = [];
      pinResetFinalizeNext = false;
    }

    const changed = !state || comparableState(state) !== comparableState(next);
    state = next;
    emitEvents(newEvents);
    if (changed) {
      scheduleSnapshot(next);
    }
  }

  function errorText(error: unknown): string {
    if (error instanceof ParseError) {
      return `${error.code}: ${error.message}`;
    }
    return error instanceof Error ? error.message : String(error);
  }

  function markSuccess(poller: Poller, latencyMs: number): void {
    statuses[poller.statusSource] = {
      ok: true,
      lastOkMs: clock.now(),
      lastError: null,
      latencyMs,
    };
  }

  function markFailure(poller: Poller, latencyMs: number, error: unknown): void {
    statuses[poller.statusSource] = {
      ok: false,
      lastOkMs: statuses[poller.statusSource].lastOkMs,
      lastError: errorText(error),
      latencyMs,
    };
  }

  function retryDelay(poller: Poller): number {
    return Math.min(30_000, poller.currentIntervalMs * 2 ** poller.failures);
  }

  const pollers: Poller[] = [];

  function schedulePoller(poller: Poller, delayMs: number): void {
    setManagedTimeout(() => {
      void executePoller(poller);
    }, delayMs);
  }

  function executePoller(poller: Poller): Promise<void> {
    if (stopped) {
      return Promise.resolve();
    }
    if (poller.runningPromise) {
      return poller.runningPromise;
    }

    let promise: Promise<void> = Promise.resolve();
    promise = (async () => {
      poller.running = true;
      const startMs = clock.now();
      let failed = false;
      try {
        await poller.run();
        poller.failures = 0;
        const latencyMs = clock.now() - startMs;
        if (poller.key === 'memory') {
          poller.currentIntervalMs = latencyMs > 1500 ? Math.min(15_000, poller.currentIntervalMs * 2) : poller.baseIntervalMs;
        }
        markSuccess(poller, latencyMs);
      } catch (error) {
        failed = true;
        poller.failures += 1;
        markFailure(poller, clock.now() - startMs, error);
      } finally {
        poller.running = false;
        if (poller.runningPromise === promise) {
          poller.runningPromise = null;
        }
        if (!stopped) {
          const elapsedMs = clock.now() - startMs;
          schedulePoller(poller, failed ? retryDelay(poller) : Math.max(0, poller.currentIntervalMs - elapsedMs));
        }
        rebuildAndEmit();
      }
    })();
    poller.runningPromise = promise;
    return promise;
  }

  function addPoller(key: string, statusSource: SourceName, intervalMs: number, immediate: boolean, run: () => Promise<void>): void {
    pollers.push({
      key,
      statusSource,
      baseIntervalMs: intervalMs,
      currentIntervalMs: intervalMs,
      failures: 0,
      running: false,
      runningPromise: null,
      immediate,
      run,
    });
  }

  addPoller('runs', 'runs', 10_000, true, pollRuns);
  addPoller('agents', 'agents', 2_500, true, pollAgents);
  addPoller('workers', 'workers', 2_500, false, pollWorkers);
  addPoller('inbox', 'inbox', 3_000, false, pollInbox);
  addPoller('tasks', 'tasks', 5_000, false, pollTasks);
  addPoller('memory', 'memory', 5_000, false, pollMemory);
  if (capabilities.git) {
    addPoller('git', 'git', 10_000, false, pollGit);
  }
  if (capabilities.devin) {
    addPoller('devinSessions', 'devin', 15_000, false, pollDevinSessions);
    addPoller('devinUsage', 'devin', 5_000, false, pollDevinUsage);
    addPoller('devinModels', 'devin', 30 * 60_000, true, pollDevinModels);
  }
  addPoller('workerShow', 'workers', 5_000, false, pollWorkerShows);
  addPoller('terminals', 'terminals', 5_000, false, pollTerminals);
  addPoller('environments', 'environments', 30_000, true, pollEnvironments);
  addPoller('remoteTerminals', 'remoteTerminals', 10_000, false, pollRemoteTerminals);
  addPoller('dispatchShow', 'dispatches', 10_000, false, pollDispatchShows);

  return {
    mode: options.mode,
    start(callback: (msg: StreamMessage) => void): void {
      if (started) {
        return;
      }
      started = true;
      stopped = false;
      observationStartedAtMs = clock.now();
      onMessage = callback;
      callback({ kind: 'hello', version: CONTRACT_VERSION, mode: options.mode, atMs: clock.now() });
      pollers.forEach((poller, index) => {
        const jitter = Math.floor(random() * (poller.immediate ? 120 : 220));
        const delay = poller.immediate ? jitter : 250 + index * 140 + jitter;
        schedulePoller(poller, delay);
      });
    },
    stop(): void {
      stopped = true;
      for (const handle of [...timersInFlight]) {
        clearManagedTimeout(handle);
      }
      timersInFlight.clear();
      snapshotTimer = null;
      pendingSnapshot = null;
      shellTimer = null;
      shellTail = [];
      shellCursor = null;
      shellEmitKey = '';
      vizStateSnapshotter?.stop();
    },
    setSelectedAgent(agentId: string | null): void {
      if (agentId === selectedAgentId) {
        return;
      }
      selectedAgentId = agentId;
      shellCursor = null;
      shellTail = [];
      shellEmitKey = '';
      if (shellTimer !== null) {
        clearManagedTimeout(shellTimer);
        shellTimer = null;
      }
      if (agentId && started) {
        void pollShell();
      }
    },
    setPinnedRun(runId: string | null): void {
      pinnedRunId = runId;
      pinGeneration += 1;
      const generation = pinGeneration;
      pinResetActive = true;
      pinResetNoticePending = true;
      pinResetFinalizeNext = false;
      rebuildAndEmit();
      const refreshes = ['workers', 'tasks', 'inbox'].map((key) => pollers.find((item) => item.key === key)).filter((poller): poller is Poller => Boolean(poller)).map((poller) => executePoller(poller));
      void Promise.all(refreshes).then(() => {
        if (stopped || generation !== pinGeneration) {
          return;
        }
        pinResetActive = false;
        pinResetFinalizeNext = true;
        rebuildAndEmit();
      });
    },
  };
}
