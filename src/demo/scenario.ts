import agentFixture from '../../fixtures/orca-agent-list.json';
import inboxFixture from '../../fixtures/orca-inbox.json';
import memoryFixture from '../../fixtures/orca-diagnostics-memory.json';
import runFixture from '../../fixtures/orca-run-list.json';
import taskFixture from '../../fixtures/orca-task-list.json';
import workerFixture from '../../fixtures/orca-worker-list.json';
import type { DevinSessionRow, DevinUsageRow, GitStatsRaw } from '../shared/contract';
import {
  parseAgentsSource,
  parseInboxSource,
  parseMemorySource,
  parseRunsSource,
  parseTasksSource,
  parseWorkersSource,
  type OrcaAgent,
  type OrcaDispatchShow,
  type OrcaInboxMessage,
  type OrcaMemory,
  type OrcaTask,
  type OrcaTerminal,
  type OrcaWorker,
  type OrcaWorkerShow,
} from '../collector/parse';

export const DEMO_LOOP_MS = 90_000;

const fixtureAgents = parseAgentsSource(agentFixture);
const fixtureInbox = parseInboxSource(inboxFixture);
const fixtureMemory = parseMemorySource(memoryFixture);
const fixtureRuns = parseRunsSource(runFixture);
const fixtureTasks = parseTasksSource(taskFixture);
const fixtureWorkers = parseWorkersSource(workerFixture);

export interface DemoWorkerSpec {
  dispatchId: string;
  taskId: string;
  title: string;
  terminal: string;
  workspace: string;
  worktreeName: string;
  repo: string;
  modelId: string;
  modelName: string;
  introMs: number;
  completeAtMs: number | null;
  failAtMs: number | null;
  waitingFromMs?: number;
  waitingToMs?: number;
  stuckStarting?: boolean;
}

export interface ScenarioTime {
  totalMs: number;
  loopMs: number;
  cycle: number;
}

function terminal(index: number): string {
  return `term_00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`;
}

function fixtureWorker(index: number) {
  return fixtureWorkers[index] ?? fixtureWorkers[0];
}

function fixtureTaskTitle(taskId: string, fallback: string): string {
  return fixtureTasks.find((task) => task.id === taskId)?.title ?? fallback;
}

function workspacePath(name: string): string {
  const base = fixtureWorker(0)?.workspace ?? '7955e474-050c-4862-a22c-5f46dd4e425b::C:/Users/tomy/orca/workspaces/project-portfolio/portfolio-editorial';
  const root = base.slice(base.indexOf('::') + 2).replace(/\\/g, '/').split('/').slice(0, -1).join('/');
  const repoId = base.slice(0, base.indexOf('::'));
  return `${repoId}::${root}/${name}`;
}

function spec(index: number, workerIndex: number, name: string, modelId: string, modelName: string, introMs: number, completeAtMs: number | null, failAtMs: number | null, extra: Partial<DemoWorkerSpec> = {}): DemoWorkerSpec {
  const sourceWorker = fixtureWorker(workerIndex) ?? { dispatchId: `ctx_${workerIndex.toString(16).padStart(12, '0')}`, taskId: `task_${workerIndex.toString(16).padStart(12, '0')}` };
  return {
    dispatchId: sourceWorker.dispatchId,
    taskId: sourceWorker.taskId,
    title: fixtureTaskTitle(sourceWorker.taskId, name),
    terminal: terminal(index + 1),
    workspace: workspacePath(`demo-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`),
    worktreeName: name,
    repo: 'project-portfolio',
    modelId,
    modelName,
    introMs,
    completeAtMs,
    failAtMs,
    ...extra,
  };
}

export const DEMO_RUN = fixtureRuns[0] ?? { id: 'run_91248c7282ea', objective: 'Portfolio direction B: Instrument' };

export const DEMO_WORKERS: DemoWorkerSpec[] = [
  spec(0, 4, 'Research', 'swe-2-1-max', 'SWE-2.1 Max', 0, 35_000, null),
  spec(1, 6, 'Editorial', 'claude-sonnet-5-5-high', 'Claude Sonnet 5.5 High', 2_000, 48_000, null),
  spec(2, 7, 'Instrument', 'claude-opus-5-5-high', 'Claude Opus 5.5 High', 4_000, 61_000, null, { waitingFromMs: 19_000, waitingToMs: 24_500 }),
  spec(3, 0, 'Review', 'gpt-6-sol', 'GPT-6 Sol', 6_000, null, 55_000),
  spec(4, 1, 'Polish', 'claude-sonnet-5-5-high', 'Claude Sonnet 5.5 High', 8_000, 72_000, null),
  spec(5, 2, 'Accessibility', 'swe-2-1-max', 'SWE-2.1 Max', 10_000, null, null),
  spec(6, 3, 'Performance', 'gpt-6-sol', 'GPT-6 Sol', 12_000, null, null),
  spec(7, 5, 'Stuck lane', 'claude-opus-5-5-high', 'Claude Opus 5.5 High', 14_000, null, null, { stuckStarting: true }),
];

