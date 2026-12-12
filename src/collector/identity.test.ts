import { describe, expect, it } from 'vitest';

import dispatchShowFixture from '../../fixtures/orca-dispatch-show.json';
import terminalListFixture from '../../fixtures/orca-terminal-list.json';
import workerShowFullFixture from '../../fixtures/orca-worker-show-full.json';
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
const LIVE_DISPATCH = 'ctx_dffab40755da';
const LIVE_TERMINAL = 'term_92fdcd62-031c-4580-a4d6-2f16e2743751';
const LIVE_TASK = 'task_0d5246ec2cf0';
const LIVE_PANE_KEY = 'bd8c7c26-907d-4c13-bcb1-b5e13343e353:500624fc-3a99-4c37-afbd-e9878c1e1ff4';
const PEER_COORDINATOR = 'peer:peerconv_8e3419c03cf7';

function worker(overrides: Partial<OrcaWorker> = {}): OrcaWorker {
  return {
    dispatchId: LIVE_DISPATCH,
    taskId: LIVE_TASK,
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
    expect(workers).toHaveLength(5);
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

  it('parses the nested --full worker-show record', () => {
    const show = parseWorkerShowSource(workerShowFullFixture);
    expect(show.dispatchId).toBe(LIVE_DISPATCH);
    expect(show.taskId).toBe(LIVE_TASK);
    expect(show.state).toBe('ready');
    expect(show.stage).toBe('input_accepted');
    expect(show.activity).toBe('working');
    expect(show.terminal).toBe(LIVE_TERMINAL);
    expect(show.terminalState).toBe('retained');
    expect(show.agent).toBe('devin');
    expect(show.host).toBe('local');
    expect(show.agentIdentity).toBe('devin');
    expect(show.paneKey).toBe(LIVE_PANE_KEY);
    expect(show.assigneeHandle).toBe(LIVE_TERMINAL);
    expect(show.processIncarnation).toBe('91a09303-9eff-4846-8339-af3580ba29d8::C:/Users/Ben/orca/workspaces/orca-visualiser/borrow-w-identity2-finish-the-identit-499b@@730fba13:07cfc34a-ec63-40ab-912a-2b1818eca78f');
    expect(show.coordinatedFrom).toBe('PEECEE');
  });

  it('parses agentIdentity and pane coordinates from terminal-list', () => {
    const terminals = parseTerminalsSource(terminalListFixture);
    expect(terminals).toHaveLength(2);
    const devinPane = terminals.find((item) => item.handle === LIVE_TERMINAL);
    expect(devinPane?.agentIdentity).toBe('devin');
    expect(devinPane?.branch).toBe('refs/heads/ov-identity2');
    expect(devinPane?.ptyId).toBe('91a09303-9eff-4846-8339-af3580ba29d8::C:/Users/Ben/orca/workspaces/orca-visualiser/borrow-w-identity2-finish-the-identit-499b@@730fba13');
    expect(devinPane?.incarnationId).toBe('07cfc34a-ec63-40ab-912a-2b1818eca78f');
    expect(devinPane?.paneKey).toBe(LIVE_PANE_KEY);
    const other = terminals.find((item) => item.handle !== LIVE_TERMINAL);
    expect(other?.agentIdentity).toBeNull();
  });

  it('parses the snake_case dispatch-show record with creator provenance', () => {
    const record = parseDispatchShowSource(dispatchShowFixture);
    expect(record.id).toBe(LIVE_DISPATCH);
    expect(record.runId).toBe(RUN_ID);
    expect(record.taskId).toBe(LIVE_TASK);
    expect(record.depth).toBe(1);
    expect(record.assigneeHandle).toBe(LIVE_TERMINAL);
    expect(record.assigneePaneKey).toBe(LIVE_PANE_KEY);
    expect(record.creatorHandle).toBe(PEER_COORDINATOR);
    // host_scope arrives as a JSON *string* in this CLI version.
    expect(record.hostId).toBe('local');
    expect(record.processIncarnation).toBe('91a09303-9eff-4846-8339-af3580ba29d8::C:/Users/Ben/orca/workspaces/orca-visualiser/borrow-w-identity2-finish-the-identit-499b@@730fba13:07cfc34a-ec63-40ab-912a-2b1818eca78f');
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
      branch: 'refs/heads/main',
      title: '⠼ Codex',
      connected: true,
      executionHostId: 'local',
      lastOutputAt: 1_000,
      ptyId: 'repo::C:/repo/work@@1',
      incarnationId: 'inc_1',
      paneKey: 'tab:leaf',
      environmentId: 'local',
      environmentName: 'local',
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
      branch: null,
      title: null,
      connected: true,
      executionHostId: 'local',
      lastOutputAt: null,
      ptyId: null,
      incarnationId: null,
      paneKey: null,
      environmentId: 'local',
      environmentName: 'local',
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

  it('links the dispatch to its terminal through processIncarnation', () => {
    // The captured dispatch-show and terminal-list fixtures share the same
    // ptyId:incarnationId pair — the chain works even with no handle hint.
    const dispatch = parseDispatchShowSource(dispatchShowFixture);
    const terminals = parseTerminalsSource(terminalListFixture);
    const orphaned = worker({ terminal: null });
    const state = buildState(rawFor([orphaned], {
      terminals,
      tasksByRun: { [RUN_ID]: [task(LIVE_TASK, LIVE_DISPATCH)] },
      dispatchShows: { [LIVE_TASK]: dispatch },
    }), null, 1_000);
    const node = state.agents.find((item) => item.dispatchIds.includes(LIVE_DISPATCH));
    expect(node?.terminal).toBe(LIVE_TERMINAL);
    expect(node?.paneKey).toBe(LIVE_PANE_KEY);
    expect(node?.agent).toBe('devin');
  });

  it('scopes remote worktree matches to the dispatch environment', () => {
    const remoteTerminal: OrcaTerminal = {
      handle: 'term_remote1-0000-4000-8000-000000000000',
      agentIdentity: 'codex',
      worktreeId: 'repo::C:/repo/work',
      worktreePath: 'C:/repo/work',
      branch: null,
      title: null,
      connected: true,
      executionHostId: 'downstairs',
      lastOutputAt: null,
      ptyId: null,
      incarnationId: null,
      paneKey: null,
      environmentId: 'downstairs',
      environmentName: 'Downstairs',
    };
    const state = buildState(rawFor([worker({ terminal: null, host: 'downstairs' })], {
      environments: [{ id: 'downstairs', name: 'Downstairs' }],
      remoteTerminals: [remoteTerminal],
    }), null, 1_000);
    const node = state.agents.find((item) => item.dispatchIds.includes(LIVE_DISPATCH));
    expect(node?.terminal).toBe(remoteTerminal.handle);
    expect(node?.agent).toBe('codex');
    expect(node?.host).toBe('Downstairs');
  });

  it('observation.agentWait marks the worker waiting even without waitingOnHuman', () => {
    const state = buildState(rawFor([worker()], {
      workerShows: {
        [LIVE_DISPATCH]: {
          dispatchId: LIVE_DISPATCH,
          taskId: LIVE_TASK,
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
      branch: null,
      title: '⠼ Claude',
      connected: true,
      executionHostId: 'local',
      lastOutputAt: 1_000,
      ptyId: null,
      incarnationId: null,
      paneKey: null,
      environmentId: 'local',
      environmentName: 'local',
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
