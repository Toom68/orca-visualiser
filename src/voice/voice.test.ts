import { describe, expect, it } from 'vitest';

import type { AgentNode, FeedTag, VizEvent, VizState } from '../shared/contract';
import { announcementForEvent, composeUtterance, createVoice, mergeUtterance, type Announcement } from './voice';
import type { VoiceEngine } from './engine';

let seq = 0;
function ev(tag: FeedTag, overrides: Partial<VizEvent> = {}): VizEvent {
  seq += 1;
  return {
    id: `e${seq}`,
    seq,
    atMs: 0,
    type: 'state_changed',
    tag,
    agentId: 'agent-1',
    targetId: null,
    text: '',
    ...overrides,
  };
}

function node(overrides: Partial<AgentNode> = {}): AgentNode {
  return {
    id: 'agent-1',
    role: 'worker',
    agent: 'devin',
    model: null,
    title: null,
    state: 'working',
    rawState: null,
    liveness: null,
    host: 'local',
    hostId: 'local',
    repo: null,
    project: 'Trading bot',
    workspace: null,
    worktreeId: null,
    worktreePath: null,
    branch: null,
    terminal: null,
    paneKey: null,
    devinSessionId: null,
    dispatchIds: [],
    taskIds: [],
    currentTaskTitle: null,
    lastMessage: null,
    updatedAtMs: null,
    startedAtMs: null,
    memoryBytes: null,
    cpuPercent: null,
    tools: null,
    tokens: null,
    spendUsd: null,
    unhandledMail: 0,
    stall: null,
    ...overrides,
  };
}

function state(agents: AgentNode[] = [], hosts: VizState['hosts'] = []): VizState {
  return {
    version: 1,
    mode: 'live',
    generatedAtMs: 0,
    run: null,
    runs: [],
    pinnedRunId: null,
    coordinator: null,
    agents,
    branches: [],
    tasks: [],
    messages: [],
    personActivity: [],
    latestReport: null,
    stats: {
      agentsRunningInRun: 0,
      agentsTotalInRun: 0,
      agentsRunning: 0,
      agentsTotal: 0,
      openTasks: 0,
      completedTasks: 0,
      failedTasks: 0,
      messagesPerMinute: null,
      ram: null,
      spend: null,
    },
    ramSeries: [],
    hosts,
    markers: [],
    machine: null,
    sources: {} as VizState['sources'],
  };
}

describe('announcementForEvent', () => {
  it('announces DONE, FAIL and STALL', () => {
    expect(announcementForEvent(ev('DONE'))?.kind).toBe('done');
    expect(announcementForEvent(ev('FAIL'))?.kind).toBe('fail');
    expect(announcementForEvent(ev('STALL', { type: 'stall_detected' }))?.kind).toBe('stall');
    expect(announcementForEvent(ev('STALL', { type: 'stall_cleared' }))?.kind).toBe('clear');
  });

  it('announces only lifecycle-meaning STATE events', () => {
    expect(announcementForEvent(ev('STATE', { text: 'Claude — parked by user — terminal closed' }))?.kind).toBe('parked');
    expect(announcementForEvent(ev('STATE', { text: 'Claude — resumed by user — new terminal' }))?.kind).toBe('resumed');
    expect(announcementForEvent(ev('STATE', { text: 'Claude — focus failed — no window' }))?.kind).toBe('focus');
    expect(announcementForEvent(ev('STATE', { text: 'Claude — cannot focus in Orca — no bridge' }))?.kind).toBe('focus');
    expect(announcementForEvent(ev('STATE', { text: 'attached to run_1: 3 workers' }))).toBeNull();
    expect(announcementForEvent(ev('STATE', { text: 'Claude — focused in Orca' }))).toBeNull();
    expect(announcementForEvent(ev('STATE', { type: 'agent_stopped', text: 'worker left' }))).toBeNull();
  });

  it('never announces chatter tags', () => {
    for (const tag of ['START', 'SEND', 'ASK', 'REPLY', 'COMMIT', 'TOOL'] as FeedTag[]) {
      expect(announcementForEvent(ev(tag)), tag).toBeNull();
    }
  });
});

