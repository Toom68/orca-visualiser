import { describe, expect, it } from 'vitest';

import agentsFixture from '../../fixtures/orca-agent-list.json';
import inboxFixture from '../../fixtures/orca-inbox.json';
import memoryFixture from '../../fixtures/orca-diagnostics-memory.json';
import runsFixture from '../../fixtures/orca-run-list.json';
import tasksFixture from '../../fixtures/orca-task-list.json';
import workersFixture from '../../fixtures/orca-worker-list.json';
import { machineStatusExample } from '../onboarding/machine-examples';
import { parseModelsList } from './models';
import { buildState, parseGitShortstat } from './normalize';
import {
  parseAgentsSource,
  parseInboxSource,
  parseMemorySource,
  parseRunsSource,
  parseTasksSource,
  parseWorkersSource,
  type OrcaWorker,
} from './parse';

const RUN_ID = 'run_91248c7282ea';

function fixtureRaw() {
  return {
    agents: parseAgentsSource(agentsFixture),
    runs: parseRunsSource(runsFixture),
    workersByRun: { [RUN_ID]: parseWorkersSource(workersFixture) },
    tasksByRun: { [RUN_ID]: parseTasksSource(tasksFixture) },
    inboxByRun: { [RUN_ID]: parseInboxSource(inboxFixture) },
    memory: parseMemorySource(memoryFixture),
    devinSessions: [],
    devinUsageTotals: {},
    devinUsageRows: [],
    devinModels: new Map(),
  };
}

describe('normalize on fixtures', () => {
  it('selects the fixture run and groups its eight dispatches into exactly three worker nodes', () => {
    const memory = parseMemorySource(memoryFixture);
    const state = buildState(fixtureRaw(), null, memory.collectedAt ?? 0, { mode: 'live' });
    expect(state.run?.id).toBe(RUN_ID);

    const workers = state.agents.filter((node) => node.role === 'worker');
    expect(workers).toHaveLength(3);
    const byId = new Map(workers.map((node) => [node.id, node.dispatchIds]));
    expect(byId.get('w:term_efd72f75-a861-4954-a2e0-a91b63e5649f')).toEqual([
      'ctx_01645102cacf',
      'ctx_afa6502bf4bc',
      'ctx_9a59d2cb344a',
    ]);
    expect(byId.get('w:term_3b84e2d2-8fc7-489b-ab20-3f1d489da977')).toEqual([
      'ctx_291704f172d2',
      'ctx_fc76993fb8f3',
      'ctx_8185fcfc9528',
    ]);
    expect(byId.get('w:term_a233610b-b1e2-44da-beef-65f81cf3cbba')).toEqual([
      'ctx_e2931a2df9ba',
      'ctx_d62a01df6d45',
    ]);
  });

  it('reports eight completed tasks and the newest worker_done report', () => {
    const memory = parseMemorySource(memoryFixture);
    const state = buildState(fixtureRaw(), null, memory.collectedAt ?? 0, { mode: 'live' });
    expect(state.stats.completedTasks).toBe(8);
    expect(state.latestReport?.messageId).toBe('msg_4636e972f695');
    expect(state.latestReport?.outcome).toBe('succeeded');
  });

  it('does not flag settled workers merely because their liveness is unverifiable', () => {
    const memory = parseMemorySource(memoryFixture);
    const state = buildState(fixtureRaw(), null, memory.collectedAt ?? 0, { mode: 'live' });
    const workers = state.agents.filter((node) => node.role === 'worker');
    expect(workers.every((node) => node.liveness === 'unverifiable')).toBe(true);
    expect(workers.every((node) => node.stall === null)).toBe(true);
  });

  it('uses pane or single-node worktree memory when available', () => {
    const memory = parseMemorySource(memoryFixture);
    const state = buildState(fixtureRaw(), null, memory.collectedAt ?? 0, { mode: 'live' });
    const anchovy = state.agents.find((node) => node.id === 'w:term_a233610b-b1e2-44da-beef-65f81cf3cbba');
    expect(anchovy?.memoryBytes).toBe(1871101952);
  });

  it('redacts run, task and message text before entering state', () => {
    const raw = fixtureRaw();
    raw.runs = raw.runs.map((run, index) => index === 0 ? { ...run, objective: 'deploy with ghp_abcdefghijklmnopqrstuvwxyz123456' } : run);
    raw.tasksByRun[RUN_ID] = raw.tasksByRun[RUN_ID].map((task, index) => index === 0 ? { ...task, title: 'rotate sk-ant-abcdefghijklmnopqrstuvwxyz123456' } : task);
    raw.inboxByRun[RUN_ID] = raw.inboxByRun[RUN_ID].map((message, index) => index === 0 ? { ...message, subject: 'token AKIA1234567890ABCDEF', body: 'pair at orca://pair?code=abc123 … (truncated; --full)' } : message);
    const state = buildState(raw, null, 1_000, { mode: 'live' });
    expect(JSON.stringify(state)).not.toContain('ghp_');
    expect(JSON.stringify(state)).not.toContain('sk-ant-');
    expect(JSON.stringify(state)).not.toContain('AKIA');
    expect(JSON.stringify(state)).not.toContain('orca://pair');
    expect(state.messages[0]?.preview.endsWith('(truncated; --full)')).toBe(false);
  });
});