export const DEMO_MODELS_TEXT = `Devin models

  swe-2-1-max                     SWE-2.1 Max  [262144 context, Free]
  claude-sonnet-5-5-high          Claude Sonnet 5.5 High  [1M context, $3 / 1M Input · $0.3 / 1M Cached input · $15 / 1M Output]
  claude-opus-5-5-high            Claude Opus 5.5 High  [1M context, $4 / 1M Input · $0.2 / 1M Cached input · $20 / 1M Output]
  gpt-6-sol                       GPT-6 Sol  [512k context, $2 / 1M Input · $0.2 / 1M Cached input · $8 / 1M Output]
  aliases: swe
`;

export function scenarioTime(nowMs: number, startMs: number, loopMs = DEMO_LOOP_MS): ScenarioTime {
  const totalMs = Math.max(0, nowMs - startMs);
  return {
    totalMs,
    loopMs: totalMs % loopMs,
    cycle: Math.floor(totalMs / loopMs),
  };
}

export function introducedWorkers(elapsedMs: number): DemoWorkerSpec[] {
  return DEMO_WORKERS.filter((worker) => elapsedMs >= worker.introMs);
}

export function workerStateAt(worker: DemoWorkerSpec, elapsedMs: number): string {
  if (worker.stuckStarting) {
    return 'starting';
  }
  if (worker.failAtMs !== null && elapsedMs >= worker.failAtMs) {
    return 'failed';
  }
  if (worker.completeAtMs !== null && elapsedMs >= worker.completeAtMs) {
    return 'succeeded';
  }
  if (worker.waitingFromMs !== undefined && worker.waitingToMs !== undefined && elapsedMs >= worker.waitingFromMs && elapsedMs < worker.waitingToMs) {
    return 'waiting';
  }
  return elapsedMs - worker.introMs < 1_500 ? 'starting' : 'working';
}

function workerLiveness(worker: DemoWorkerSpec, state: string): string {
  if (worker.stuckStarting) {
    return 'verified';
  }
  return state === 'succeeded' || state === 'failed' ? 'unverifiable' : 'verified';
}

export function workersAt(elapsedMs: number): OrcaWorker[] {
  return introducedWorkers(elapsedMs).map((worker) => {
    const state = workerStateAt(worker, elapsedMs);
    return {
      dispatchId: worker.dispatchId,
      taskId: worker.taskId,
      state,
      agent: 'devin',
      outcome: state === 'succeeded' ? 'succeeded' : state === 'failed' ? 'failed' : null,
      coordinatedFrom: 'local',
      liveness: workerLiveness(worker, state),
      terminal: worker.terminal,
      terminalState: state === 'succeeded' || state === 'failed' ? 'retained' : 'running',
      workspace: worker.workspace,
      host: 'local',
      attention: state === 'failed' ? ['failed'] : [],
    };
  });
}

export function tasksAt(elapsedMs: number): OrcaTask[] {
  return introducedWorkers(elapsedMs).map((worker) => {
    const state = workerStateAt(worker, elapsedMs);
    return {
      id: worker.taskId,
      title: worker.title,
      status: state === 'failed' ? 'failed' : state === 'succeeded' ? 'completed' : state === 'starting' ? 'open' : 'in_progress',
      dispatchId: worker.dispatchId,
      assignee: null,
    };
  });
}

