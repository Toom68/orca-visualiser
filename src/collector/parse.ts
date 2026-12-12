import type { GitStatsRaw, SourceResult } from '../shared/contract';

export class ParseError extends Error {
  readonly code: string;
  readonly source: string | null;

  constructor(code: string, message: string, source: string | null = null) {
    super(message);
    this.name = 'ParseError';
    this.code = code;
    this.source = source;
  }
}

export interface OrcaAgent {
  orcaSessionId: string | null;
  kind: string | null;
  agent: string;
  state: string;
  worktreeId: string | null;
  workspace: string | null;
  repo: string | null;
  hostId: string;
  paneKey: string | null;
  title: string | null;
  lastAssistantMessage: string | null;
  updatedAt: number | null;
}

export interface OrcaRun {
  id: string;
  objective: string;
}

export interface OrcaWorker {
  dispatchId: string;
  taskId: string;
  state: string;
  liveness: string | null;
  /** Agent kind Orca recorded at launch (e.g. `devin`); absent on older hosts. */
  agent: string | null;
  outcome: string | null;
  terminal: string | null;
  terminalState: string | null;
  workspace: string | null;
  host: string;
  /** Machine hosting the coordinator, e.g. `PEECEE`; absent on older hosts. */
  coordinatedFrom: string | null;
  attention: string[];
}

export interface OrcaTask {
  id: string;
  status: string;
  title: string;
  dispatchId: string | null;
  assignee: string | null;
}

export interface OrcaInboxMessage {
  id: string;
  type: string;
  from: string;
  to: string;
  subject: string;
  handled: boolean;
  body: string;
  priority: string | null;
  payload: {
    taskId?: string;
    dispatchId?: string;
  } | null;
}

export interface OrcaWorkerShow {
  dispatchId: string;
  taskId: string | null;
  runId: string | null;
  followUpOf: string | null;
  state: string | null;
  stage: string | null;
  liveness: string | null;
  /** Current observed activity (e.g. `working`); the honest liveness signal. */
  activity: string | null;
  lastActivity: string | null;
  terminal: string | null;
  terminalState: string | null;
  workspace: string | null;
  coordinatedFrom: string | null;
  attention: string[];
  waitingOnHuman: string | null;
  /** `observation.agentWait` — proof the worker is parked on a human prompt. */
  agentWait: unknown;
  /**
   * Agent kind recorded at dispatch time: `worker-show --full`'s
   * `projection.provider.id`, falling back to the launch record's effective
   * agent. Null in every concise view seen so far — identity there only ever
   * reaches us via the terminal link.
   */
  agent: string | null;
  /** Model recorded at launch (`projection.provider.model` / launch record). */
  model: string | null;
  /** Host the dispatch ran on: `projection.host.id`, dispatch `host_scope`, or the concise `server`. */
  host: string | null;
  /** `terminal.agentIdentity` inside the --full record. */
  agentIdentity: string | null;
  /** `tabId:leafId` of the agent terminal (dispatch `assignee_pane_key`). */
  paneKey: string | null;
  /** Dispatch `assignee_handle` — the terminal the task was handed to. */
  assigneeHandle: string | null;
  /** Dispatch `process_incarnation` — `worktreeId@@pty:incarnationId` of the agent terminal. */
  processIncarnation: string | null;
  /** Passive progress note (newer concise views). */
  note: string | null;
  /** Last report summary (newer concise views). */
  lastReport: string | null;
  progress: unknown;
}

