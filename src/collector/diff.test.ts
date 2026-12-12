import { describe, expect, it } from 'vitest';

import { CONTRACT_VERSION, PERSON_NODE_ID, type AgentNode, type BranchNode, type MessageEdge, type SourceName, type SourceStatus, type VizState } from '../shared/contract';
import { diffStates, resetDiffSequenceForTests } from './diff';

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
    dispatchIds: ['ctx_000000000001'],
    taskIds: ['task_000000000001'],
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

function branch(overrides: Partial<BranchNode> = {}): BranchNode {
  return {
    id: 'b:one',
    name: 'main',
    repo: 'repo',
    worktreePath: 'C:/repo/one',
    agentIds: ['w:one'],
    linesAdded: null,
    linesRemoved: null,
    filesChanged: null,
    commits: 1,
    lastCommit: { hash: 'abc123', subject: 'initial', atMs: 0 },
    ...overrides,
  };
}

function message(overrides: Partial<MessageEdge>): MessageEdge {
  return {
    id: 'msg_000000000001',
    type: 'status',
    fromId: 'w:one',
    toId: 'run:run_000000000001',
    fromRaw: 'term_one',
    toRaw: 'run:run_000000000001',
    subject: 'status update',
    preview: 'status preview',
    handled: true,
    priority: null,
    atMs: null,
    ...overrides,
  };
}