export function workerShowAt(dispatchId: string, elapsedMs: number): OrcaWorkerShow | null {
  const worker = DEMO_WORKERS.find((item) => item.dispatchId === dispatchId);
  if (!worker || elapsedMs < worker.introMs) {
    return null;
  }
  const state = workerStateAt(worker, elapsedMs);
  const waiting = worker.waitingFromMs !== undefined && worker.waitingToMs !== undefined && elapsedMs >= worker.waitingFromMs && elapsedMs < worker.waitingToMs;
  return {
    dispatchId: worker.dispatchId,
    taskId: worker.taskId,
    runId: DEMO_RUN.id,
    followUpOf: null,
    state,
    stage: worker.stuckStarting || state === 'starting' ? 'awaiting_agent' : state === 'succeeded' || state === 'failed' ? 'settled' : 'working',
    activity: state === 'working' ? 'working' : state === 'starting' ? 'awaiting_agent' : 'idle',
    lastActivity: null,
    liveness: workerLiveness(worker, state),
    terminal: worker.terminal,
    terminalState: state === 'succeeded' || state === 'failed' ? 'retained' : 'running',
    workspace: worker.workspace,
    coordinatedFrom: 'local',
    attention: state === 'failed' ? ['failed'] : [],
    waitingOnHuman: waiting ? 'yes' : 'no',
    agentWait: waiting ? { kind: 'question' } : null,
    agent: 'devin',
    model: 'swe-2-1-max',
    host: 'local',
    agentIdentity: 'devin',
    paneKey: `demo:${worker.dispatchId}`,
    assigneeHandle: worker.terminal,
    processIncarnation: `${worker.workspace}@@1:inc_1`,
    note: null,
    lastReport: null,
    progress: null,
  };
}

interface DemoSatelliteSpec {
  handle: string;
  agentIdentity: string;
  project: string;
  worktree: string;
  title: string;
  /** Loop ms when the satellite appears; 0 means always live. */
  introMs: number;
  /** Output cadence: recently active reads as working, quiet reads as idle. */
  quiet: boolean;
}

/** Agents on this machine that the demo run does not own — the satellite ring. */
const DEMO_SATELLITES: DemoSatelliteSpec[] = [
  { handle: 'term_sat_000001', agentIdentity: 'claude', project: 'rshunter', worktree: 'rshunter', title: 'RSHunter map pass', introMs: 0, quiet: false },
  { handle: 'term_sat_000002', agentIdentity: 'devin', project: 'rshunter', worktree: 'rshunter', title: 'RSHunter devin follow-up', introMs: 12_000, quiet: true },
  { handle: 'term_sat_000003', agentIdentity: 'codex', project: 'portfolio-site', worktree: 'portfolio-site', title: 'Codex on the portfolio site', introMs: 0, quiet: true },
  { handle: 'term_sat_000004', agentIdentity: 'devin', project: 'hell-bass', worktree: 'hell-bass', title: 'Bass patch notes', introMs: 40_000, quiet: false },
];

/** The paired host the demo advertises — `environment list` returns exactly this. */
export const DEMO_ENVIRONMENT = { id: 'env-downstairs', name: 'downstairs' };

/** Agents running on the paired host; the env's own `terminal list` reports them. */
const DEMO_REMOTE_SATELLITES: DemoSatelliteSpec[] = [
  { handle: 'term_rsat_000001', agentIdentity: 'claude', project: 'attic-mirror', worktree: 'attic-mirror', title: 'Attic index', introMs: 6_000, quiet: false },
  { handle: 'term_rsat_000002', agentIdentity: 'devin', project: 'nightly-backup', worktree: 'nightly-backup', title: 'Backup sweep', introMs: 18_000, quiet: true },
  { handle: 'term_rsat_000003', agentIdentity: 'codex', project: 'sensor-lab', worktree: 'sensor-lab', title: 'Sensor replay', introMs: 0, quiet: false },
];

function remoteWorktreePath(sat: DemoSatelliteSpec): string {
  return `D:/agents/${sat.project}`;
}

/** `terminal list --environment <id>` — the paired host's own pane inventory. */
export function remoteTerminalsAt(elapsedMs: number, nowMs: number): OrcaTerminal[] {
  return DEMO_REMOTE_SATELLITES.filter((sat) => elapsedMs >= sat.introMs).map((sat, index) => {
    const worktreePath = remoteWorktreePath(sat);
    return {
      handle: sat.handle,
      agentIdentity: sat.agentIdentity,
      worktreeId: `rsat_${index}::${worktreePath}`,
      worktreePath,
      title: sat.title,
      branch: 'refs/heads/main',
      connected: true,
      executionHostId: DEMO_ENVIRONMENT.id,
      lastOutputAt: sat.quiet ? nowMs - 300_000 : nowMs - 4_000,
      ptyId: `rsat_${index}::${worktreePath}@@1`,
      incarnationId: 'inc_1',
      paneKey: `demo-rsat-${index + 1}:${sat.handle}`,
      environmentId: null,
      environmentName: null,
    };
  });
}