export interface OrcaTerminal {
  handle: string;
  /** Agent kind Orca detected for the pane (e.g. `devin`); null when undetected. */
  agentIdentity: string | null;
  worktreeId: string | null;
  worktreePath: string | null;
  /** `refs/heads/...` of the checkout backing this terminal. */
  branch: string | null;
  title: string | null;
  connected: boolean;
  executionHostId: string | null;
  lastOutputAt: number | null;
  /** `worktreeId@@seq` — matches dispatch `process_incarnation`'s left side. */
  ptyId: string | null;
  /** Matches dispatch `process_incarnation`'s right side. */
  incarnationId: string | null;
  /** `tabId:leafId` — the same pane key `agent list` and dispatch `assignee_pane_key` carry. */
  paneKey: string | null;
  /** Environment whose `terminal list` produced this row; null/'local' for local rows. Set by the collector, not the parser. */
  environmentId: string | null;
  environmentName: string | null;
}

export interface OrcaEnvironment {
  id: string;
  name: string;
}

export interface OrcaDispatchShow {
  id: string;
  runId: string | null;
  taskId: string | null;
  status: string | null;
  assigneeHandle: string | null;
  assigneeOrcaSessionId: string | null;
  assigneePaneKey: string | null;
  creatorHandle: string | null;
  creatorOrcaSessionId: string | null;
  creatorPaneKey: string | null;
  depth: number | null;
  hostScope: string | null;
  /** hostScope's `hostId` decoded (`local`, or a paired environment id). */
  hostId: string | null;
  /** `worktreeId@@pty:incarnationId` of the assignee terminal. */
  processIncarnation: string | null;
}

export interface MemorySession {
  sessionId: string | null;
  paneKey: string | null;
  pid: number | null;
  cpu: number | null;
  memory: number | null;
  privateMemory: number | null;
}

export interface MemoryWorktree {
  worktreeId: string;
  worktreeName: string | null;
  repoId: string | null;
  repoName: string | null;
  cpu: number | null;
  memory: number | null;
  privateMemory: number | null;
  sessions: MemorySession[];
}

export interface OrcaTerminalRead {
  handle: string;
  /** running | exited | unknown — anything else lands on 'unknown'. */
  status: 'running' | 'exited' | 'unknown';
  tail: string[];
  truncated: boolean;
  limited: boolean;
  /** Line cursors are decimal strings in Orca's JSON; null when unpaged. */
  oldestCursor: number | null;
  nextCursor: number | null;
  latestCursor: number | null;
  /** stream | screen | screen-unavailable, when the host reports it. */
  sourceKind: string | null;
}

