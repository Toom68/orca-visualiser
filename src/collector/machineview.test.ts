import { describe, expect, it } from 'vitest';

import { buildState, projectNameForPath } from './normalize';
import type { OrcaAgent, OrcaEnvironment, OrcaTask, OrcaTerminal, OrcaWorker } from './parse';

const RUN_ID = 'run_machineview01';
const NOW = 1_700_000_000_000;

function worker(overrides: Partial<OrcaWorker> = {}): OrcaWorker {
  return {
    dispatchId: 'ctx_0000000000aa',
    taskId: 'task_0000000000aa',
    state: 'working',
    agent: 'devin',
    outcome: 'in_progress',
    coordinatedFrom: 'local',
    liveness: 'verified',
    terminal: 'term_run_000001',
    terminalState: 'running',
    workspace: 'repo::C:/Users/ben/orca/workspaces/orca-visualiser/ov-machineview',
    host: 'local',
    attention: [],
    ...overrides,
  };
}

function task(id: string, dispatchId: string | null): OrcaTask {
  return { id, title: `task ${id}`, status: 'in_progress', dispatchId, assignee: null };
}

function terminal(overrides: Partial<OrcaTerminal> = {}): OrcaTerminal {
  return {
    handle: 'term_sat_000001',
    agentIdentity: 'devin',
    worktreeId: 'sat::C:/Users/ben/orca/workspaces/profitroblox/anchovy',
    worktreePath: 'C:/Users/ben/orca/workspaces/profitroblox/anchovy',
    branch: 'refs/heads/anchovy',
    title: 'Anchovy pass',
    connected: true,
    executionHostId: 'local',
    lastOutputAt: NOW - 2_000,
    ptyId: 'sat@@1',
    incarnationId: 'inc_1',
    paneKey: `${overrides.handle ?? 'term_sat_000001'}-tab:${overrides.handle ?? 'term_sat_000001'}-leaf`,
    environmentId: 'local',
    environmentName: 'local',
    ...overrides,
  };
}

function agent(overrides: Partial<OrcaAgent> = {}): OrcaAgent {
  return {
    orcaSessionId: null,
    kind: 'terminal',
    agent: 'devin',
    state: 'working',
    worktreeId: 'a::C:/Users/ben/orca/projects/rshunter',
    workspace: 'rshunter',
    repo: 'rshunter',
    hostId: 'local',
    paneKey: 'agent-tab:agent-leaf',
    title: 'RSHunter (SWE-2.1 Fast)',
    lastAssistantMessage: null,
    updatedAt: NOW,
    ...overrides,
  };
}

function rawFor(extra: Record<string, unknown> = {}) {
  return {
    runs: [{ id: RUN_ID, objective: 'machineview' }],
    workersByRun: { [RUN_ID]: [worker()] },
    tasksByRun: { [RUN_ID]: [task('task_0000000000aa', 'ctx_0000000000aa')] },
    inboxByRun: { [RUN_ID]: [] },
    ...extra,
  };
}

describe('projectNameForPath', () => {
  it('names worktree checkouts by their project parent dir', () => {
    expect(projectNameForPath('C:/Users/tomy/orca/workspaces/profitroblox/main')).toBe('profitroblox');
    expect(projectNameForPath('C:/Users/tomy/orca/workspaces/orca-visualiser/borrow-w-x-1a2b')).toBe('orca-visualiser');
    expect(projectNameForPath('C:\\Users\\tomy\\orca\\workspaces\\multiagentcouncil\\Toom68-main')).toBe('multiagentcouncil');
  });

  it('names bare project checkouts by their own basename', () => {
    expect(projectNameForPath('C:/Users/tomy/orca/projects/rshunter')).toBe('rshunter');
    expect(projectNameForPath('C:/Users/tomy/Downloads/hell-bass')).toBe('hell-bass');
  });

  it('returns null for missing paths', () => {
    expect(projectNameForPath(null)).toBeNull();
    expect(projectNameForPath(undefined)).toBeNull();
    expect(projectNameForPath('')).toBeNull();
  });
});

