import { describe, expect, it } from 'vitest';

import { StallTracker, type WorkerStallObservation } from './stall';

function observation(overrides: Partial<WorkerStallObservation>): WorkerStallObservation {
  return {
    key: 'worker-1',
    state: 'working',
    stage: 'working',
    liveness: 'verified',
    settled: false,
    agentState: 'working',
    hasUnhandledMail: false,
    nowMs: 0,
    ...overrides,
  };
}

describe('stall detection', () => {
  it('flags stuck_starting only after starting continuously for more than 60 seconds', () => {
    const tracker = new StallTracker();
    expect(tracker.evaluate(observation({ state: 'starting', stage: 'awaiting_agent', nowMs: 0 }))).toBeNull();
    expect(tracker.evaluate(observation({ state: 'starting', stage: 'awaiting_agent', nowMs: 60_000 }))).toBeNull();
    const stall = tracker.evaluate(observation({ state: 'starting', stage: 'awaiting_agent', nowMs: 60_001 }));
    expect(stall?.kind).toBe('stuck_starting');
    expect(stall?.sinceMs).toBe(0);
  });

  it('resets the stuck_starting timer when the worker leaves starting', () => {
    const tracker = new StallTracker();
    tracker.evaluate(observation({ state: 'starting', stage: 'awaiting_agent', nowMs: 0 }));
    expect(tracker.evaluate(observation({ state: 'working', stage: 'working', nowMs: 30_000 }))).toBeNull();
    expect(tracker.evaluate(observation({ state: 'starting', stage: 'awaiting_agent', nowMs: 31_000 }))).toBeNull();
    expect(tracker.evaluate(observation({ state: 'starting', stage: 'awaiting_agent', nowMs: 91_000 }))).toBeNull();
    expect(tracker.evaluate(observation({ state: 'starting', stage: 'awaiting_agent', nowMs: 91_002 }))?.kind).toBe('stuck_starting');
  });

  it('flags unverifiable_with_mail for non-settled workers and clears when mail is handled', () => {
    const tracker = new StallTracker();
    const stall = tracker.evaluate(observation({ liveness: 'unverifiable', hasUnhandledMail: true, nowMs: 10 }));
    expect(stall?.kind).toBe('unverifiable_with_mail');
    expect(stall?.detail).toContain('mail queued');
    expect(tracker.evaluate(observation({ liveness: 'unverifiable', hasUnhandledMail: false, nowMs: 20 }))).toBeNull();
  });

  it('never flags settled workers with unverifiable liveness', () => {
    const tracker = new StallTracker();
    expect(tracker.evaluate(observation({ liveness: 'unverifiable', hasUnhandledMail: true, settled: true, nowMs: 0 }))).toBeNull();
    expect(tracker.evaluate(observation({ state: 'starting', stage: 'awaiting_agent', liveness: 'unverifiable', hasUnhandledMail: true, settled: true, nowMs: 120_000 }))).toBeNull();
  });

  it('flags mail_undelivered after 60 seconds with the agent idle and clears when resolved', () => {
    const tracker = new StallTracker();
    expect(tracker.evaluate(observation({ agentState: 'done', hasUnhandledMail: true, nowMs: 1_000 }))).toBeNull();
    expect(tracker.evaluate(observation({ agentState: 'done', hasUnhandledMail: true, nowMs: 61_000 }))).toBeNull();
    const stall = tracker.evaluate(observation({ agentState: 'done', hasUnhandledMail: true, nowMs: 61_001 }));
    expect(stall?.kind).toBe('mail_undelivered');
    expect(stall?.detail).toBe('mail queued 1 min, agent idle');
    expect(tracker.evaluate(observation({ agentState: 'working', hasUnhandledMail: true, nowMs: 62_000 }))).toBeNull();
  });

  it('does not flag mail_undelivered while the agent is still working', () => {
    const tracker = new StallTracker();
    tracker.evaluate(observation({ agentState: 'working', hasUnhandledMail: true, nowMs: 0 }));
    expect(tracker.evaluate(observation({ agentState: 'working', hasUnhandledMail: true, nowMs: 120_000 }))).toBeNull();
  });
});
