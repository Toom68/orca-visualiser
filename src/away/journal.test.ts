import { describe, expect, it } from 'vitest';

import { CONTRACT_VERSION, type AgentNode, type HostInfo, type SourceName, type SourceStatus, type VizEvent, type VizState } from '../shared/contract';
import { AwayJournal, awayDuration, classifyEvent, composeDigest, isDigestWorthy, shortDuration, type DigestEntry } from './journal';

let seq = 0;

function ev(overrides: Partial<VizEvent> = {}): VizEvent {
  seq += 1;
  return {
    id: `ev_${seq}`,
    seq,
    atMs: 1_000,
    type: 'task_done',
    tag: 'DONE',
    agentId: 'w:one',
    targetId: null,
    text: 'worker one finished',
    ...overrides,
  };
}

function sources(): Record<SourceName, SourceStatus> {
  return {
    agents: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    runs: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    workers: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    tasks: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    inbox: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    terminals: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    remoteTerminals: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    environments: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    dispatches: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    memory: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    git: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
    devin: { ok: true, lastOkMs: null, lastError: null, latencyMs: null },
  };
}

function node(overrides: Partial<AgentNode> = {}): AgentNode {
  return {
    id: 'w:one',
    role: 'worker',
    agent: 'devin',
    model: null,
    title: 'worker one',
    state: 'working',
    rawState: 'working',
    liveness: 'verified',
    host: 'local',
    hostId: 'local',
    repo: 'repo',
    project: 'repo',
    workspace: 'workspace',
    worktreeId: 'repo::C:/repo/one',
    worktreePath: 'C:/repo/one',
    branch: 'main',
    terminal: 'term_one',
    paneKey: null,
    devinSessionId: null,
    dispatchIds: [],
    taskIds: [],
    currentTaskTitle: 'worker one',
    lastMessage: null,
    updatedAtMs: null,
    startedAtMs: 0,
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

function host(overrides: Partial<HostInfo> = {}): HostInfo {
  return {
    id: 'env:one',
    name: 'gpu box',
    local: false,
    state: 'live',
    lastOkMs: null,
    detail: null,
    ram: null,
    series: [],
    ...overrides,
  };
}

function state(overrides: Partial<VizState> = {}): VizState {
  return {
    version: CONTRACT_VERSION,
    mode: 'live',
    generatedAtMs: 0,
    run: null,
    runs: [],
    pinnedRunId: null,
    coordinator: null,
    agents: [],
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
    hosts: [],
    markers: [],
    machine: null,
    sources: sources(),
    ...overrides,
  };
}

function entry(overrides: Partial<DigestEntry> = {}): DigestEntry {
  seq += 1;
  return {
    key: `k:${seq}`,
    kind: 'finished',
    atMs: 1_000,
    agentId: `w:${seq}`,
    label: `agent ${seq}`,
    noun: 'worker',
    detail: '',
    resolvedMs: null,
    srcId: `src_${seq}`,
    ...overrides,
  };
}

describe('classifyEvent — the digest-worthy filter', () => {
  it('admits finishes, failures, stalls, questions, escalations, starts', () => {
    expect(classifyEvent(ev({ type: 'task_done' }))).toBe('finished');
    expect(classifyEvent(ev({ type: 'task_failed', tag: 'FAIL' }))).toBe('failed');
    expect(classifyEvent(ev({ type: 'report' }))).toBe('finished');
    expect(classifyEvent(ev({ type: 'stall_detected', tag: 'STALL' }))).toBe('stalled');
    expect(classifyEvent(ev({ type: 'stall_cleared', tag: 'STATE' }))).toBe('recovered');
    expect(classifyEvent(ev({ type: 'agent_started', tag: 'START' }))).toBe('started');
    expect(classifyEvent(ev({ type: 'message_sent', tag: 'ASK', messageType: 'question' }))).toBe('asked');
    expect(classifyEvent(ev({ type: 'message_sent', tag: 'ASK', messageType: 'escalation' }))).toBe('escalated');
  });

  it('reads the state tail when the tag is only STATE', () => {
    expect(classifyEvent(ev({ type: 'state_changed', tag: 'STATE', text: 'worker one working -> done' }))).toBe('finished');
    expect(classifyEvent(ev({ type: 'state_changed', tag: 'STATE', text: 'worker one -> failed' }))).toBe('failed');
    expect(classifyEvent(ev({ type: 'state_changed', tag: 'STATE', text: 'worker one -> working' }))).toBeNull();
  });

  it('recognises user lifecycle pushes by their id', () => {
    expect(classifyEvent(ev({ id: 'lifecycle:park:w:one:1', type: 'state_changed', tag: 'STATE' }))).toBe('parked');
    expect(classifyEvent(ev({ id: 'lifecycle:resume:w:one:2', type: 'state_changed', tag: 'STATE' }))).toBe('resumed');
  });

  it('rejects mail chatter, tool calls, commits, routine transitions', () => {
    expect(isDigestWorthy(ev({ type: 'message_sent', tag: 'SEND', messageType: 'status' }))).toBe(false);
    expect(isDigestWorthy(ev({ type: 'message_sent', tag: 'REPLY', messageType: 'reply' }))).toBe(false);
    expect(isDigestWorthy(ev({ type: 'tool_call', tag: 'TOOL' }))).toBe(false);
    expect(isDigestWorthy(ev({ type: 'commit', tag: 'COMMIT' }))).toBe(false);
    expect(isDigestWorthy(ev({ type: 'person_message', tag: 'STATE' }))).toBe(false);
    expect(isDigestWorthy(ev({ type: 'task_started', tag: 'STATE' }))).toBe(false);
  });
});

describe('AwayJournal', () => {
  it('drops events that are not digest-worthy', () => {
    const j = new AwayJournal();
    j.pushEvents([ev({ type: 'tool_call', tag: 'TOOL' }), ev({ type: 'commit', tag: 'COMMIT' })]);
    expect(j.size).toBe(0);
  });

  it('dedupes the same fact arriving through different event shapes', () => {
    const j = new AwayJournal();
    j.pushEvents([
      ev({ type: 'task_done', agentId: 'w:one' }),
      ev({ type: 'state_changed', tag: 'DONE', agentId: 'w:one', text: 'worker one -> done' }),
      ev({ type: 'report', agentId: 'w:one', text: 'report: all green' }),
    ]);
    expect(j.size).toBe(1);
    expect(j.entriesSince(0)[0]!.kind).toBe('finished');
  });

  it('never counts the same event id twice', () => {
    const j = new AwayJournal();
    const e = ev({ type: 'task_failed', tag: 'FAIL', agentId: 'w:two' });
    j.pushEvents([e, e]);
    j.pushEvents([e]);
    expect(j.size).toBe(1);
  });

  it('folds stall_cleared into the open stall instead of a second fact', () => {
    const j = new AwayJournal();
    j.pushEvents([ev({ type: 'stall_detected', tag: 'STALL', agentId: 'w:one', atMs: 100 })]);
    j.pushEvents([ev({ type: 'stall_cleared', tag: 'STATE', agentId: 'w:one', atMs: 900 })]);
    expect(j.size).toBe(1);
    expect(j.entriesSince(0)[0]!.resolvedMs).toBe(900);
  });

  it('journals host unreachable/recovered transitions from state diffs', () => {
    const j = new AwayJournal();
    j.learnState(state({ hosts: [host({ state: 'live' })] }), 0);
    j.learnState(state({ hosts: [host({ state: 'unreachable' })] }), 5_000);
    expect(j.size).toBe(1);
    expect(j.entriesSince(0)[0]).toMatchObject({ kind: 'host_down', label: 'gpu box' });
    j.learnState(state({ hosts: [host({ state: 'live' })] }), 9_000);
    expect(j.entriesSince(0)[0]!.resolvedMs).toBe(9_000);
  });

  it('ignores the local host and hosts unreachable at first sight', () => {
    const j = new AwayJournal();
    j.learnState(state({ hosts: [host({ id: 'local', name: 'this machine', local: true, state: 'live' }), host({ state: 'unreachable' })] }), 0);
    expect(j.size).toBe(0);
  });

  it('journals a run closing', () => {
    const j = new AwayJournal();
    j.learnState(state({ runs: [{ id: 'run_1', objective: 'ship it' }] }), 0);
    j.learnState(state({ runs: [] }), 4_000);
    expect(j.entriesSince(0)[0]).toMatchObject({ kind: 'run_closed', label: 'ship it' });
  });

  it('learns labels from snapshots and keeps them fresh', () => {
    const j = new AwayJournal();
    j.pushEvents([ev({ type: 'task_done', agentId: 'w:one' })]);
    j.learnState(state({ agents: [node({ id: 'w:one', title: 'painted name' })] }), 0);
    const e = j.entriesSince(0)[0]!;
    expect(e.label).not.toBe('');
    expect(e.noun).toBe('worker');
  });

  it('entriesSince keeps entries resolved inside the window', () => {
    const j = new AwayJournal();
    j.pushEvents([ev({ type: 'stall_detected', tag: 'STALL', agentId: 'w:one', atMs: 100 })]);
    j.pushEvents([ev({ type: 'stall_cleared', tag: 'STATE', agentId: 'w:one', atMs: 9_000 })]);
    expect(j.entriesSince(5_000).length).toBe(1); // stall predates the window, recovery inside it
    expect(j.entriesSince(10_000).length).toBe(0);
  });

  it('caps the ring buffer', () => {
    const j = new AwayJournal();
    const events: VizEvent[] = [];
    for (let i = 0; i < 1_010; i++) events.push(ev({ type: 'agent_started', tag: 'START', agentId: `w:${i}` }));
    j.pushEvents(events);
    expect(j.size).toBe(1_000);
  });

  it('reset clears everything', () => {
    const j = new AwayJournal();
    j.pushEvents([ev({ type: 'task_done' })]);
    j.learnState(state({ hosts: [host()] }), 0);
    j.reset();
    expect(j.size).toBe(0);
    j.learnState(state({ hosts: [host({ state: 'unreachable' })] }), 0);
    expect(j.size).toBe(0); // baseline relearned — no phantom transition
  });
});

describe('composeDigest', () => {
  it('groups by kind into honest counts with clickable names', () => {
    const lines = composeDigest(
      [
        entry({ kind: 'finished', agentId: 'w:1', label: 'alpha' }),
        entry({ kind: 'finished', agentId: 'w:2', label: 'beta' }),
        entry({ kind: 'failed', agentId: 'w:3', label: 'gamma' }),
      ],
      10_000,
    );
    expect(lines.map((l) => l.phrase)).toEqual(['1 worker failed', '2 workers finished']);
    expect(lines[0]!.tone).toBe('bad');
    expect(lines[1]!.names.map((n) => n.agentId)).toEqual(['w:1', 'w:2']);
  });

  it('puts things still waiting on you first', () => {
    const lines = composeDigest(
      [
        entry({ kind: 'finished' }),
        entry({ kind: 'stalled', resolvedMs: null }),
        entry({ kind: 'asked', detail: 'which branch?' }),
      ],
      10_000,
    );
    expect(lines[0]!.phrase).toContain('asked a question');
    expect(lines[1]!.phrase).toContain('stalled');
    expect(lines[1]!.detail).toBe('still waiting');
    expect(lines[2]!.phrase).toContain('finished');
  });

  it('reads park/resume as things you did', () => {
    const lines = composeDigest([entry({ kind: 'parked', label: 'alpha', agentId: 'w:1' })], 10_000);
    expect(lines[0]!.phrase).toBe('you parked');
    expect(lines[0]!.names[0]!.label).toBe('alpha');
  });

  it('says a resolved outage as recovery, an open one as still down', () => {
    const lines = composeDigest(
      [
        entry({ kind: 'host_down', label: 'gpu box', atMs: 0, resolvedMs: null }),
        entry({ kind: 'host_down', label: 'nas', atMs: 0, resolvedMs: 4_000 }),
      ],
      20_000,
    );
    expect(lines[0]!.detail).toBe('still down');
    expect(lines[0]!.tone).toBe('bad');
    expect(lines[1]!.detail).toBe('recovered');
    expect(lines[1]!.tone).toBe('good');
  });

  it('collapses overflow into an "…and N more" line', () => {
    const entries: DigestEntry[] = [];
    for (let i = 0; i < 6; i++) entries.push(entry({ kind: 'host_down', label: `host ${i}`, atMs: i, resolvedMs: null }));
    for (let i = 0; i < 4; i++) entries.push(entry({ kind: 'host_back', label: `h${i}`, atMs: i }));
    const lines = composeDigest(entries, 10_000);
    expect(lines.length).toBe(9);
    expect(lines[8]!.phrase).toBe('…and 2 more');
  });
});

describe('duration copy', () => {
  it('shortDuration is compact', () => {
    expect(shortDuration(40_000)).toBe('<1 min');
    expect(shortDuration(20 * 60_000)).toBe('20 min');
    expect(shortDuration(65 * 60_000)).toBe('1 h 5 min');
  });

  it('awayDuration is the dot-matrix header unit', () => {
    expect(awayDuration(47 * 60_000)).toBe('47 MIN');
    expect(awayDuration(72 * 60_000)).toBe('1 H 12 MIN');
    expect(awayDuration(50 * 3_600_000)).toBe('2 D 2 H');
  });
});