describe('normalize details', () => {
  it('carries machine provisioning into the fused state when supplied', () => {
    const machine = machineStatusExample('partial');
    const state = buildState({ machineStatus: machine }, null, 1_000, { mode: 'live' });
    expect(state.machine).toEqual(machine);
  });

  it('parses partial shortstats and sums committed plus working output', () => {
    expect(parseGitShortstat('2 files changed, 10 insertions(+), 3 deletions(-)', '1 file changed, 4 insertions(+)')).toEqual({
      filesChanged: 3,
      linesAdded: 14,
      linesRemoved: 3,
    });
    expect(parseGitShortstat('', '')).toEqual({ filesChanged: null, linesAdded: null, linesRemoved: null });
  });

  it('prefers the newest run with a non-settled worker and honors a valid pinned run', () => {
    const worker = (state: string): OrcaWorker => ({
      dispatchId: 'ctx_000000000001',
      taskId: 'task_000000000001',
      state,
      agent: null,
      outcome: null,
      coordinatedFrom: null,
      liveness: 'verified',
      terminal: 'term_00000000-0000-4000-8000-000000000001',
      terminalState: 'running',
      workspace: 'repo::C:/repo/work',
      host: 'local',
      attention: [],
    });
    const raw = {
      runs: [
        { id: 'run_000000000001', objective: 'newest settled' },
        { id: 'run_000000000002', objective: 'older active' },
      ],
      workersByRun: {
        run_000000000001: [worker('succeeded')],
        run_000000000002: [{ ...worker('working'), dispatchId: 'ctx_000000000002' }],
      },
      tasksByRun: { run_000000000002: [] },
      inboxByRun: { run_000000000002: [] },
    };
    expect(buildState(raw, null, 1_000).run?.id).toBe('run_000000000002');
    expect(buildState(raw, null, 1_000, { pinnedRunId: 'run_000000000001' }).run?.id).toBe('run_000000000001');
    expect(buildState(raw, null, 1_000, { pinnedRunId: 'run_ffffffffffff' }).run?.id).toBe('run_000000000002');
  });

  it('maps Devin sessions to worker models, token usage, spend and tool counts', () => {
    const base = fixtureRaw();
    const worker = parseWorkersSource(workersFixture)[0];
    const sessionId = 'session-1';
    const models = parseModelsList('  claude-opus-5-5-high            Claude Opus 5.5 High  [1M context, $4 / 1M Input · $0.2 / 1M Cached input · $20 / 1M Output]\n');
    const state = buildState({
      ...base,
      devinSessions: [{
        id: sessionId,
        workingDirectory: 'C:/elsewhere',
        model: 'claude-opus-5-5-high',
        title: 'worker',
        createdAtSec: 1,
        lastActivityAtSec: 2,
        firstUserDispatchIds: [worker?.dispatchId ?? ''],
      }],
      devinUsageTotals: {
        [sessionId]: [{
          sessionId,
          model: 'claude-opus-5-5-high',
          input: 1_000_000,
          output: 100_000,
          cacheRead: 500_000,
          cacheWrite: 250_000,
          messages: 3,
          maxRowId: 10,
        }],
      },
      devinUsageRows: [{
        rowId: 11,
        sessionId,
        createdAtSec: 3,
        model: 'claude-opus-5-5-high',
        input: 500_000,
        output: 50_000,
        cacheRead: 0,
        cacheWrite: 0,
        toolNames: ['edit', 'write', 'exec', 'read', 'mcp_call_tool'],
      }],
      devinModels: models,
    }, null, 1_000);
    const node = state.agents.find((item) => item.dispatchIds.includes(worker?.dispatchId ?? ''));
    expect(node?.model).toBe('Claude Opus 5.5 High');
    expect(node?.tokens).toEqual({ input: 1_500_000, output: 150_000, cacheRead: 500_000, cacheWrite: 250_000 });
    expect(node?.spendUsd).toBeCloseTo(10.1, 8);
    expect(node?.tools).toEqual({ edit: 2, exec: 1, search: 1, other: 1 });
  });
});


