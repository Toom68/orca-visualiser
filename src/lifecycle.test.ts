import { describe, expect, it } from 'vitest';
import type { AgentNode, LifecycleRequest, VizState } from './shared/contract';
import { LifecycleLedger, parkAgent, parkPrompt, resumeAgent, sendTalkback, talkbackAddress } from './lifecycle';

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

describe('talkbackAddress', () => {
  it('prefers the dispatch id, falls back to the run mailbox', () => {
    expect(talkbackAddress(node({}), 'run_0123456789ab')).toEqual({
      target: 'dispatch:ctx_0123456789ab',
      environment: 'local',
    });
    expect(talkbackAddress(node({ dispatchIds: [] }), 'run_0123456789ab')).toEqual({
      target: 'run:run_0123456789ab',
      environment: 'local',
    });
  });

  it('scopes remote nodes to their paired environment', () => {
    expect(talkbackAddress(node({ hostId: 'env-upstairs' }), 'run_x')).toEqual({
      target: 'dispatch:ctx_0123456789ab',
      environment: 'env-upstairs',
    });
  });

  it('gives satellites and run-less nodes no channel', () => {
    const satellite = node({ id: 'a:sess', role: 'agent', dispatchIds: [] });
    expect(talkbackAddress(satellite, 'run_0123456789ab')).toBeNull();
    expect(talkbackAddress(node({ dispatchIds: [] }), null)).toBeNull();
  });
});

describe('sendTalkback', () => {
  it('mails the resolved dispatch through the message op', async () => {
    const ledger = new LifecycleLedger();
    ledger.enabled = true;
    const { requests, bridge } = calls();
    const outcome = await sendTalkback({
      ledger,
      lifecycle: bridge,
      node: node({}),
      runId: 'run_0123456789ab',
      subject: 'status check',
      body: 'one line please',
    });
    expect(outcome).toBe('sent');
    expect(requests[0]).toEqual({
      op: 'message',
      target: 'dispatch:ctx_0123456789ab',
      subject: 'status check',
      body: 'one line please',
    });
    expect(ledger.sendState('w:term_aaa')?.result).toBe('sent');
  });

  it('passes the environment for remote nodes only', async () => {
    const ledger = new LifecycleLedger();
    const { requests, bridge } = calls();
    await sendTalkback({
      ledger,
      lifecycle: bridge,
      node: node({ hostId: 'env-upstairs' }),
      runId: null,
      subject: 's',
      body: 'b',
    });
    expect(requests[0]).toMatchObject({ op: 'message', environment: 'env-upstairs' });
  });

  it('never sends for a node with no channel or empty text', async () => {
    const ledger = new LifecycleLedger();
    const { requests, bridge } = calls();
    const satellite = node({ id: 'a:sess', role: 'agent', dispatchIds: [] });
    expect(await sendTalkback({ ledger, lifecycle: bridge, node: satellite, runId: 'run_x', subject: 's', body: 'b' })).toBe('skipped');
    expect(await sendTalkback({ ledger, lifecycle: bridge, node: node({}), runId: null, subject: 's', body: '   ' })).toBe('skipped');
    expect(requests).toHaveLength(0);
  });

  it('records failure honestly and skips a second in-flight send', async () => {
    const ledger = new LifecycleLedger();
    const outcome = await sendTalkback({
      ledger,
      lifecycle: async () => bridgeFail,
      node: node({}),
      runId: null,
      subject: 's',
      body: 'b',
    });
    expect(outcome).toBe('failed');
    expect(ledger.sendState('w:term_aaa')).toMatchObject({ sending: false, result: 'failed', error: 'nope' });

    ledger.setSend('w:term_aaa', { sending: true });
    const { requests, bridge } = calls();
    expect(await sendTalkback({ ledger, lifecycle: bridge, node: node({}), runId: null, subject: 's', body: 'b' })).toBe('skipped');
    expect(requests).toHaveLength(0);
  });
});

describe('talkback view', () => {
  const liveLedger = () => {
    const ledger = new LifecycleLedger();
    ledger.enabled = true;
    ledger.talkback = true;
    return ledger;
  };

  it('exposes the resolved target for a live worker', () => {
    const ledger = liveLedger();
    const view = ledger.viewFor(state([node({})]), 'w:term_aaa').talkback;
    expect(view.visible).toBe(true);
    expect(view.disabledReason).toBeNull();
    expect(view.target).toBe('dispatch:ctx_0123456789ab');
  });

  it('is honestly disabled for a satellite with no channel', () => {
    const ledger = liveLedger();
    const sat = node({ id: 'a:sess', role: 'agent', dispatchIds: [] });
    const view = ledger.viewFor(state([sat]), 'a:sess').talkback;
    expect(view.visible).toBe(true);
    expect(view.disabledReason).toContain('no orchestration channel');
    expect(view.target).toBeNull();
  });

  it('reaches the coordinator through the run mailbox', () => {
    const ledger = liveLedger();
    const coord = node({ id: 'c:coord', role: 'coordinator', dispatchIds: [] });
    const s = state([]);
    (s as { coordinator: AgentNode | null }).coordinator = coord;
    const view = ledger.viewFor(s, 'c:coord').talkback;
    expect(view.target).toBe('run:run_0123456789ab');
  });

  it('renders disabled in fixture modes, hidden without the surface', () => {
    const ledger = new LifecycleLedger();
    ledger.talkback = true;
    const demo = state([node({})]);
    (demo as { mode: string }).mode = 'demo';
    const view = ledger.viewFor(demo, 'w:term_aaa').talkback;
    expect(view.visible).toBe(true);
    expect(view.disabledReason).toContain('no live channels');
    expect(view.target).toBeNull();

    const noSurface = new LifecycleLedger();
    expect(noSurface.viewFor(demo, 'w:term_aaa').talkback.visible).toBe(false);
    expect(noSurface.viewFor(state([node({})]), null).talkback.visible).toBe(false);
  });
});