function state(overrides: Partial<VizState> = {}): VizState {
  return {
    version: CONTRACT_VERSION,
    mode: 'live',
    generatedAtMs: 0,
    run: { id: 'run_000000000001', objective: 'objective' },
    runs: [{ id: 'run_000000000001', objective: 'objective' }],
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

describe('diffStates', () => {
  it('emits exactly one STATE line for the first snapshot', () => {
    resetDiffSequenceForTests();
    const first = state({ agents: [node(), node({ id: 'w:two' }), node({ id: 'w:three' })] });
    const events = diffStates(null, first, 1_000);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ tag: 'STATE', type: 'state_changed', text: 'attached to run_000000000001: 3 workers', seq: 1 });
  });

  it('emits START for a new node and STATE for an ordinary state change', () => {
    const before = state({ agents: [node()] });
    const afterStart = state({ agents: [node(), node({ id: 'w:two', title: 'worker two' })] });
    expect(diffStates(before, afterStart, 2_000).map((event) => event.tag)).toContain('START');

    const afterState = state({ agents: [node({ state: 'waiting', rawState: 'waiting' })] });
    const stateEvents = diffStates(before, afterState, 2_000);
    expect(stateEvents.find((event) => event.type === 'state_changed')).toMatchObject({ tag: 'STATE', agentId: 'w:one' });
  });

  it('uses DONE and FAIL tags for terminal node state changes', () => {
    const before = state({ agents: [node()] });
    expect(diffStates(before, state({ agents: [node({ state: 'done' })] }), 2_000)[0]).toMatchObject({ tag: 'DONE', type: 'state_changed' });
    expect(diffStates(before, state({ agents: [node({ state: 'failed' })] }), 2_000)[0]).toMatchObject({ tag: 'FAIL', type: 'state_changed' });
  });

  it('emits task_done and task_failed only on transitions into those statuses', () => {
    const task = { id: 'task_000000000001', title: 'do work', status: 'in_progress', dispatchId: 'ctx_000000000001', agentId: 'w:one' };
    const before = state({ agents: [node()], tasks: [task] });
    const done = diffStates(before, state({ agents: [node()], tasks: [{ ...task, status: 'completed' }] }), 2_000);
    expect(done.find((event) => event.type === 'task_done')).toMatchObject({ tag: 'DONE', taskId: task.id });
    const failed = diffStates(before, state({ agents: [node()], tasks: [{ ...task, status: 'failed' }] }), 2_000);
    expect(failed.find((event) => event.type === 'task_failed')).toMatchObject({ tag: 'FAIL', taskId: task.id });
  });

  it('maps new messages to SEND, ASK, REPLY, DONE and FAIL tags', () => {
    const before = state({ agents: [node()] });
    for (const [type, tag] of [['status', 'SEND'], ['question', 'ASK'], ['reply', 'REPLY'], ['worker_done', 'DONE'], ['escalation', 'FAIL']] as const) {
      const events = diffStates(before, state({ agents: [node()], messages: [message({ type })] }), 2_000);
      expect(events.find((event) => event.type === 'message_sent'), type).toMatchObject({ tag, messageId: message({}).id });
    }
  });

  it('adds a report event alongside a worker_done message event', () => {
    const before = state({ agents: [node()] });
    const events = diffStates(before, state({ agents: [node()], messages: [message({ type: 'worker_done' })] }), 2_000);
    expect(events.filter((event) => event.messageId === message({}).id).map((event) => event.type)).toEqual(['message_sent', 'report']);
  });

  it('emits STALL when a stall appears and when it clears', () => {
    const stall = { kind: 'stuck_starting' as const, sinceMs: 0, detail: 'starting for 2 min' };
    const before = state({ agents: [node()] });
    const detected = diffStates(before, state({ agents: [node({ stall })] }), 2_000);
    expect(detected.find((event) => event.type === 'stall_detected')).toMatchObject({ tag: 'STALL', agentId: 'w:one' });
    const cleared = diffStates(state({ agents: [node({ stall })] }), before, 3_000);
    expect(cleared.find((event) => event.type === 'stall_cleared')).toMatchObject({ tag: 'STALL', agentId: 'w:one' });
  });

  it('emits COMMIT when the branch head changes', () => {
    const before = state({ agents: [node()], branches: [branch()] });
    const after = state({ agents: [node()], branches: [branch({ commits: 2, lastCommit: { hash: 'def456', subject: 'second', atMs: 1 } })] });
    const events = diffStates(before, after, 2_000);
    expect(events.find((event) => event.type === 'commit')).toMatchObject({ tag: 'COMMIT', branchId: 'b:one' });
  });

  it('aggregates new tool calls into one TOOL event per node with the dominant kind', () => {
    const before = state({ agents: [node({ tools: { edit: 1, exec: 1, search: 0, other: 0 } })] });
    const after = state({ agents: [node({ tools: { edit: 4, exec: 3, search: 1, other: 0 } })] });
    const events = diffStates(before, after, 2_000);
    const tool = events.find((event) => event.type === 'tool_call');
    expect(tool).toMatchObject({ tag: 'TOOL', agentId: 'w:one', toolKind: 'edit', text: 'edit x3 · exec x2 · search x1' });
  });

  it('uses deterministic event ids and monotonically increasing sequence numbers', () => {
    const before = state({ agents: [node()] });
    const after = state({ agents: [node(), node({ id: 'w:two' })] });
    const first = diffStates(before, after, 2_000);
    const second = diffStates(before, after, 2_000);
    expect(first.map((event) => event.id)).toEqual(second.map((event) => event.id));
    const many = diffStates(before, state({
      agents: [node(), node({ id: 'w:two' })],
      messages: [message({ type: 'question' })],
    }), 2_000);
    expect(many.map((event) => event.seq)).toEqual([...many.map((event) => event.seq)].sort((a, b) => a - b));
    expect(new Set(many.map((event) => event.seq)).size).toBe(many.length);
  });
});


describe('person message events', () => {
  it('emits person-to-agent and agent-to-person packet events from retained dialogue rows', () => {
    resetDiffSequenceForTests();
    const before = state({ agents: [node()] });
    const after = state({
      agents: [node()],
      personActivity: [
        { id: 'person:20', sessionId: 'session-live', role: 'user', atMs: 1_500, agentId: 'w:one' },
        { id: 'person:21', sessionId: 'session-live', role: 'assistant', atMs: 1_800, agentId: 'w:one' },
      ],
    });
    const events = diffStates(before, after, 2_000).filter((event) => event.type === 'person_message');
    expect(events[0]).toMatchObject({ agentId: PERSON_NODE_ID, targetId: 'w:one', tag: 'SEND', atMs: 1_500 });
    expect(events[1]).toMatchObject({ agentId: 'w:one', targetId: PERSON_NODE_ID, tag: 'REPLY', atMs: 1_800 });
  });
});
