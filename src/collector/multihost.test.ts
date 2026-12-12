import { describe, expect, it } from 'vitest';

import { buildState, type EnvHealth, type NormalizeRaw } from './normalize';
import type { OrcaMemory, OrcaTerminal, OrcaWorker } from './parse';

const GB = 1024 ** 3;
const NOW = 1_700_000_000_000;
const ENV = { id: 'env-downstairs', name: 'downstairs' };

function memory(usedBytes: number, totalBytes: number, collectedAt: number, worktrees: OrcaMemory['worktrees'] = []): OrcaMemory {
  return {
    host: {
      totalMemory: totalBytes,
      freeMemory: totalBytes - usedBytes,
      availableMemory: totalBytes - usedBytes,
      usedMemory: usedBytes,
      memoryUsagePercent: (usedBytes / totalBytes) * 100,
    },
    app: { memory: 0.8 * GB, cpu: 2.4 },
    worktrees,
    collectedAt,
  };
}

const REMOTE_WORKTREE = 'rsat_0::D:/agents/attic-mirror';
const REMOTE_PATH = 'D:/agents/attic-mirror';
const REMOTE_PANE = 'rsat-tab-1:rsat-leaf-1';

function remoteMemory(usedBytes: number, collectedAt: number): OrcaMemory {
  return memory(usedBytes, 16 * GB, collectedAt, [
    {
      worktreeId: REMOTE_WORKTREE,
      worktreeName: 'attic-mirror',
      repoId: 'rsat_0',
      repoName: 'attic-mirror',
      cpu: 1.2,
      memory: 0.6 * GB,
      privateMemory: 0.65 * GB,
      sessions: [
        {
          sessionId: 'rsession_1',
          paneKey: REMOTE_PANE,
          pid: 31000,
          cpu: 1.2,
          memory: 0.5 * GB,
          privateMemory: 0.52 * GB,
        },
      ],
    },
  ]);
}

function remoteTerminal(overrides: Partial<OrcaTerminal> = {}): OrcaTerminal {
  return {
    handle: 'term_rsat_1',
    agentIdentity: 'claude',
    worktreeId: REMOTE_WORKTREE,
    worktreePath: REMOTE_PATH,
    title: 'Attic index',
    branch: 'refs/heads/main',
    connected: true,
    executionHostId: ENV.id,
    lastOutputAt: NOW - 4_000,
    ptyId: `${REMOTE_WORKTREE}@@1`,
    incarnationId: 'inc_1',
    paneKey: REMOTE_PANE,
    environmentId: ENV.id,
    environmentName: ENV.name,
    ...overrides,
  };
}

function raw(overrides: Partial<NormalizeRaw> = {}): NormalizeRaw {
  return {
    agents: [],
    runs: [],
    workersByRun: {},
    tasksByRun: {},
    inboxByRun: {},
    terminals: [],
    environments: [ENV],
    remoteTerminals: [],
    remoteMemory: new Map(),
    envHealth: new Map<string, EnvHealth>([[ENV.id, { reachable: true, lastOkMs: NOW, lastError: null }]]),
    memory: memory(12 * GB, 32 * GB, NOW),
    memoryObservedAtMs: NOW,
    devinSessions: [],
    devinUsageTotals: {},
    devinUsageRows: [],
    devinModels: new Map(),
    ...overrides,
  };
}

function remoteWorker(): OrcaWorker {
  return {
    dispatchId: 'ctx_r1',
    taskId: 'task_r1',
    state: 'working',
    liveness: 'live',
    agent: 'devin',
    outcome: null,
    terminal: 'term_rsat_1',
    terminalState: 'running',
    workspace: REMOTE_WORKTREE,
    host: 'downstairs',
    coordinatedFrom: null,
    attention: [],
  };
}