/** `diagnostics memory --environment <id>` — the paired host's own RAM picture. */
export function remoteMemoryAt(elapsedMs: number, nowMs: number): OrcaMemory {
  const total = 17_179_869_184; // 16 GB
  const percent = Math.max(28, Math.min(88, 49 + Math.sin((elapsedMs / DEMO_LOOP_MS) * Math.PI * 2 + 1.3) * 11));
  const used = Math.round((total * percent) / 100);
  return {
    host: {
      totalMemory: total,
      freeMemory: total - used,
      availableMemory: total - used,
      usedMemory: used,
      memoryUsagePercent: percent,
    },
    app: {
      memory: Math.round(820_000_000 + Math.sin(elapsedMs / 11_000) * 40_000_000),
      cpu: 3.1,
    },
    worktrees: DEMO_REMOTE_SATELLITES.filter((sat) => elapsedMs >= sat.introMs).map((sat, index) => {
      const worktreePath = remoteWorktreePath(sat);
      const memory = Math.round(380_000_000 + index * 54_000_000 + (elapsedMs % 24_000) * 2_400);
      return {
        worktreeId: `rsat_${index}::${worktreePath}`,
        worktreeName: sat.worktree,
        repoId: `rsat_${index}`,
        repoName: sat.project,
        cpu: 0.5 + (index % 3) * 0.4,
        memory,
        privateMemory: Math.round(memory * 1.06),
        sessions: [
          {
            sessionId: `demo-rsession-${index + 1}`,
            paneKey: `demo-rsat-${index + 1}:${sat.handle}`,
            pid: 31_000 + index,
            cpu: 0.5 + (index % 3) * 0.4,
            memory,
            privateMemory: Math.round(memory * 1.06),
          },
        ],
      };
    }),
    collectedAt: nowMs,
  };
}

export function terminalsAt(elapsedMs: number, nowMs: number): OrcaTerminal[] {
  const runTerminals: OrcaTerminal[] = introducedWorkers(elapsedMs).map((worker) => {
    const state = workerStateAt(worker, elapsedMs);
    return {
      handle: worker.terminal,
      agentIdentity: 'devin',
      worktreeId: worker.workspace,
      worktreePath: worker.workspace.slice(worker.workspace.indexOf('::') + 2) || null,
      title: worker.title,
      branch: 'refs/heads/demo',
      connected: state !== 'succeeded' && state !== 'failed',
      executionHostId: 'local',
      lastOutputAt: state === 'working' ? nowMs - 2_000 : nowMs - 60_000,
      ptyId: `${worker.workspace}@@1`,
      incarnationId: 'inc_1',
      paneKey: `demo:${worker.dispatchId}`,
      environmentId: 'local',
      environmentName: 'local',
    };
  });
  const satellites: OrcaTerminal[] = DEMO_SATELLITES.filter((sat) => elapsedMs >= sat.introMs).map((sat, index) => {
    const worktreePath = `C:/Users/tomy/orca/projects/${sat.project}`;
    return {
      handle: sat.handle,
      agentIdentity: sat.agentIdentity,
      worktreeId: `sat_${index}::${worktreePath}`,
      worktreePath,
      title: sat.title,
      branch: 'refs/heads/main',
      connected: true,
      executionHostId: 'local',
      lastOutputAt: sat.quiet ? nowMs - 300_000 : nowMs - 4_000,
      ptyId: `sat_${index}::${worktreePath}@@1`,
      incarnationId: 'inc_1',
      paneKey: `demo-sat-${index + 1}:${sat.handle}`,
      environmentId: 'local',
      environmentName: 'local',
    };
  });
  return [...runTerminals, ...satellites];
}

export function dispatchShowAt(taskId: string, elapsedMs: number): OrcaDispatchShow | null {
  const worker = DEMO_WORKERS.find((item) => item.taskId === taskId);
  if (!worker || elapsedMs < worker.introMs) {
    return null;
  }
  const state = workerStateAt(worker, elapsedMs);
  return {
    id: worker.dispatchId,
    runId: DEMO_RUN.id,
    taskId: worker.taskId,
    status: state === 'starting' ? 'dispatched' : state === 'working' || state === 'waiting' ? 'running' : state,
    assigneeHandle: worker.terminal,
    assigneeOrcaSessionId: null,
    assigneePaneKey: null,
    creatorHandle: 'peer:peerconv_demo',
    creatorOrcaSessionId: null,
    creatorPaneKey: null,
    depth: 1,
    hostScope: 'local',
    hostId: 'local',
    processIncarnation: `${worker.workspace}@@1:inc_1`,
  };
}

function messageId(index: number): string {
  return `msg_${index.toString(16).padStart(12, '0')}`;
}

