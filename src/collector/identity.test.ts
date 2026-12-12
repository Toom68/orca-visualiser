import { describe, expect, it } from 'vitest';

import dispatchShowFixture from '../../fixtures/orca-dispatch-show.json';
import terminalListFixture from '../../fixtures/orca-terminal-list.json';
import workerShowV2Fixture from '../../fixtures/orca-worker-show-v2.json';
import workersV2Fixture from '../../fixtures/orca-worker-list-v2.json';
import { buildState } from './normalize';
import {
  agentKindFromSessionId,
  parseDispatchShowSource,
  parseTerminalsSource,
  parseWorkerShowSource,
  parseWorkersSource,
  type OrcaTask,
  type OrcaTerminal,
  type OrcaWorker,
} from './parse';

const RUN_ID = 'run_ab8c1bc27583';
const LIVE_DISPATCH = 'ctx_cff1abd5e86d';
const LIVE_TERMINAL = 'term_d7d27d8a-9188-4763-8b47-b91e383b078e';
const PEER_COORDINATOR = 'peer:peerconv_8e3419c03cf7';

function worker(overrides: Partial<OrcaWorker> = {}): OrcaWorker {
  return {
    dispatchId: LIVE_DISPATCH,
    taskId: 'task_53c58d67a870',
    state: 'ready',
    agent: null,
    outcome: null,
    coordinatedFrom: null,
    liveness: 'live',
    terminal: LIVE_TERMINAL,
    terminalState: 'retained',
    workspace: 'repo::C:/repo/work',
    host: 'local',
    attention: [],
    ...overrides,
  };
}

function task(id: string, dispatchId: string | null): OrcaTask {
  return { id, title: `task ${id}`, status: 'in_progress', dispatchId, assignee: null };
}

function rawFor(workers: OrcaWorker[], extra: Record<string, unknown> = {}) {
  return {
    runs: [{ id: RUN_ID, objective: 'fix pass' }],
    workersByRun: { [RUN_ID]: workers },
    tasksByRun: { [RUN_ID]: workers.map((item) => task(item.taskId, item.dispatchId)) },
    inboxByRun: { [RUN_ID]: [] },
    ...extra,
  };
}

describe('real CLI identity fields (fixtures captured from orca)', () => {
  it('parses agent, outcome and coordinatedFrom from worker-list', () => {
    const workers = parseWorkersSource(workersV2Fixture);
    expect(workers).toHaveLength(4);
    const live = workers.find((item) => item.dispatchId === LIVE_DISPATCH);
    expect(live?.agent).toBe('devin');
    expect(live?.outcome).toBe('in_progress');
    expect(live?.coordinatedFrom).toBe('PEECEE');
    const settled = workers.filter((item) => item.dispatchId !== LIVE_DISPATCH);
    expect(settled.every((item) => item.agent === null)).toBe(true);
    expect(settled.every((item) => item.coordinatedFrom === 'PEECEE')).toBe(true);
  });

  it('parses activity and coordinatedFrom from worker-show', () => {
    const show = parseWorkerShowSource(workerShowV2Fixture);
    expect(show.dispatchId).toBe(LIVE_DISPATCH);
    expect(show.activity).toBe('working');
    expect(show.coordinatedFrom).toBe('PEECEE');
  });

  it('parses agentIdentity from terminal-list, null when undetected', () => {
    const terminals = parseTerminalsSource(terminalListFixture);
    expect(terminals).toHaveLength(2);
    const devinPane = terminals.find((item) => item.handle === LIVE_TERMINAL);
    expect(devinPane?.agentIdentity).toBe('devin');
    const other = terminals.find((item) => item.handle !== LIVE_TERMINAL);
    expect(other?.agentIdentity).toBeNull();
  });

  it('parses the snake_case dispatch-show record with creator provenance', () => {
    const record = parseDispatchShowSource(dispatchShowFixture);
    expect(record.id).toBe(LIVE_DISPATCH);
    expect(record.runId).toBe(RUN_ID);
    expect(record.taskId).toBe('task_53c58d67a870');
    expect(record.depth).toBe(1);
    expect(record.assigneeHandle).toBe(LIVE_TERMINAL);
    expect(record.creatorHandle).toBe(PEER_COORDINATOR);
  });
});