export interface OrcaMemory {
  host: {
    totalMemory: number | null;
    freeMemory: number | null;
    availableMemory: number | null;
    usedMemory: number | null;
    memoryUsagePercent: number | null;
  };
  app: {
    memory: number | null;
    cpu: number | null;
  } | null;
  worktrees: MemoryWorktree[];
  collectedAt: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function nullableText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function objectArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

function parseJson(input: unknown, source: string): unknown {
  if (typeof input !== 'string') {
    return input;
  }
  try {
    return JSON.parse(input) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ParseError('invalid_json', `invalid JSON for ${source}: ${detail}`, source);
  }
}

export function envelopeResult(input: unknown, source: string): unknown {
  const value = parseJson(input, source);
  if (!isRecord(value)) {
    throw new ParseError('invalid_envelope', `expected an Orca envelope for ${source}`, source);
  }

  if ('ok' in value) {
    if (value.ok === true && 'result' in value) {
      return value.result;
    }
    if (value.ok === false) {
      const error = isRecord(value.error) ? value.error : {};
      const code = text(error.code, 'orca_error');
      const message = text(error.message, `Orca source ${source} failed`);
      throw new ParseError(code, message, source);
    }
  }

  if ('result' in value) {
    return value.result;
  }

  throw new ParseError('invalid_envelope', `expected an Orca envelope for ${source}`, source);
}

function resultRecord(input: unknown, source: string): Record<string, unknown> {
  const result = envelopeResult(input, source);
  if (!isRecord(result)) {
    throw new ParseError('invalid_result', `expected an object result for ${source}`, source);
  }
  return result;
}

export function parseSourceResult<T>(sourceResult: SourceResult, parser: (stdout: string) => T, source: string): T {
  if (!sourceResult.ok || (sourceResult.exitCode !== null && sourceResult.exitCode !== 0)) {
    throw new ParseError('source_error', sourceResult.error ?? `source ${source} failed`, source);
  }
  return parser(sourceResult.stdout);
}

export function parseAgentsSource(input: unknown): OrcaAgent[] {
  const result = resultRecord(input, 'agents');
  return objectArray(result.agents).map((agent) => ({
    orcaSessionId: nullableText(agent.orcaSessionId),
    kind: nullableText(agent.kind),
    agent: text(agent.agent, 'unknown'),
    state: text(agent.state, 'unknown'),
    worktreeId: nullableText(agent.worktreeId),
    workspace: nullableText(agent.workspace),
    repo: nullableText(agent.repo),
    hostId: text(agent.hostId, 'unknown'),
    paneKey: nullableText(agent.paneKey),
    title: nullableText(agent.title),
    lastAssistantMessage: nullableText(agent.lastAssistantMessage),
    updatedAt: numberOrNull(agent.updatedAt),
  }));
}

export function parseRunsSource(input: unknown): OrcaRun[] {
  const result = resultRecord(input, 'runs');
  return objectArray(result.runs)
    .map((run) => ({ id: text(run.id), objective: text(run.objective) }))
    .filter((run) => run.id.length > 0);
}

export function parseWorkersSource(input: unknown): OrcaWorker[] {
  const result = resultRecord(input, 'workers');
  return objectArray(result.workers)
    .map((worker) => ({
      dispatchId: text(worker.dispatchId),
      taskId: text(worker.taskId),
      state: text(worker.state, 'unknown'),
      liveness: nullableText(worker.liveness),
      agent: nullableText(worker.agent),
      outcome: nullableText(worker.outcome),
      terminal: nullableText(worker.terminal),
      terminalState: nullableText(worker.terminalState),
      workspace: nullableText(worker.workspace),
      // Newer worker rows name the host `server` or `environment` instead of `host`.
      host: text(worker.host) || nullableText(worker.server) || nullableText(worker.environment) || 'unknown',
      coordinatedFrom: nullableText(worker.coordinatedFrom),
      attention: stringArray(worker.attention),
    }))
    .filter((worker) => worker.dispatchId.length > 0 && worker.taskId.length > 0);
}

export function parseTasksSource(input: unknown): OrcaTask[] {
  const result = resultRecord(input, 'tasks');
  return objectArray(result.tasks)
    .map((task) => ({
      id: text(task.id),
      status: text(task.status, 'unknown'),
      title: text(task.title),
      dispatchId: nullableText(task.dispatchId),
      assignee: nullableText(task.assignee),
    }))
    .filter((task) => task.id.length > 0);
}

export function parseInboxSource(input: unknown): OrcaInboxMessage[] {
  const result = resultRecord(input, 'inbox');
  return objectArray(result.messages)
    .map((message) => {
      const payload = isRecord(message.payload)
        ? {
            ...(typeof message.payload.taskId === 'string' ? { taskId: message.payload.taskId } : {}),
            ...(typeof message.payload.dispatchId === 'string' ? { dispatchId: message.payload.dispatchId } : {}),
          }
        : null;
      return {
        id: text(message.id),
        type: text(message.type, 'status'),
        from: text(message.from),
        to: text(message.to),
        subject: text(message.subject),
        handled: booleanOr(message.handled, false),
        body: text(message.body),
        priority: nullableText(message.priority),
        payload,
      };
    })
    .filter((message) => message.id.length > 0);
}

function nestedRecord(record: Record<string, unknown> | null, key: string): Record<string, unknown> | null {
  const value = record?.[key];
  return isRecord(value) ? value : null;
}

/** host_scope arrives as a JSON-encoded string on this build, an object on others. */
function hostScopeHostId(value: unknown): string | null {
  let scope: unknown = value;
  if (typeof scope === 'string') {
    try {
      scope = JSON.parse(scope);
    } catch {
      return null;
    }
  }
  if (!isRecord(scope)) {
    return null;
  }
  return nullableText(scope.hostId ?? scope.host_id);
}

/**
 * `worker-show` is asked for with `--full`, which nests the complete record
 * (`dispatch`, `worker`, `projection`, `terminal`, `observation`); concise
 * output — flat on this build, further reduced on newer ones — fills only the
 * top-level reads. Every field therefore prefers the flat key and falls back
 * into the nested records.
 */
export function parseWorkerShowSource(input: unknown): OrcaWorkerShow {
  const result = resultRecord(input, 'workerShow');
  const observation = nestedRecord(result, 'observation');
  const dispatch = nestedRecord(result, 'dispatch');
  const worker = nestedRecord(result, 'worker');
  const projection = nestedRecord(result, 'projection');
  const terminalRow = nestedRecord(result, 'terminal');
  const terminalResource = nestedRecord(result, 'terminalResource');
  const startOptions = nestedRecord(worker, 'startOptions');
  const launch = nestedRecord(startOptions, 'launch');
  const launchEffective = nestedRecord(launch, 'effective');
  const provider = nestedRecord(projection, 'provider');
  const projectionHost = nestedRecord(projection, 'host');
  const projectionWorkspace = nestedRecord(projection, 'workspace');
  const projectionStage = nestedRecord(projection, 'stage');
  const projectionLiveness = nestedRecord(projection, 'liveness');
  const projectionAttention = nestedRecord(projection, 'attention');

  const tabId = nullableText(terminalRow?.tabId);
  const leafId = nullableText(terminalRow?.leafId);
  const paneKey =
    nullableText(dispatch?.assigneePaneKey ?? dispatch?.assignee_pane_key) ??
    (tabId && leafId ? `${tabId}:${leafId}` : null);

  return {
    dispatchId: text(result.dispatchId) || text(dispatch?.id),
    taskId: nullableText(result.taskId) ?? nullableText(dispatch?.taskId ?? dispatch?.task_id),
    runId: nullableText(result.runId) ?? nullableText(dispatch?.runId ?? dispatch?.run_id),
    followUpOf: nullableText(result.followUpOf) ?? nullableText(dispatch?.followUpOf ?? dispatch?.follow_up_of_dispatch_id),
    state: nullableText(result.state) ?? nullableText(worker?.state) ?? nullableText(projectionStage?.worker),
    stage: nullableText(result.stage) ?? nullableText(worker?.stage) ?? nullableText(projectionStage?.detail),
    liveness: nullableText(result.liveness) ?? nullableText(projectionLiveness?.verdict),
    activity: nullableText(result.activity) ?? nullableText(projectionStage?.activity),
    lastActivity: nullableText(result.lastActivity),
    terminal:
      nullableText(result.terminal) ??
      nullableText(worker?.agentTerminalHandle) ??
      nullableText(terminalResource?.terminalHandle) ??
      nullableText(terminalRow?.handle) ??
      nullableText(dispatch?.assigneeHandle ?? dispatch?.assignee_handle),
    terminalState: nullableText(result.terminalState) ?? nullableText(terminalResource?.releaseState ?? terminalResource?.terminalState),
    workspace:
      nullableText(result.workspace) ??
      nullableText(worker?.worktreeId) ??
      nullableText(terminalRow?.worktreeId) ??
      nullableText(projectionWorkspace?.id),
    coordinatedFrom: nullableText(result.coordinatedFrom),
    attention: stringArray(result.attention ?? projectionAttention?.categories),
    waitingOnHuman: nullableText(result.waitingOnHuman),
    agentWait: observation?.agentWait ?? terminalRow?.agentWait ?? null,
    agent: nullableText(provider?.id) ?? nullableText(launchEffective?.agent) ?? nullableText(startOptions?.agent) ?? nullableText(result.agent),
    model: nullableText(provider?.model) ?? nullableText(launchEffective?.model) ?? nullableText(result.model),
    host:
      nullableText(projectionHost?.id) ??
      hostScopeHostId(dispatch?.host_scope ?? dispatch?.hostScope) ??
      nullableText(result.server) ??
      nullableText(result.host),
    agentIdentity: nullableText(terminalRow?.agentIdentity) ?? nullableText(result.agentIdentity),
    paneKey,
    assigneeHandle: nullableText(dispatch?.assigneeHandle ?? dispatch?.assignee_handle),
    processIncarnation:
      nullableText(dispatch?.processIncarnation ?? dispatch?.process_incarnation) ??
      nullableText(terminalResource?.endpointIncarnation),
    note: nullableText(result.note),
    lastReport: nullableText(result.lastReport),
    progress: result.progress,
  };
}

export function parseTerminalsSource(input: unknown): OrcaTerminal[] {
  const result = resultRecord(input, 'terminals');
  return objectArray(result.terminals)
    .map((terminal) => {
      const tabId = nullableText(terminal.tabId);
      const leafId = nullableText(terminal.leafId);
      return {
        handle: text(terminal.handle),
        agentIdentity: nullableText(terminal.agentIdentity),
        worktreeId: nullableText(terminal.worktreeId),
        worktreePath: nullableText(terminal.worktreePath),
        branch: nullableText(terminal.branch),
        title: nullableText(terminal.title),
        connected: booleanOr(terminal.connected, true),
        executionHostId: nullableText(terminal.executionHostId),
        lastOutputAt: numberOrNull(terminal.lastOutputAt),
        ptyId: nullableText(terminal.ptyId),
        incarnationId: nullableText(terminal.incarnationId),
        paneKey: tabId && leafId ? `${tabId}:${leafId}` : null,
        environmentId: null,
        environmentName: null,
      };
    })
    .filter((terminal) => terminal.handle.length > 0);
}

/** `environment list` — saved paired Orca servers this machine can query. */
export function parseEnvironmentsSource(input: unknown): OrcaEnvironment[] {
  const result = resultRecord(input, 'environments');
  return objectArray(result.environments)
    .map((environment) => {
      const id = text(environment.id) || text(environment.name);
      const name = text(environment.name) || id;
      return { id, name };
    })
    .filter((environment) => environment.id.length > 0);
}

/** `dispatch-show` returns a snake_case record, unlike the camelCase list verbs. */
export function parseDispatchShowSource(input: unknown): OrcaDispatchShow {
  const result = resultRecord(input, 'dispatchShow');
  const dispatch = isRecord(result.dispatch) ? result.dispatch : result;
  return {
    id: text(dispatch.id),
    runId: nullableText(dispatch.run_id ?? dispatch.runId),
    taskId: nullableText(dispatch.task_id ?? dispatch.taskId),
    status: nullableText(dispatch.status),
    assigneeHandle: nullableText(dispatch.assignee_handle ?? dispatch.assigneeHandle),
    assigneeOrcaSessionId: nullableText(dispatch.assignee_orca_session_id ?? dispatch.assigneeOrcaSessionId),
    assigneePaneKey: nullableText(dispatch.assignee_pane_key ?? dispatch.assigneePaneKey),
    creatorHandle: nullableText(dispatch.creator_handle ?? dispatch.creatorHandle),
    creatorOrcaSessionId: nullableText(dispatch.creator_orca_session_id ?? dispatch.creatorOrcaSessionId),
    creatorPaneKey: nullableText(dispatch.creator_pane_key ?? dispatch.creatorPaneKey),
    depth: numberOrNull(dispatch.depth),
    hostScope: typeof dispatch.host_scope === 'string' ? dispatch.host_scope : isRecord(dispatch.hostScope) ? JSON.stringify(dispatch.hostScope) : nullableText(dispatch.hostScope ?? dispatch.host_scope),
    hostId: hostScopeHostId(dispatch.host_scope ?? dispatch.hostScope),
    processIncarnation: nullableText(dispatch.process_incarnation ?? dispatch.processIncarnation),
  };
}

/**
 * Orca session ids for managed agents are `<kind>_<uuid>` (e.g.
 * `devin_f165ff89_…`, `codex_319ab4fe_…`); plain uuids carry no kind.
 */
export function agentKindFromSessionId(sessionId: string | null | undefined): string | null {
  const match = /^([a-z][a-z0-9]*)_[0-9a-f]{8}[_-]/.exec(sessionId ?? '');
  return match?.[1] ?? null;
}

export function parseMemorySource(input: unknown): OrcaMemory {
  const result = resultRecord(input, 'memory');
  const host: Record<string, unknown> = isRecord(result.host) ? result.host : {};
  const app: Record<string, unknown> | null = isRecord(result.app) ? result.app : null;
  return {
    host: {
      totalMemory: numberOrNull(host.totalMemory),
      freeMemory: numberOrNull(host.freeMemory),
      availableMemory: numberOrNull(host.availableMemory),
      usedMemory: numberOrNull(host.usedMemory),
      memoryUsagePercent: numberOrNull(host.memoryUsagePercent),
    },
    app: app
      ? {
          memory: numberOrNull(app.memory),
          cpu: numberOrNull(app.cpu),
        }
      : null,
    worktrees: objectArray(result.worktrees).map((worktree) => ({
      worktreeId: text(worktree.worktreeId),
      worktreeName: nullableText(worktree.worktreeName),
      repoId: nullableText(worktree.repoId),
      repoName: nullableText(worktree.repoName),
      cpu: numberOrNull(worktree.cpu),
      memory: numberOrNull(worktree.memory),
      privateMemory: numberOrNull(worktree.privateMemory),
      sessions: objectArray(worktree.sessions).map((session) => ({
        sessionId: nullableText(session.sessionId),
        paneKey: nullableText(session.paneKey),
        pid: numberOrNull(session.pid),
        cpu: numberOrNull(session.cpu),
        memory: numberOrNull(session.memory),
        privateMemory: numberOrNull(session.privateMemory),
      })),
    })).filter((worktree) => worktree.worktreeId.length > 0),
    collectedAt: numberOrNull(result.collectedAt),
  };
}

function cursorOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number.parseInt(value, 10);
  return null;
}