function fixtureBody(index: number): string {
  return fixtureInbox[index]?.body ?? 'Demo update from the scripted Orca run.';
}

interface DemoMessageSpec {
  atMs: number;
  type: string;
  from: string;
  to: string;
  subject: string;
  body: string;
  handled: boolean | ((elapsedMs: number) => boolean);
}

const RESEARCH = DEMO_WORKERS[0] as DemoWorkerSpec;
const EDITORIAL = DEMO_WORKERS[1] as DemoWorkerSpec;
const INSTRUMENT = DEMO_WORKERS[2] as DemoWorkerSpec;
const REVIEW = DEMO_WORKERS[3] as DemoWorkerSpec;
const POLISH = DEMO_WORKERS[4] as DemoWorkerSpec;
const STUCK = DEMO_WORKERS[7] as DemoWorkerSpec;

const MESSAGE_SCRIPT: DemoMessageSpec[] = [
  { atMs: 500, type: 'brief', from: `run:${DEMO_RUN.id}`, to: `dispatch:${RESEARCH.dispatchId}`, subject: 'Brief: gather portfolio research', body: fixtureBody(19), handled: true },
  { atMs: 2_500, type: 'brief', from: `run:${DEMO_RUN.id}`, to: `dispatch:${EDITORIAL.dispatchId}`, subject: 'Brief: build the Editorial lane', body: fixtureBody(20), handled: true },
  { atMs: 9_000, type: 'status', from: RESEARCH.terminal, to: `run:${DEMO_RUN.id}`, subject: 'Research notes are taking shape', body: fixtureBody(18), handled: true },
  { atMs: 15_000, type: 'status', from: `run:${DEMO_RUN.id}`, to: `dispatch:${STUCK.dispatchId}`, subject: 'Kickoff note for the stuck lane', body: 'Please start the final support lane and report when the first screenshot is ready.', handled: false },
  { atMs: 20_000, type: 'question', from: INSTRUMENT.terminal, to: `run:${DEMO_RUN.id}`, subject: 'Keep the orbit hero monochrome?', body: 'Should the Instrument direction keep the orbit hero monochrome, or should I introduce the blue accent from the research file?', handled: (elapsedMs) => elapsedMs >= 24_000 },
  { atMs: 24_000, type: 'reply', from: `run:${DEMO_RUN.id}`, to: `dispatch:${INSTRUMENT.dispatchId}`, subject: 'Re: Keep the orbit hero monochrome?', body: 'Keep it monochrome for this pass. The accent is reserved for the final polish lane.', handled: true },
  { atMs: 31_000, type: 'status', from: POLISH.terminal, to: `run:${DEMO_RUN.id}`, subject: 'Polish lane found two contrast issues', body: fixtureBody(14), handled: true },
  { atMs: 35_500, type: 'worker_done', from: RESEARCH.terminal, to: `run:${DEMO_RUN.id}`, subject: 'Research complete: references and direction files', body: fixtureBody(16), handled: true },
  { atMs: 48_500, type: 'worker_done', from: EDITORIAL.terminal, to: `run:${DEMO_RUN.id}`, subject: 'Editorial lane pushed: type-led portfolio', body: fixtureBody(5), handled: true },
  { atMs: 55_500, type: 'worker_done', from: REVIEW.terminal, to: `run:${DEMO_RUN.id}`, subject: 'Review lane failed: visual regression check crashed', body: 'The review lane could not finish because the screenshot comparison process exited before writing its report.', handled: true },
  { atMs: 56_000, type: 'escalation', from: REVIEW.terminal, to: `run:${DEMO_RUN.id}`, subject: 'Blocked: visual regression check crashed', body: 'The review worker stopped after the comparison runner crashed.', handled: true },
  { atMs: 61_500, type: 'worker_done', from: INSTRUMENT.terminal, to: `run:${DEMO_RUN.id}`, subject: 'Instrument lane pushed: monochrome render', body: fixtureBody(6), handled: true },
  { atMs: 72_500, type: 'worker_done', from: POLISH.terminal, to: `run:${DEMO_RUN.id}`, subject: 'Polish lane pushed: contrast and hero fixes', body: fixtureBody(0), handled: true },
];