describe('worker liveness honesty', () => {
  const worker = (overrides: Partial<OrcaWorker>): OrcaWorker => ({
    dispatchId: 'ctx_000000000001',
    taskId: 'task_000000000001',
    state: 'working',
    agent: null,
    outcome: null,
    coordinatedFrom: null,
    liveness: 'verified',
    terminal: 'term_00000000-0000-4000-8000-000000000001',
    terminalState: 'running',
    workspace: 'repo::C:/repo/work',
    host: 'local',
    attention: [],
    ...overrides,
  });

  const rawFor = (workers: OrcaWorker[]) => ({
    runs: [{ id: 'run_000000000001', objective: 'run' }],
    workersByRun: { run_000000000001: workers },
    tasksByRun: { run_000000000001: [] },
    inboxByRun: { run_000000000001: [] },
  });

  it('collapses retried dispatch lineage in one worktree to one current worker node', () => {
    const state = buildState(rawFor([
      worker({ dispatchId: 'ctx_dead00000001', taskId: 'task_dead00000001', state: 'failed', terminal: 'term_dead0000-0000-4000-8000-000000000001' }),
      worker({ dispatchId: 'ctx_live00000001', taskId: 'task_live00000001', state: 'working', terminal: 'term_live0000-0000-4000-8000-000000000001' }),
    ]), null, 1_000);
    const workers = state.agents.filter((node) => node.role === 'worker');
    expect(workers).toHaveLength(1);
    expect(workers[0]?.state).toBe('working');
    expect(workers[0]?.dispatchIds.sort()).toEqual(['ctx_dead00000001', 'ctx_live00000001'].sort());
  });

  it('treats a live orchestration row with a dead terminal as dead', () => {
    const state = buildState(rawFor([
      worker({ terminalState: 'exited' }),
    ]), null, 1_000);
    expect(state.agents.find((node) => node.role === 'worker')?.state).toBe('failed');
  });

  it('attributes Devin dialogue rows through dispatch sessions without inventing timing', () => {
    const live = worker({ dispatchId: 'ctx_live00000001', taskId: 'task_live00000001' });
    const state = buildState({
      ...rawFor([live]),
      devinSessions: [{
        id: 'session-live',
        workingDirectory: 'C:/repo/work',
        model: '',
        title: null,
        createdAtSec: 1,
        lastActivityAtSec: 2,
        firstUserDispatchIds: ['ctx_live00000001'],
      }],
      devinDialogueRows: [
        { rowId: 20, sessionId: 'session-live', createdAtSec: 1, role: 'user', hasContent: true, hasToolCalls: false },
        { rowId: 21, sessionId: 'session-live', createdAtSec: 2, role: 'assistant', hasContent: true, hasToolCalls: false },
      ],
    }, null, 3_000);
    const node = state.agents.find((item) => item.role === 'worker');
    expect(state.personActivity).toHaveLength(2);
    expect(state.personActivity.map((row) => row.agentId)).toEqual([node?.id, node?.id]);
    expect(state.personActivity.map((row) => row.atMs)).toEqual([1_000, 2_000]);
  });
});