describe('machine-wide agent enumeration', () => {
  it('turns connected agent terminals outside the run into satellite nodes', () => {
    const state = buildState(
      rawFor({
        terminals: [
          terminal({ handle: 'term_run_000001', worktreeId: 'repo::C:/Users/ben/orca/workspaces/orca-visualiser/ov-machineview', worktreePath: 'C:/Users/ben/orca/workspaces/orca-visualiser/ov-machineview', paneKey: 'run-tab:run-leaf' }),
          terminal({ handle: 'term_sat_000001' }),
          terminal({ handle: 'term_sat_000002', agentIdentity: 'claude', worktreeId: 'sat2::C:/Users/ben/orca/workspaces/profitroblox/main', worktreePath: 'C:/Users/ben/orca/workspaces/profitroblox/main', lastOutputAt: NOW - 600_000 }),
          terminal({ handle: 'term_shell_0003', agentIdentity: null }),
          terminal({ handle: 'term_dead_00004', connected: false }),
        ],
      }),
      null,
      NOW,
      { mode: 'live' },
    );

    const satellites = state.agents.filter((node) => node.role === 'agent');
    expect(satellites.map((node) => node.id).sort()).toEqual(['t:term_sat_000001', 't:term_sat_000002']);

    const working = satellites.find((node) => node.id === 't:term_sat_000001');
    expect(working?.state).toBe('working');
    expect(working?.agent).toBe('devin');
    expect(working?.terminal).toBe('term_sat_000001');
    expect(working?.project).toBe('profitroblox');
    expect(working?.workspace).toBe('anchovy');

    const quiet = satellites.find((node) => node.id === 't:term_sat_000002');
    expect(quiet?.state).toBe('idle');
    expect(quiet?.agent).toBe('claude');
    expect(quiet?.project).toBe('profitroblox');
  });

  it('dedupes terminals the run already claims by handle or pane', () => {
    const state = buildState(
      rawFor({
        terminals: [
          terminal({ handle: 'term_run_000001', worktreeId: 'repo::C:/Users/ben/orca/workspaces/orca-visualiser/ov-machineview', worktreePath: 'C:/Users/ben/orca/workspaces/orca-visualiser/ov-machineview', paneKey: 'run-tab:run-leaf' }),
          terminal({ handle: 'term_dup_pane', paneKey: 'run-tab:run-leaf' }),
        ],
      }),
      null,
      NOW,
      { mode: 'live' },
    );

    // The claimed run terminal and the same-pane duplicate must not mint nodes.
    expect(state.agents.filter((node) => node.role === 'agent')).toHaveLength(0);
    expect(state.agents.filter((node) => node.role === 'worker')).toHaveLength(1);
    expect(state.agents[0]?.terminal).toBe('term_run_000001');
  });

  it('dedupes a terminal against an agent-list pane and hands the agent its handle', () => {
    const state = buildState(
      rawFor({
        agents: [agent({ paneKey: 'pane-a:pane-b' })],
        terminals: [terminal({ handle: 'term_agent_001', paneKey: 'pane-a:pane-b' })],
      }),
      null,
      NOW,
      { mode: 'live' },
    );

    const agents = state.agents.filter((node) => node.role === 'agent');
    expect(agents).toHaveLength(1);
    expect(agents[0]?.id.startsWith('a:')).toBe(true);
    expect(agents[0]?.terminal).toBe('term_agent_001');
    expect(agents[0]?.project).toBe('rshunter');
  });

  it('renders remote-environment agent terminals with their environment as host', () => {
    const environments: OrcaEnvironment[] = [{ id: 'env-home', name: 'home server' }];
    const state = buildState(
      rawFor({
        environments,
        remoteTerminals: [
          terminal({ handle: 'term_remote_001', environmentId: 'env-home', environmentName: 'home server', executionHostId: 'runtime-x' }),
        ],
      }),
      null,
      NOW,
      { mode: 'live' },
    );

    const sat = state.agents.find((node) => node.id === 't:term_remote_001');
    expect(sat?.role).toBe('agent');
    expect(sat?.host).toBe('home server');
  });

  it('counts the run and the machine honestly and separately', () => {
    const state = buildState(
      rawFor({
        terminals: [
          terminal({ handle: 'term_run_000001', worktreeId: 'repo::C:/Users/ben/orca/workspaces/orca-visualiser/ov-machineview', worktreePath: 'C:/Users/ben/orca/workspaces/orca-visualiser/ov-machineview' }),
          terminal({ handle: 'term_sat_000001' }),
          terminal({ handle: 'term_sat_000002', lastOutputAt: NOW - 600_000 }),
        ],
      }),
      null,
      NOW,
      { mode: 'live' },
    );

    expect(state.stats.agentsTotalInRun).toBe(1);
    expect(state.stats.agentsRunningInRun).toBe(1);
    // Machine-wide: the run worker plus two satellites (one working, one idle).
    expect(state.stats.agentsTotal).toBe(3);
    expect(state.stats.agentsRunning).toBe(3);
  });

  it('surfaces the pinned run id so renderers can scope the view', () => {
    const state = buildState(rawFor(), null, NOW, { mode: 'live', pinnedRunId: RUN_ID });
    expect(state.pinnedRunId).toBe(RUN_ID);
    const unpinned = buildState(rawFor(), null, NOW, { mode: 'live' });
    expect(unpinned.pinnedRunId).toBeNull();
  });

  it('keeps satellite worktrees off the run branch ring', () => {
    const state = buildState(
      rawFor({
        terminals: [terminal({ handle: 'term_sat_000001' })],
      }),
      null,
      NOW,
      { mode: 'live' },
    );
    expect(state.branches.every((branch) => branch.worktreePath !== 'C:/Users/ben/orca/workspaces/profitroblox/anchovy')).toBe(true);
  });
});