export function messagesAt(elapsedMs: number): OrcaInboxMessage[] {
  return MESSAGE_SCRIPT.filter((message) => elapsedMs >= message.atMs)
    .map((message, scriptIndex) => ({ message, scriptIndex }))
    .sort((left, right) => right.message.atMs - left.message.atMs)
    .map(({ message, scriptIndex }) => ({
      id: messageId(scriptIndex + 1),
      type: message.type,
      from: message.from,
      to: message.to,
      subject: message.subject,
      handled: typeof message.handled === 'function' ? message.handled(elapsedMs) : message.handled,
      body: message.body,
      priority: message.type === 'escalation' ? 'high' : null,
      payload: message.type === 'worker_done'
        ? {
            taskId: DEMO_WORKERS.find((worker) => worker.terminal === message.from)?.taskId,
            dispatchId: DEMO_WORKERS.find((worker) => worker.terminal === message.from)?.dispatchId,
          }
        : null,
    }));
}

export function agentsAt(elapsedMs: number, nowMs: number): OrcaAgent[] {
  const template = fixtureAgents[0];
  return introducedWorkers(elapsedMs).map((worker, index) => {
    const state = workerStateAt(worker, elapsedMs);
    const liveState = state === 'waiting' ? 'waiting' : state === 'succeeded' || state === 'failed' ? 'done' : 'working';
    return {
      orcaSessionId: null,
      kind: template?.kind ?? 'terminal',
      agent: 'devin',
      state: liveState,
      worktreeId: worker.workspace,
      workspace: worker.worktreeName,
      repo: worker.repo,
      hostId: 'local',
      paneKey: `demo-${index + 1}:${worker.terminal}`,
      title: `${worker.worktreeName} (${worker.modelName})`,
      lastAssistantMessage: state === 'working' ? `Working on ${worker.title}.` : null,
      updatedAt: nowMs,
    };
  });
}

export function memoryAt(elapsedMs: number, nowMs: number): OrcaMemory {
  const hostTemplate = fixtureMemory.host;
  const total = hostTemplate.totalMemory ?? 17_077_026_816;
  const active = introducedWorkers(elapsedMs).filter((worker) => !['succeeded', 'failed'].includes(workerStateAt(worker, elapsedMs))).length;
  const percent = Math.max(31, Math.min(91, 54 + Math.sin((elapsedMs / DEMO_LOOP_MS) * Math.PI * 2) * 9 + active * 1.7));
  const used = Math.round((total * percent) / 100);
  const free = total - used;
  const activeWorkers = introducedWorkers(elapsedMs);
  return {
    host: {
      totalMemory: total,
      freeMemory: free,
      availableMemory: free,
      usedMemory: used,
      memoryUsagePercent: percent,
    },
    app: {
      memory: Math.round(1_150_000_000 + activeWorkers.length * 42_000_000 + Math.sin(elapsedMs / 9_000) * 35_000_000),
      cpu: 2.5 + activeWorkers.length * 0.4,
    },
    worktrees: activeWorkers.map((worker, index) => {
      const memory = Math.round(310_000_000 + index * 37_000_000 + (elapsedMs % 20_000) * 3_000);
      return {
        worktreeId: worker.workspace,
        worktreeName: worker.worktreeName,
        repoId: worker.workspace.split('::')[0] ?? null,
        repoName: worker.repo,
        cpu: 0.4 + (index % 4) * 0.3,
        memory,
        privateMemory: Math.round(memory * 1.08),
        sessions: [
          {
            sessionId: `demo-session-${index + 1}`,
            paneKey: `demo-${index + 1}:${worker.terminal}`,
            pid: 20_000 + index,
            cpu: 0.4 + (index % 4) * 0.3,
            memory,
            privateMemory: Math.round(memory * 1.08),
          },
        ],
      };
    }),
    collectedAt: nowMs,
  };
}

const SHELL_BEATS = [
  'git status --short',
  'npm test -- --run',
  'rg --files | wc -l',
  'npm run typecheck',
  'git diff --stat',
  'orca status',
  'npx vite build',
];

export interface DemoTerminalRead {
  handle: string;
  status: 'running' | 'exited' | 'unknown';
  tail: string[];
  truncated: boolean;
  limited: boolean;
  oldestCursor: string;
  nextCursor: string | null;
  latestCursor: string;
  returnedLineCount: number;
  source: 'stream';
}

