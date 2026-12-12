import { describe, expect, it } from 'vitest';
import type { AgentNode, LifecycleRequest, VizState } from './shared/contract';
import { LifecycleLedger, parkAgent, parkPrompt, resumeAgent } from './lifecycle';

const node = (over: Partial<AgentNode>): AgentNode =>
  ({
    id: 'w:term_aaa',
    role: 'worker',
    agent: 'devin',
    model: 'SWE-2.1 Max',
    title: null,
    currentTaskTitle: 'fix the thing',
    state: 'working',
    terminal: 'term_aaa',
    worktreePath: 'C:\\work\\repo',
    devinSessionId: 'sess_0123456789ab',
    dispatchIds: ['ctx_0123456789ab'],
    memoryBytes: 4 * 1024 ** 3,
    cpuPercent: 12,
    stall: null,
    branches: [],
    messagesIn: 0,
    messagesOut: 0,
    unhandledMail: 0,
    ...over,
  }) as AgentNode;

const state = (agents: AgentNode[]): VizState =>
  ({
    mode: 'live',
    generatedAtMs: 1000,
    coordinator: null,
    run: { id: 'run_0123456789ab', objective: 'ship it' },
    agents,
    branches: [],
    tasks: [],
    events: [],
    ramSeries: [],
    latestReport: null,
    runs: [],
    sources: {},
    stats: {
      agentsRunning: agents.filter((a) => a.state === 'working').length,
      agentsTotal: agents.length,
      openTasks: 0,
      completedTasks: 0,
      failedTasks: 0,
      messagesPerMinute: 0,
      ram: null,
      queue: {},
    },
  }) as unknown as VizState;

const bridgeOk = { ok: true, error: null };
const bridgeFail = { ok: false, error: 'nope' };

const calls = (): { requests: LifecycleRequest[]; bridge: (r: LifecycleRequest) => Promise<typeof bridgeOk> } => {
  const requests: LifecycleRequest[] = [];
  return {
    requests,
    bridge: async (r) => {
      requests.push(r);
      return bridgeOk;
    },
  };
};

describe('parkPrompt', () => {
  it('warns when the agent looks mid-work', () => {
    const p = parkPrompt(node({ state: 'working' }), 'SWE-2.1 Max');
    expect(p.title).toContain('park SWE-2.1 Max?');
    expect(p.body).toContain('mid-work');
  });

  it('is honest about resumability', () => {
    expect(parkPrompt(node({}), 'x').body).toContain('stays resumable');
    expect(parkPrompt(node({ devinSessionId: null }), 'x').body).toContain('may not be resumable');
  });
});

describe('parkAgent', () => {
  it('confirm-cancel never touches the write path', async () => {
    const ledger = new LifecycleLedger();
    ledger.enabled = true;
    const { requests, bridge } = calls();
    const outcome = await parkAgent({
      ledger,
      lifecycle: bridge,
      node: node({}),
      runId: 'run_0123456789ab',
      label: 'SWE-2.1 Max',
      confirm: async () => false,
      now: () => 1000,
    });
    expect(outcome).toBe('cancelled');
    expect(requests).toHaveLength(0);
    expect(ledger.parkedCount()).toBe(0);
    expect(ledger.isBusy()).toBe(false);
  });

  it('parks only after confirm, then notifies the owning run', async () => {
    const ledger = new LifecycleLedger();
    ledger.enabled = true;
    const { requests, bridge } = calls();
    const n = node({});
    const outcome = await parkAgent({
      ledger,
      lifecycle: bridge,
      node: n,
      runId: 'run_0123456789ab',
      label: 'SWE-2.1 Max',
      confirm: async () => true,
      now: () => 1000,
    });
    expect(outcome).toBe('parked');
    expect(requests[0]).toEqual({ op: 'park', terminal: 'term_aaa' });
    expect(requests[1]).toMatchObject({ op: 'notifyParked', runId: 'run_0123456789ab', dispatchId: 'ctx_0123456789ab' });
    await Promise.resolve();
    expect(ledger.entry(n.id)?.terminal).toBe('term_aaa');
  });

  it('records the failure honestly instead of ghosting', async () => {
    const ledger = new LifecycleLedger();
    const outcome = await parkAgent({
      ledger,
      lifecycle: async () => bridgeFail,
      node: node({}),
      runId: null,
      label: 'x',
      confirm: async () => true,
      now: () => 1000,
    });
    expect(outcome).toBe('failed');
    expect(ledger.parkedCount()).toBe(0);
    expect(ledger.isBusy()).toBe(false);
  });

  it('skips when no terminal handle or already busy', async () => {
    const ledger = new LifecycleLedger();
    const { requests, bridge } = calls();
    expect(
      await parkAgent({ ledger, lifecycle: bridge, node: node({ terminal: null }), runId: null, label: 'x', confirm: async () => true }),
    ).toBe('skipped');
    ledger.setBusy(true);
    expect(
      await parkAgent({ ledger, lifecycle: bridge, node: node({}), runId: null, label: 'x', confirm: async () => true }),
    ).toBe('skipped');
    expect(requests).toHaveLength(0);
  });
});