describe('composeUtterance', () => {
  it('speaks agent + project in fewest words', () => {
    const s = state([node({ project: 'Trading bot' })]);
    expect(composeUtterance({ kind: 'done', agentId: 'agent-1', key: 'k', detail: null }, s)).toBe('Worker finished. Trading bot.');
    expect(composeUtterance({ kind: 'fail', agentId: 'agent-1', key: 'k', detail: null }, s)).toBe('Worker failed. Trading bot.');
    expect(composeUtterance({ kind: 'stall', agentId: 'agent-1', key: 'k', detail: null }, s)).toBe('An agent is stuck in Trading bot.');
  });

  it('degrades honestly with no state', () => {
    expect(composeUtterance({ kind: 'done', agentId: 'agent-1', key: 'k', detail: null }, null)).toBe('An agent finished.');
    expect(composeUtterance({ kind: 'focus', agentId: 'agent-1', key: 'k', detail: null }, null)).toBe('Focus failed.');
  });

  it('uses short agent names for lifecycle ops', () => {
    const s = state([node({ agent: 'claude' })]);
    expect(composeUtterance({ kind: 'parked', agentId: 'agent-1', key: 'k', detail: null }, s)).toBe('Claude parked.');
    expect(composeUtterance({ kind: 'resumed', agentId: 'agent-1', key: 'k', detail: null }, s)).toBe('Claude resumed.');
  });

  it('names hosts', () => {
    expect(composeUtterance({ kind: 'host', agentId: null, key: 'host:x', detail: 'Downstairs' }, null)).toBe(
      'Downstairs is unreachable.',
    );
  });

  it('stays under ~8 words', () => {
    const s = state([node({ project: 'A Very Long Project Name Indeed' })]);
    const all: Announcement[] = [
      { kind: 'done', agentId: 'agent-1', key: '1', detail: null },
      { kind: 'fail', agentId: 'agent-1', key: '2', detail: null },
      { kind: 'stall', agentId: 'agent-1', key: '3', detail: null },
      { kind: 'parked', agentId: 'agent-1', key: '4', detail: null },
      { kind: 'host', agentId: null, key: '5', detail: 'Downstairs' },
    ];
    for (const a of all) {
      expect(composeUtterance(a, s).split(' ').length, composeUtterance(a, s)).toBeLessThanOrEqual(9);
    }
  });
});

describe('mergeUtterance', () => {
  const s = state([node(), node({ id: 'agent-2' })]);
  it('merges same-kind announcements into a count', () => {
    const items: Announcement[] = [
      { kind: 'done', agentId: 'agent-1', key: 'a', detail: null },
      { kind: 'done', agentId: 'agent-2', key: 'b', detail: null },
    ];
    expect(mergeUtterance(items, s)).toBe('Two workers finished.');
  });

  it('merges mixed kinds into one sentence', () => {
    const items: Announcement[] = [
      { kind: 'done', agentId: 'agent-1', key: 'a', detail: null },
      { kind: 'fail', agentId: 'agent-2', key: 'b', detail: null },
    ];
    expect(mergeUtterance(items, s)).toBe('One finished, one failed.');
  });

  it('collapses an over-long queue into a digest', () => {
    const items: Announcement[] = [
      { kind: 'done', agentId: 'a1', key: 'a', detail: null },
      { kind: 'done', agentId: 'a2', key: 'b', detail: null },
      { kind: 'fail', agentId: 'a3', key: 'c', detail: null },
      { kind: 'stall', agentId: 'a4', key: 'd', detail: null },
    ];
    expect(mergeUtterance(items, s)).toBe('Several updates. Two finished, one failed, one stuck.');
  });
});