function shellLinesAt(workerIndex: number, elapsedMs: number): string[] {
  const worker = DEMO_WORKERS[workerIndex];
  if (!worker || elapsedMs < worker.introMs) {
    return [];
  }
  const age = elapsedMs - worker.introMs;
  const state = workerStateAt(worker, elapsedMs);
  const lines: string[] = [
    `$ orca agent start --task "${worker.title}"`,
    `worktree ${worker.worktreeName} ready on ${worker.repo}`,
    `$ devin --model ${worker.modelId}`,
    'Reading the brief…',
  ];
  // Steady work beats: one command+output pair roughly every 6s of agent time.
  const beats = Math.min(240, Math.floor(Math.max(0, age - 4_000) / 6_000));
  for (let i = 0; i < beats; i++) {
    const cmd = SHELL_BEATS[(i + workerIndex) % SHELL_BEATS.length]!;
    lines.push(`$ ${cmd}`);
    if (cmd.startsWith('rg')) {
      lines.push('187');
    } else if (cmd.startsWith('npm test')) {
      lines.push(`  ${34 + ((i * 7 + workerIndex) % 12)} tests passed`);
    } else if (cmd.startsWith('npm run typecheck') || cmd.startsWith('npx vite')) {
      lines.push('  clean');
    } else if (cmd.startsWith('git')) {
      lines.push(` ${1 + ((i + workerIndex) % 4)} files changed`);
    } else {
      lines.push(`  ok ${((i * 13 + workerIndex * 5) % 90) / 10}ms`);
    }
  }
  if (state === 'waiting') {
    lines.push('── question sent to coordinator, waiting ──');
  }
  if (state === 'succeeded') {
    lines.push('── worker_done reported, terminal retained ──');
  } else if (state === 'failed') {
    lines.push('── task failed, terminal retained ──');
  }
  return lines;
}

export function terminalReadAt(terminal: string, cursor: number | null, limit: number, elapsedMs: number): DemoTerminalRead | null {
  const remoteIndex = DEMO_REMOTE_SATELLITES.findIndex((sat) => sat.handle === terminal);
  if (remoteIndex >= 0) {
    const sat = DEMO_REMOTE_SATELLITES[remoteIndex]!;
    const beats = Math.min(60, Math.floor(Math.max(0, elapsedMs - sat.introMs) / 9_000));
    const lines: string[] = [`$ orca agent start on ${DEMO_ENVIRONMENT.name}`, `worktree ${sat.worktree} ready`, 'Reading the brief…'];
    for (let i = 0; i < beats; i++) {
      lines.push(`$ ${SHELL_BEATS[(i + remoteIndex) % SHELL_BEATS.length]}`);
      lines.push('  ok');
    }
    const newest = lines.length;
    const start = cursor === null ? Math.max(0, newest - limit) : Math.min(Math.max(0, cursor), newest);
    const end = Math.min(newest, start + limit);
    return {
      handle: terminal,
      status: 'running',
      tail: lines.slice(start, end),
      truncated: start > 0,
      limited: end < newest,
      oldestCursor: `${start}`,
      nextCursor: end < newest ? `${end}` : null,
      latestCursor: `${newest}`,
      returnedLineCount: end - start,
      source: 'stream',
    };
  }
  const workerIndex = DEMO_WORKERS.findIndex((worker) => worker.terminal === terminal);
  if (workerIndex < 0 || elapsedMs < DEMO_WORKERS[workerIndex]!.introMs) {
    return {
      handle: terminal,
      status: 'unknown',
      tail: [],
      truncated: false,
      limited: false,
      oldestCursor: '0',
      nextCursor: '0',
      latestCursor: '0',
      returnedLineCount: 0,
      source: 'stream',
    };
  }
  const worker = DEMO_WORKERS[workerIndex]!;
  const state = workerStateAt(worker, elapsedMs);
  const lines = shellLinesAt(workerIndex, elapsedMs);
  const newest = lines.length;
  const start = cursor === null ? Math.max(0, newest - limit) : Math.min(Math.max(0, cursor), newest);
  const end = Math.min(newest, start + limit);
  const tail = lines.slice(start, end);
  return {
    handle: terminal,
    status: state === 'succeeded' || state === 'failed' ? 'exited' : 'running',
    tail,
    truncated: false,
    limited: end < newest,
    oldestCursor: String(start),
    nextCursor: String(end),
    latestCursor: String(newest),
    returnedLineCount: tail.length,
    source: 'stream',
  };
}

function hexCommit(workerIndex: number, commitNumber: number): string {
  const seed = `${workerIndex.toString(16)}${commitNumber.toString(16)}abcdef`.replace(/[^0-9a-f]/g, '');
  return (seed + '0123456789abcdef0123456789abcdef01234567').slice(0, 40);
}

