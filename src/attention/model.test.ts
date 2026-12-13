import { describe, expect, it } from 'vitest';

import type { AgentNode, AgentState, Stall } from '../shared/contract';
import { AttentionTracker, evaluateAttention, emptyAttentionRecord, rollupAttention, type NodeAttentionRecord } from './model';

interface Probe {
  state: AgentState;
  stall?: Stall | null;
  unhandledMail?: number;
}

function evalSeq(record: NodeAttentionRecord | null, steps: Probe[], startMs = 0) {
  let rec = record ?? emptyAttentionRecord();
  const signals = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const out = evaluateAttention(rec, { state: step.state, stall: step.stall ?? null, unhandledMail: step.unhandledMail ?? 0 }, startMs + i * 1000);
    rec = out.record;
    signals.push(out.signal);
  }
  return { record: rec, signals };
}

const STALL: Stall = { kind: 'stuck_starting', sinceMs: 100, detail: 'starting for 2 min' };

function node(id: string, overrides: Partial<AgentNode> = {}): AgentNode {
  return {
    id,
    role: 'worker',
    agent: 'devin',
    model: null,
    title: null,
    state: 'idle',
    rawState: null,
    liveness: null,
    host: 'local',
    hostId: 'local',
    repo: null,
    project: null,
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

function stateOf(...agents: AgentNode[]): { agents: AgentNode[]; coordinator: AgentNode | null } {
  return { agents, coordinator: null };
}

describe('attention evaluation', () => {
  it('flags a stalled node as stalled, always loudest', () => {
    const { signals } = evalSeq(null, [{ state: 'working', stall: STALL, unhandledMail: 3 }]);
    expect(signals[0]).toEqual({ kind: 'stalled', sinceMs: 100 });
  });

  it('flags a failed node until it leaves failed', () => {
    const { signals } = evalSeq(null, [{ state: 'working' }, { state: 'failed' }, { state: 'failed' }, { state: 'idle' }]);
    expect(signals[0]).toBeNull();
    expect(signals[1]?.kind).toBe('failed');
    expect(signals[2]?.kind).toBe('failed');
    expect(signals[3]).toBeNull();
  });

  it('flags unhandled mail at any state', () => {
    const { signals } = evalSeq(null, [{ state: 'working', unhandledMail: 2 }, { state: 'idle', unhandledMail: 2 }]);
    expect(signals[0]?.kind).toBe('mail');
    expect(signals[1]?.kind).toBe('mail');
  });

  it('flags a node waiting on a human answer as mail, re-arming per stretch', () => {
    const { signals } = evalSeq(null, [
      { state: 'working' },
      { state: 'waiting' },
      { state: 'waiting' },
      { state: 'working' },
      { state: 'waiting' },
    ]);
    expect(signals[0]).toBeNull();
    expect(signals[1]?.kind).toBe('mail');
    expect(signals[2]?.kind).toBe('mail');
    expect(signals[3]).toBeNull();
    // A fresh waiting stretch is a new question — it asks again.
    expect(signals[4]?.kind).toBe('mail');
  });

  it('fires finished only on a transition to done/idle after observed work', () => {
    // working -> done fires; staying done does not refire.
    const first = evalSeq(null, [{ state: 'working' }, { state: 'done' }, { state: 'done' }]);
    expect(first.signals[0]).toBeNull();
    expect(first.signals[1]?.kind).toBe('finished');
    expect(first.signals[1]?.sinceMs).toBe(1000);
    expect(first.signals[2]?.kind).toBe('finished');
  });

  it('never fires finished for a node that was never observed working', () => {
    // The craft: a terminal at a prompt all day is not attention-worthy.
    const { signals } = evalSeq(null, [{ state: 'idle' }, { state: 'idle' }, { state: 'done' }]);
    expect(signals.every((s) => s === null)).toBe(true);
  });

  it('does not fire finished when a node first appears already done', () => {
    const { signals } = evalSeq(null, [{ state: 'done' }]);
    expect(signals[0]).toBeNull();
  });

  it('fires finished on working -> idle and working -> waiting -> done', () => {
    const viaIdle = evalSeq(null, [{ state: 'working' }, { state: 'idle' }]);
    expect(viaIdle.signals[1]?.kind).toBe('finished');
    const viaWaiting = evalSeq(null, [{ state: 'working' }, { state: 'waiting' }, { state: 'done' }]);
    expect(viaWaiting.signals[2]?.kind).toBe('finished');
  });

  it('clears the finished signal when the node goes back to work', () => {
    const { signals } = evalSeq(null, [{ state: 'working' }, { state: 'done' }, { state: 'working' }]);
    expect(signals[2]).toBeNull();
  });

  it('refires finished for a second completed work stretch', () => {
    const { signals } = evalSeq(null, [
      { state: 'working' },
      { state: 'done' },
      { state: 'working' },
      { state: 'done' },
    ]);
    expect(signals[1]?.kind).toBe('finished');
    expect(signals[3]?.kind).toBe('finished');
  });

  it('orders stalled > failed > mail > finished', () => {
    const { signals } = evalSeq(null, [{ state: 'failed', stall: STALL, unhandledMail: 2 }]);
    expect(signals[0]?.kind).toBe('stalled');
    const noStall = evalSeq(null, [{ state: 'failed', unhandledMail: 2 }]);
    expect(noStall.signals[0]?.kind).toBe('failed');
    const justMail = evalSeq(null, [{ state: 'working', unhandledMail: 2 }]);
    expect(justMail.signals[0]?.kind).toBe('mail');
  });
});

describe('acknowledgment', () => {
  it('selecting a node clears failed, mail and finished — never stall', () => {
    const tracker = new AttentionTracker();
    const n = node('a');
    n.state = 'working';
    tracker.update(stateOf(n), 0);
    n.state = 'failed';
    n.unhandledMail = 2;
    tracker.update(stateOf(n), 1000);
    expect(tracker.signals.get('a')?.kind).toBe('failed');
    tracker.acknowledge('a');
    expect(tracker.signals.has('a')).toBe(false);
    // The same failure keeps asking again only after it recovers and refails.
    tracker.update(stateOf(n), 2000);
    expect(tracker.signals.has('a')).toBe(false);
    n.state = 'working';
    tracker.update(stateOf(n), 3000);
    n.state = 'failed';
    tracker.update(stateOf(n), 4000);
    expect(tracker.signals.get('a')?.kind).toBe('failed');
  });

  it('keeps a stalled node asking after acknowledgment until the stall clears', () => {
    const tracker = new AttentionTracker();
    const n = node('a', { state: 'working', stall: STALL, unhandledMail: 2 });
    tracker.update(stateOf(n), 0);
    tracker.acknowledge('a');
    expect(tracker.signals.get('a')?.kind).toBe('stalled');
    n.stall = null;
    n.unhandledMail = 0;
    tracker.update(stateOf(n), 1000);
    expect(tracker.signals.has('a')).toBe(false);
  });

  it('mail acknowledgment is count-addressed: a changed count asks again', () => {
    const tracker = new AttentionTracker();
    const n = node('a', { state: 'waiting', unhandledMail: 2 });
    tracker.update(stateOf(n), 0);
    tracker.acknowledge('a');
    tracker.update(stateOf(n), 500);
    expect(tracker.signals.has('a')).toBe(false);
    n.unhandledMail = 3;
    tracker.update(stateOf(n), 1000);
    expect(tracker.signals.get('a')?.kind).toBe('mail');
    tracker.acknowledge('a');
    n.unhandledMail = 0;
    tracker.update(stateOf(n), 1500);
    expect(tracker.signals.has('a')).toBe(false);
    n.unhandledMail = 1;
    tracker.update(stateOf(n), 2000);
    expect(tracker.signals.get('a')?.kind).toBe('mail');
  });

  it('a waiting stretch stays quiet after ack until the node waits again', () => {
    const tracker = new AttentionTracker();
    const n = node('a', { state: 'waiting' });
    tracker.update(stateOf(n), 0);
    expect(tracker.signals.get('a')?.kind).toBe('mail');
    tracker.acknowledge('a');
    tracker.update(stateOf(n), 500);
    expect(tracker.signals.has('a')).toBe(false);
    n.state = 'working';
    tracker.update(stateOf(n), 1000);
    n.state = 'waiting';
    tracker.update(stateOf(n), 1500);
    expect(tracker.signals.get('a')?.kind).toBe('mail');
  });

  it('a finished node stays quiet after ack until it works and finishes again', () => {
    const tracker = new AttentionTracker();
    const n = node('a');
    n.state = 'working';
    tracker.update(stateOf(n), 0);
    n.state = 'done';
    tracker.update(stateOf(n), 1000);
    expect(tracker.signals.get('a')?.kind).toBe('finished');
    tracker.acknowledge('a');
    tracker.update(stateOf(n), 1500);
    expect(tracker.signals.has('a')).toBe(false);
    n.state = 'working';
    tracker.update(stateOf(n), 2000);
    n.state = 'done';
    tracker.update(stateOf(n), 3000);
    expect(tracker.signals.get('a')?.kind).toBe('finished');
  });
});

describe('priority ordering and rollup', () => {
  it('orders the director itinerary loudest first, oldest wins ties', () => {
    const tracker = new AttentionTracker();
    const stalled = node('s', { state: 'working', stall: { ...STALL, sinceMs: 900 } });
    const mail = node('m', { state: 'waiting', unhandledMail: 1 });
    const finished = node('f');
    const failed = node('x', { state: 'failed' });
    finished.state = 'working';
    tracker.update(stateOf(stalled, mail, finished, failed), 1000);
    finished.state = 'done';
    tracker.update(stateOf(stalled, mail, finished, failed), 2000);
    expect(tracker.ordered().map((e) => e.id)).toEqual(['s', 'x', 'm', 'f']);
  });

  it('rollup returns the loudest signal in the set', () => {
    expect(rollupAttention([])).toBeNull();
    expect(
      rollupAttention([
        { kind: 'finished', sinceMs: 1 },
        { kind: 'mail', sinceMs: 2 },
      ])?.kind,
    ).toBe('mail');
    expect(
      rollupAttention([
        { kind: 'mail', sinceMs: 2 },
        { kind: 'stalled', sinceMs: 9 },
      ])?.kind,
    ).toBe('stalled');
  });

  it('count includes every live signal; gone nodes are forgotten', () => {
    const tracker = new AttentionTracker();
    const a = node('a', { state: 'failed' });
    const b = node('b', { state: 'waiting', unhandledMail: 1 });
    tracker.update(stateOf(a, b), 0);
    expect(tracker.count).toBe(2);
    tracker.update(stateOf(a), 1000);
    expect(tracker.count).toBe(1);
    expect(tracker.signals.has('b')).toBe(false);
  });
});