describe('worker agent identity resolution', () => {
  it('uses worker-list agent when present', () => {
    const state = buildState(rawFor([worker({ agent: 'devin' })]), null, 1_000);
    const node = state.agents.find((item) => item.dispatchIds.includes(LIVE_DISPATCH));
    expect(node?.agent).toBe('devin');
  });

  it('falls back to the terminal agentIdentity when worker-list has none', () => {
    const terminals: OrcaTerminal[] = [{
      handle: LIVE_TERMINAL,
      agentIdentity: 'codex',
      worktreeId: 'repo::C:/repo/work',
      worktreePath: 'C:/repo/work',
      title: '⠼ Codex',
      connected: true,
      executionHostId: 'local',
      lastOutputAt: 1_000,
    }];
    const state = buildState(rawFor([worker()], { terminals }), null, 1_000);
    const node = state.agents.find((item) => item.dispatchIds.includes(LIVE_DISPATCH));
    expect(node?.agent).toBe('codex');
  });

  it('a devin session link beats the terminal identity guess', () => {
    const terminals: OrcaTerminal[] = [{
      handle: LIVE_TERMINAL,
      agentIdentity: 'codex',
      worktreeId: 'repo::C:/repo/work',
      worktreePath: 'C:/repo/work',
      title: null,
      connected: true,
      executionHostId: 'local',
      lastOutputAt: null,
    }];
    const state = buildState(rawFor([worker()], {
      terminals,
      devinSessions: [{
        id: 'session-1',
        workingDirectory: 'C:/repo/work',
        model: null,
        title: 'worker',
        createdAtSec: 1,
        lastActivityAtSec: 2,
        firstUserDispatchIds: [LIVE_DISPATCH],
      }],
    }), null, 1_000);
    const node = state.agents.find((item) => item.dispatchIds.includes(LIVE_DISPATCH));
    expect(node?.agent).toBe('devin');
  });

  it('worker-show activity drives the rendered state for `ready` dispatches', () => {
    const workers = parseWorkersSource(workersV2Fixture).filter((item) => item.dispatchId === LIVE_DISPATCH);
    const show = parseWorkerShowSource(workerShowV2Fixture);
    const state = buildState(rawFor(workers, { workerShows: { [LIVE_DISPATCH]: show } }), null, 1_000);
    const node = state.agents.find((item) => item.dispatchIds.includes(LIVE_DISPATCH));
    expect(node?.state).toBe('working');
    expect(node?.agent).toBe('devin');
  });

  it('observation.agentWait marks the worker waiting even without waitingOnHuman', () => {
    const state = buildState(rawFor([worker()], {
      workerShows: {
        [LIVE_DISPATCH]: {
          dispatchId: LIVE_DISPATCH,
          taskId: 'task_53c58d67a870',
          runId: RUN_ID,
          followUpOf: null,
          state: 'ready',
          stage: 'input_accepted',
          activity: 'idle',
          lastActivity: null,
          liveness: 'live',
          terminal: LIVE_TERMINAL,
          terminalState: 'retained',
          workspace: 'repo::C:/repo/work',
          coordinatedFrom: 'PEECEE',
          attention: [],
          waitingOnHuman: null,
          agentWait: { kind: 'question', sinceMs: 500 },
          progress: null,
        },
      },
    }), null, 1_000);
    const node = state.agents.find((item) => item.dispatchIds.includes(LIVE_DISPATCH));
    expect(node?.state).toBe('waiting');
  });
});

describe('coordinator identity resolution', () => {
  it('resolves a peer: creator as the coordinator and reports its host', () => {
    const workers = parseWorkersSource(workersV2Fixture);
    const record = parseDispatchShowSource(dispatchShowFixture);
    const state = buildState(rawFor(workers, {
      dispatchShows: { [record.taskId ?? '']: record },
    }), null, 1_000);
    expect(state.coordinator).not.toBeNull();
    expect(state.coordinator?.host).toBe('PEECEE');
    // A peer: creator has no locally inspectable record — stay honest.
    expect(state.coordinator?.agent).toBe('unknown');
  });

  it('resolves coordinator kind from a kind-prefixed creator session id', () => {
    const record = parseDispatchShowSource(dispatchShowFixture);
    const codex = { ...record, creatorHandle: null, creatorOrcaSessionId: 'codex_319ab4fe-0000-4000-8000-000000000000' };
    const state = buildState(rawFor([worker()], {
      dispatchShows: { [record.taskId ?? '']: codex },
    }), null, 1_000);
    expect(state.coordinator?.agent).toBe('codex');
  });

  it('resolves a term_ creator through the terminal agentIdentity', () => {
    const record = parseDispatchShowSource(dispatchShowFixture);
    const coordinatorTerm = 'term_aaaaaaaa-0000-4000-8000-000000000000';
    const local = { ...record, creatorHandle: coordinatorTerm, creatorPaneKey: null };
    const terminals: OrcaTerminal[] = [{
      handle: coordinatorTerm,
      agentIdentity: 'claude',
      worktreeId: null,
      worktreePath: 'C:/repo/coordinator',
      title: '⠼ Claude',
      connected: true,
      executionHostId: 'local',
      lastOutputAt: 1_000,
    }];
    const state = buildState(rawFor([worker()], {
      terminals,
      dispatchShows: { [record.taskId ?? '']: local },
    }), null, 1_000);
    expect(state.coordinator?.agent).toBe('claude');
    expect(state.coordinator?.terminal).toBe(coordinatorTerm);
  });

  it('links peer: mail endpoints to the coordinator node', () => {
    const record = parseDispatchShowSource(dispatchShowFixture);
    const state = buildState(rawFor([worker()], {
      dispatchShows: { [record.taskId ?? '']: record },
      inboxByRun: {
        [RUN_ID]: [{
          id: 'msg_1',
          type: 'brief',
          from: PEER_COORDINATOR,
          to: `dispatch:${LIVE_DISPATCH}`,
          subject: 'brief',
          body: 'do the thing',
          handled: true,
          priority: 'normal',
        }],
      },
    }), null, 1_000);
    expect(state.messages[0]?.fromId).toBe(`run:${RUN_ID}`);
  });
});

describe('agentKindFromSessionId', () => {
  it('parses kind-prefixed session ids and rejects the rest', () => {
    expect(agentKindFromSessionId('devin_319ab4fe-0000-4000-8000-000000000000')).toBe('devin');
    expect(agentKindFromSessionId('codex_319ab4fe_00000000')).toBe('codex');
    expect(agentKindFromSessionId('peer:peerconv_8e3419c03cf7')).toBeNull();
    expect(agentKindFromSessionId('session-1')).toBeNull();
    expect(agentKindFromSessionId(null)).toBeNull();
  });
});