describe('voice controller', () => {
  function make(overrides: Partial<Parameters<typeof createVoice>[0]> = {}) {
    const spoken: string[] = [];
    let nowMs = 0;
    let scheduled: { fn: () => void; ms: number } | null = null;
    const engine: VoiceEngine = { kind: 'webspeech', speak: (text) => spoken.push(text), cancel: () => {} };
    const voice = createVoice({
      embed: false,
      bridge: null,
      engine,
      settings: { enabled: true, volume: 0.8 },
      now: () => nowMs,
      schedule: (fn, ms) => {
        scheduled = { fn, ms };
        return 1;
      },
      unschedule: () => {
        scheduled = null;
      },
      settleMs: 0,
      ...overrides,
    });
    const advance = (ms: number): void => {
      nowMs += ms;
      if (scheduled) {
        const fn = scheduled.fn;
        scheduled = null;
        fn();
      }
    };
    return { voice, spoken, advance };
  }

  it('stays silent during the settle window and speaks fresh events', () => {
    const { voice, spoken, advance } = make({ settleMs: 10_000 });
    voice.pushEvents([ev('DONE', { atMs: 5_000, text: 'task done' })]);
    advance(20_000);
    expect(spoken).toHaveLength(0);
    voice.pushEvents([ev('DONE', { atMs: 21_000, text: 'task done', agentId: 'a2' })]);
    advance(0);
    expect(spoken).toEqual(['An agent finished.']);
    voice.destroy();
  });

  it('rate limits: a second burst waits 8s and merges', () => {
    const { voice, spoken, advance } = make();
    voice.pushEvents([ev('DONE', { atMs: 100 })]);
    advance(0);
    expect(spoken).toEqual(['An agent finished.']);
    // Two more events inside the window must not speak immediately.
    voice.pushEvents([ev('DONE', { atMs: 200, agentId: 'b1' }), ev('DONE', { atMs: 300, agentId: 'b2' })]);
    expect(spoken).toHaveLength(1);
    advance(8_000);
    expect(spoken).toEqual(['An agent finished.', 'Two workers finished.']);
    voice.destroy();
  });

  it('dedups the same announcement for the same agent within 5 minutes', () => {
    const { voice, spoken, advance } = make();
    voice.pushEvents([ev('DONE', { atMs: 100 })]);
    advance(0);
    advance(8_000);
    voice.pushEvents([ev('DONE', { atMs: 20_000 })]);
    advance(8_000);
    // Same agent + same kind inside the dedup window: suppressed.
    expect(spoken).toHaveLength(1);
    voice.destroy();
  });

  it('speaks again after the dedup window', () => {
    const { voice, spoken, advance } = make();
    voice.pushEvents([ev('DONE', { atMs: 100 })]);
    advance(0);
    advance(300_100);
    voice.pushEvents([ev('DONE', { atMs: 300_100 })]);
    advance(8_000);
    expect(spoken).toHaveLength(2);
    voice.destroy();
  });

  it('collapses a flooding queue into a digest utterance', () => {
    const { voice, spoken, advance } = make();
    voice.pushEvents([ev('DONE', { atMs: 100 })]);
    advance(0);
    voice.pushEvents([
      ev('DONE', { atMs: 20_000, agentId: 'w1' }),
      ev('DONE', { atMs: 20_000, agentId: 'w2' }),
      ev('FAIL', { atMs: 20_000, agentId: 'w3' }),
      ev('STALL', { atMs: 20_000, agentId: 'w4', type: 'stall_detected' }),
    ]);
    advance(8_000);
    expect(spoken[1]).toBe('Several updates. Two finished, one failed, one stuck.');
    voice.destroy();
  });

  it('announces a host going unreachable once', () => {
    const { voice, spoken, advance } = make();
    const hosts = (s: 'live' | 'stale' | 'unreachable') => [
      { id: 'local', name: 'this machine', local: true, state: 'live' as const, lastOkMs: 1, detail: null, ram: null, series: [] },
      { id: 'env2', name: 'Downstairs', local: false, state: s, lastOkMs: 1, detail: null, ram: null, series: [] },
    ];
    voice.setState(state([], hosts('live'))); // seed — no announcement
    voice.setState(state([], hosts('unreachable')));
    advance(0);
    expect(spoken).toEqual(['Downstairs is unreachable.']);
    voice.setState(state([], hosts('unreachable'))); // steady state — silent
    voice.setState(state([], hosts('live')));
    advance(8_000);
    expect(spoken).toHaveLength(1);
    voice.destroy();
  });

  it('the master switch silences everything', () => {
    const { voice, spoken, advance } = make();
    voice.setEnabled(false);
    voice.pushEvents([ev('DONE', { atMs: 100 })]);
    advance(8_000);
    expect(spoken).toHaveLength(0);
    voice.destroy();
  });

  it('embed never speaks', () => {
    const { voice, spoken, advance } = make({ embed: true });
    voice.pushEvents([ev('DONE', { atMs: 100 })]);
    voice.setState(state());
    advance(8_000);
    expect(spoken).toHaveLength(0);
    voice.destroy();
  });
});