export function gitStatsAt(worktreePath: string, elapsedMs: number, nowMs: number): GitStatsRaw {
  const workerIndex = DEMO_WORKERS.findIndex((worker) => worker.workspace.split('::').slice(1).join('::') === worktreePath || worker.workspace === worktreePath);
  const worker = DEMO_WORKERS[workerIndex] ?? DEMO_WORKERS[0] as DemoWorkerSpec;
  const activeIndex = workerIndex >= 0 ? workerIndex : 0;
  const age = Math.max(0, elapsedMs - worker.introMs);
  const commits = age < 8_000 ? 0 : Math.min(4, 1 + Math.floor((age - 8_000) / 19_000));
  const insertions = commits * (48 + activeIndex * 9) + Math.floor(age / 3_000);
  const deletions = commits * (11 + activeIndex * 3) + Math.floor(age / 7_000);
  const files = commits * (3 + (activeIndex % 3)) + (commits > 0 ? 1 : 0);
  const latestAtSec = Math.floor((nowMs - Math.max(1_000, age % 19_000)) / 1000);
  const logLines = Array.from({ length: Math.max(1, commits) }, (_, index) => {
    const commitNumber = commits - index;
    const hash = hexCommit(activeIndex + 1, commitNumber);
    const subject = commitNumber > 0 ? `demo ${worker.worktreeName} iteration ${commitNumber}` : `start ${worker.worktreeName}`;
    return `${hash}\x1f${subject}\x1f${latestAtSec - index * 900}`;
  }).join('\n');
  return {
    branch: `demo/${worker.worktreeName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
    mergeBase: 'main',
    shortstatCommitted: commits > 0 ? `${files} files changed, ${insertions} insertions(+), ${deletions} deletions(-)` : '',
    shortstatWorking: age > 4_000 && workerStateAt(worker, elapsedMs) === 'working' ? '1 file changed, 7 insertions(+), 2 deletions(-)' : '',
    commitCount: commits,
    log: logLines,
  };
}

export function devinSessionsAt(elapsedMs: number, nowMs: number): DevinSessionRow[] {
  const nowSec = Math.floor(nowMs / 1000);
  const rows = introducedWorkers(elapsedMs).map((worker) => ({
    id: `devin-demo-${worker.dispatchId.slice(4)}`,
    workingDirectory: worker.workspace.split('::').slice(1).join('::'),
    model: worker.modelId,
    title: worker.title,
    createdAtSec: nowSec - Math.floor((elapsedMs - worker.introMs) / 1000),
    lastActivityAtSec: nowSec,
    firstUserDispatchIds: [worker.dispatchId],
  }));
  rows.unshift({
    id: 'devin-demo-coordinator',
    workingDirectory: RESEARCH.workspace.split('::').slice(1).join('::'),
    model: 'swe-2-1-max',
    title: 'Demo coordinator',
    createdAtSec: nowSec - Math.floor(elapsedMs / 1000),
    lastActivityAtSec: nowSec,
    firstUserDispatchIds: [],
  });
  return rows;
}

const TOOL_ROTATION = [
  ['exec', 'read', 'edit'],
  ['grep', 'read', 'write'],
  ['exec', 'get_output'],
  ['web_search', 'webfetch'],
  ['edit', 'write', 'exec'],
];

export function usageRowsAt(time: ScenarioTime): DevinUsageRow[] {
  const rows: DevinUsageRow[] = [];
  for (const [workerIndex, worker] of DEMO_WORKERS.entries()) {
    if (time.loopMs < worker.introMs) {
      continue;
    }
    const activeUntil = worker.failAtMs ?? worker.completeAtMs ?? Math.min(DEMO_LOOP_MS, worker.introMs + 70_000);
    const endMs = Math.min(time.loopMs, activeUntil);
    for (let atMs = worker.introMs + 5_000; atMs <= endMs; atMs += 5_000) {
      const sequence = Math.floor(atMs / 5_000);
      const rowId = time.cycle * 10_000 + sequence;
      const tools = TOOL_ROTATION[(sequence + workerIndex) % TOOL_ROTATION.length] ?? ['exec'];
      rows.push({
        rowId,
        sessionId: `devin-demo-${worker.dispatchId.slice(4)}`,
        createdAtSec: Math.floor(atMs / 1000),
        model: worker.modelId,
        input: 900 + workerIndex * 70 + (sequence % 5) * 120,
        output: 260 + workerIndex * 25 + (sequence % 4) * 80,
        cacheRead: 2_400 + workerIndex * 180 + (sequence % 3) * 500,
        cacheWrite: 300 + (sequence % 4) * 120,
        toolNames: [...tools],
      });
    }
  }
  return rows.sort((left, right) => left.rowId - right.rowId);
}