export function parseTerminalReadSource(input: unknown): OrcaTerminalRead {
  const result = resultRecord(input, 'terminalRead');
  const term = isRecord(result.terminal) ? result.terminal : {};
  const statusText = text(term.status, 'unknown');
  const status = statusText === 'running' || statusText === 'exited' ? statusText : 'unknown';
  const rawTail = term.tail;
  const tail = Array.isArray(rawTail) ? rawTail.map((line) => text(line)) : typeof rawTail === 'string' ? rawTail.split('\n') : [];
  return {
    handle: text(term.handle),
    status,
    tail,
    truncated: booleanOr(term.truncated, false),
    limited: booleanOr(term.limited, false),
    oldestCursor: cursorOrNull(term.oldestCursor),
    nextCursor: cursorOrNull(term.nextCursor),
    latestCursor: cursorOrNull(term.latestCursor),
    sourceKind: nullableText(term.source),
  };
}

export function parseGitStatsSource(input: unknown): GitStatsRaw {
  const parsed = parseJson(input, 'gitStats');
  const value = isRecord(parsed) && 'ok' in parsed ? envelopeResult(parsed, 'gitStats') : parsed;
  if (!isRecord(value)) {
    throw new ParseError('invalid_result', 'expected a git stats object', 'gitStats');
  }
  return {
    branch: text(value.branch),
    mergeBase: nullableText(value.mergeBase),
    shortstatCommitted: text(value.shortstatCommitted),
    shortstatWorking: text(value.shortstatWorking),
    commitCount: numberOrNull(value.commitCount),
    log: text(value.log),
  };
}