describe('ledger overlay', () => {
  it('live → parked ghost → dismissed → shown again', () => {
    const ledger = new LifecycleLedger();
    ledger.enabled = true;
    const live = node({});
    ledger.markParked(live, 'run_0123456789ab', 500);

    const ghosted = ledger.apply(state([live]));
    const ghost = ghosted.agents.find((a) => a.id === live.id)!;
    expect(ghost.state).toBe('parked');
    expect(ghost.memoryBytes).toBe(0);
    expect(ghost.stall).toBeNull();
    expect(ghosted.stats.agentsRunning).toBe(0);
    expect(ghosted.stats.agentsTotal).toBe(1);
    // the raw snapshot is not mutated
    expect(live.state).toBe('working');

    ledger.dismiss(live.id);
    const hidden = ledger.apply(state([live]));
    expect(hidden.agents).toHaveLength(0);
    expect(hidden.stats.agentsTotal).toBe(0);
    expect(ledger.hiddenCount()).toBe(1);

    ledger.setShowHidden(true);
    const shown = ledger.apply(state([live]));
    expect(shown.agents).toHaveLength(1);
    expect(shown.agents[0]!.state).toBe('parked');
  });

  it('keeps the ghost on the ring after the agent leaves live views', () => {
    const ledger = new LifecycleLedger();
    ledger.markParked(node({}), 'run_x', 1);
    const applied = ledger.apply(state([]));
    expect(applied.agents).toHaveLength(1);
    expect(applied.agents[0]!.state).toBe('parked');
    expect(applied.stats.agentsRunning).toBe(0);
  });

  it('ghost → resumed leaves the ledger entirely', async () => {
    const ledger = new LifecycleLedger();
    const n = node({});
    ledger.markParked(n, 'run_x', 1);
    const { requests, bridge } = calls();
    const outcome = await resumeAgent({ ledger, lifecycle: bridge, agentId: n.id });
    expect(outcome).toBe('resumed');
    expect(requests[0]).toEqual({ op: 'resume', worktreePath: 'C:\\work\\repo', sessionId: 'sess_0123456789ab' });
    expect(ledger.apply(state([n])).agents[0]!.state).toBe('working');
    expect(ledger.parkedCount()).toBe(0);
  });

  it('resume failure keeps the ghost and records the error', async () => {
    const ledger = new LifecycleLedger();
    const n = node({});
    ledger.markParked(n, 'run_x', 1);
    const outcome = await resumeAgent({ ledger, lifecycle: async () => bridgeFail, agentId: n.id });
    expect(outcome).toBe('failed');
    expect(ledger.entry(n.id)?.lastError).toBe('nope');
    expect(ledger.apply(state([])).agents[0]!.state).toBe('parked');
  });

  it('viewFor reports honest availability', () => {
    const ledger = new LifecycleLedger();
    ledger.enabled = true;
    const live = node({});
    const s = state([live]);

    const liveView = ledger.viewFor(s, live.id);
    expect(liveView.phase).toBe('live');
    expect(liveView.canPark).toBe(true);
    expect(liveView.canResume).toBe(false);

    const sat = node({ id: 'a:sess', terminal: null, paneKey: 'tab:leaf' });
    expect(ledger.viewFor(state([sat]), sat.id).parkReason).toContain('no terminal');

    ledger.markParked(live, 'run_x', 1);
    const parkedView = ledger.viewFor(ledger.apply(s), live.id);
    expect(parkedView.phase).toBe('parked');
    expect(parkedView.canResume).toBe(true);
    expect(parkedView.canDismiss).toBe(true);
    expect(parkedView.canPark).toBe(false);

    ledger.dismiss(live.id);
    const hiddenView = ledger.viewFor(ledger.apply(s), live.id);
    expect(hiddenView.hiddenCount).toBe(1);
    expect(hiddenView.canDismiss).toBe(false);
  });

  it('disabled mode exposes no actions', () => {
    const ledger = new LifecycleLedger();
    const view = ledger.viewFor(state([node({})]), 'w:term_aaa');
    expect(view.enabled).toBe(false);
    expect(view.canPark).toBe(false);
  });
});