describe('multi-host normalize', () => {
  it('attributes remote satellites to their host and reads that host\'s memory for them', () => {
    const state = buildState(
      raw({
        remoteTerminals: [remoteTerminal()],
        remoteMemory: new Map([[ENV.id, { memory: remoteMemory(9 * GB, NOW), observedAtMs: NOW }]]),
      }),
      null,
      NOW,
      { mode: 'live' },
    );

    const sat = state.agents.find((node) => node.id === 't:term_rsat_1');
    expect(sat).toBeTruthy();
    expect(sat?.hostId).toBe(ENV.id);
    expect(sat?.host).toBe('downstairs');
    // Session pane memory comes from the remote host's diagnostics, not local.
    expect(sat?.memoryBytes).toBe(0.5 * GB);
    // Remote sessions/git are not readable from here — honest nulls, not local guesses.
    expect(sat?.spendUsd).toBeNull();
    expect(sat?.tokens).toBeNull();

    const host = state.hosts.find((h) => h.id === ENV.id);
    expect(host).toBeTruthy();
    expect(host?.state).toBe('live');
    expect(host?.ram?.totalBytes).toBe(16 * GB);
    expect(host?.ram?.freeBytes).toBe(7 * GB);
    expect(state.hosts[0]?.id).toBe('local');
  });

  it('accumulates a per-host RAM series alongside the local one', () => {
    const first = buildState(
      raw({
        remoteMemory: new Map([[ENV.id, { memory: remoteMemory(9 * GB, NOW), observedAtMs: NOW }]]),
      }),
      null,
      NOW,
      { mode: 'live' },
    );
    const second = buildState(
      raw({
        memory: memory(13 * GB, 32 * GB, NOW + 5_000),
        memoryObservedAtMs: NOW + 5_000,
        remoteMemory: new Map([[ENV.id, { memory: remoteMemory(10 * GB, NOW + 5_000), observedAtMs: NOW + 5_000 }]]),
      }),
      first,
      NOW + 5_000,
      { mode: 'live' },
    );

    const remote = second.hosts.find((h) => h.id === ENV.id);
    expect(remote?.series).toHaveLength(2);
    expect(remote?.series[1]?.usedBytes).toBe(10 * GB);
    expect(remote?.series[1]?.totalBytes).toBe(16 * GB);
    const local = second.hosts.find((h) => h.id === 'local');
    expect(local?.series).toHaveLength(2);
    expect(local?.series[1]?.usedBytes).toBe(13 * GB);
    expect(second.ramSeries).toHaveLength(2);
  });

  it('marks a never-answering env unreachable and a dropped one stale', () => {
    const unreachable = buildState(
      raw({
        envHealth: new Map([[ENV.id, { reachable: false, lastOkMs: null, lastError: 'connection refused' }]]),
      }),
      null,
      NOW,
      { mode: 'live' },
    );
    const dead = unreachable.hosts.find((h) => h.id === ENV.id);
    expect(dead?.state).toBe('unreachable');
    expect(dead?.ram).toBeNull();
    expect(dead?.series).toEqual([]);
    expect(dead?.detail).toBe('connection refused');

    const dropped = buildState(
      raw({
        envHealth: new Map([[ENV.id, { reachable: false, lastOkMs: NOW - 30_000, lastError: 'timeout' }]]),
        remoteTerminals: [remoteTerminal()],
        remoteMemory: new Map([[ENV.id, { memory: remoteMemory(9 * GB, NOW - 30_000), observedAtMs: NOW - 30_000 }]]),
      }),
      null,
      NOW,
      { mode: 'live' },
    );
    const stale = dropped.hosts.find((h) => h.id === ENV.id);
    // Last-known data stays visible but marked stale — never faked as live.
    expect(stale?.state).toBe('stale');
    expect(stale?.lastOkMs).toBe(NOW - 30_000);
    expect(stale?.ram?.totalBytes).toBe(16 * GB);
    expect(stale?.detail).toBe('timeout');
  });

  it('adds an unreachable lane for a host id no paired env claims', () => {
    const state = buildState(
      raw({
        remoteTerminals: [remoteTerminal({ environmentId: 'env-ghost', environmentName: 'ghost' })],
      }),
      null,
      NOW,
      { mode: 'live' },
    );
    const sat = state.agents.find((node) => node.id === 't:term_rsat_1');
    expect(sat?.hostId).toBe('env-ghost');
    const ghost = state.hosts.find((h) => h.id === 'env-ghost');
    expect(ghost).toBeTruthy();
    expect(ghost?.state).toBe('unreachable');
    expect(ghost?.ram).toBeNull();
    expect(ghost?.detail).toBe('not a paired environment on this machine');
  });

  it('keeps remote workers free of local spend, git and memory attribution', () => {
    const state = buildState(
      raw({
        runs: [{ id: 'run_r', objective: 'remote work' }],
        workersByRun: { run_r: [remoteWorker()] },
        tasksByRun: { run_r: [{ id: 'task_r1', status: 'active', title: 'Remote task', dispatchId: 'ctx_r1', assignee: 'term_rsat_1' }] },
        remoteTerminals: [remoteTerminal()],
        remoteMemory: new Map([[ENV.id, { memory: remoteMemory(9 * GB, NOW), observedAtMs: NOW }]]),
        // A same-named LOCAL worktree exists in local diagnostics: the remote
        // worker must not borrow it.
        memory: memory(12 * GB, 32 * GB, NOW, [
          {
            worktreeId: 'local_0::C:/agents/attic-mirror',
            worktreeName: 'attic-mirror',
            repoId: 'local_0',
            repoName: 'attic-mirror',
            cpu: 9,
            memory: 7 * GB,
            privateMemory: 7.1 * GB,
            sessions: [],
          },
        ]),
      }),
      null,
      NOW,
      { mode: 'live' },
    );

    const worker = state.agents.find((node) => node.role === 'worker');
    expect(worker).toBeTruthy();
    expect(worker?.hostId).toBe(ENV.id);
    expect(worker?.host).toBe('downstairs');
    expect(worker?.spendUsd).toBeNull();
    expect(worker?.tokens).toBeNull();
    expect(worker?.tools).toBeNull();
    // Pane-level attribution wins: the remote session's 0.5 GB, read from the
    // remote host's diagnostics — not the same-named local worktree's 7 GB.
    expect(worker?.memoryBytes).toBe(0.5 * GB);
  });

  it('holds the previous stall verdict while its host is not live', () => {
    // First: host live, worker stalled (starting with no terminal output).
    const stalledRaw = raw({
      runs: [{ id: 'run_r', objective: 'remote work' }],
      workersByRun: { run_r: [{ ...remoteWorker(), state: 'dispatched', terminal: null }] },
      tasksByRun: { run_r: [{ id: 'task_r1', status: 'active', title: 'Remote task', dispatchId: 'ctx_r1', assignee: null }] },
      remoteTerminals: [],
      remoteMemory: new Map([[ENV.id, { memory: remoteMemory(9 * GB, NOW), observedAtMs: NOW }]]),
      workerShows: {
        ctx_r1: {
          dispatchId: 'ctx_r1',
          taskId: 'task_r1',
          runId: 'run_r',
          followUpOf: null,
          state: 'starting',
          stage: 'starting',
          liveness: 'live',
          activity: 'starting',
          lastActivity: null,
          terminal: null,
          terminalState: null,
          workspace: REMOTE_WORKTREE,
          coordinatedFrom: null,
          attention: [],
          waitingOnHuman: null,
          agentWait: null,
          agent: 'devin',
          model: null,
          host: 'downstairs',
          agentIdentity: 'devin',
          paneKey: null,
          assigneeHandle: null,
          processIncarnation: null,
          note: null,
          lastReport: null,
          progress: null,
        },
      },
    });
    const live = buildState(stalledRaw, null, NOW, { mode: 'live' });
    const liveWorker = live.agents.find((node) => node.role === 'worker');
    expect(liveWorker?.hostId).toBe(ENV.id);

    // Stall verdicts need elapsed time; force one by checking the tracker held
    // whatever verdict exists — the key property is that a stale host holds the
    // previous verdict verbatim instead of re-evaluating frozen inputs.
    const stale = buildState(
      {
        ...stalledRaw,
        envHealth: new Map([[ENV.id, { reachable: false, lastOkMs: NOW - 60_000, lastError: 'timeout' }]]),
      },
      live,
      NOW + 60_000,
      { mode: 'live' },
    );
    const staleWorker = stale.agents.find((node) => node.role === 'worker');
    expect(staleWorker?.stall).toEqual(liveWorker?.stall ?? null);
  });
});
