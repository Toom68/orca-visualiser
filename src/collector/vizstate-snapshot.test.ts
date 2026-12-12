import { describe, expect, it } from 'vitest';

import { CONTRACT_VERSION, type VizState } from '../shared/contract';
import {
  createVizStateSnapshotMeta,
  createVizStateSnapshotter,
  VIZSTATE_SNAPSHOT_INTERVAL_MS,
  VIZSTATE_SNAPSHOT_SCHEMA_VERSION,
} from './vizstate-snapshot';

class ManualClock {
  nowMs = 0;

  now(): number {
    return this.nowMs;
  }
}

class ManualTimers {
  private readonly jobs = new Map<number, { atMs: number; handler: () => void }>();
  private nextId = 1;

  constructor(private readonly clock: ManualClock) {}

  setTimeout(handler: () => void, timeoutMs: number): unknown {
    const id = this.nextId;
    this.nextId += 1;
    this.jobs.set(id, { atMs: this.clock.nowMs + timeoutMs, handler });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === 'number') {
      this.jobs.delete(handle);
    }
  }

  async advance(ms: number): Promise<void> {
    const target = this.clock.nowMs + ms;
    for (;;) {
      const job = [...this.jobs.entries()].map(([id, value]) => ({ id, ...value })).sort((left, right) => left.atMs - right.atMs || left.id - right.id)[0];
      if (!job || job.atMs > target) {
        break;
      }
      this.jobs.delete(job.id);
      this.clock.nowMs = job.atMs;
      job.handler();
      await flushMicrotasks();
    }
    this.clock.nowMs = target;
    await flushMicrotasks();
  }
}

async function flushMicrotasks(rounds = 20): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

function state(generatedAtMs: number): VizState {
  return {
    version: CONTRACT_VERSION,
    mode: 'live',
    generatedAtMs,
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
    sources: {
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
    },
  };
}

describe('vizstate snapshot meta', () => {
  it('has the compact schema version, generated-at and app version header', () => {
    expect(createVizStateSnapshotMeta(state(123456789), '0.1.0')).toEqual({
      schemaVersion: VIZSTATE_SNAPSHOT_SCHEMA_VERSION,
      generatedAtMs: 123456789,
      appVersion: '0.1.0',
    });
  });
});

describe('vizstate snapshot throttling', () => {
  it('writes the first state immediately and collapses a burst into one trailing latest write', async () => {
    const clock = new ManualClock();
    const timers = new ManualTimers(clock);
    const writes: number[] = [];
    const snapshotter = createVizStateSnapshotter({
      write: (next) => {
        writes.push(next.generatedAtMs);
        return Promise.resolve();
      },
      clock,
      timers,
    });

    snapshotter.submit(state(0));
    await flushMicrotasks();
    expect(writes).toEqual([0]);

    snapshotter.submit(state(100));
    clock.nowMs = 100;
    snapshotter.submit(state(200));
    clock.nowMs = 500;
    snapshotter.submit(state(300));
    await flushMicrotasks();
    expect(writes).toEqual([0]);

    await timers.advance(VIZSTATE_SNAPSHOT_INTERVAL_MS - 501);
    expect(writes).toEqual([0]);
    await timers.advance(1);
    expect(writes).toEqual([0, 300]);
    snapshotter.stop();
  });

  it('does not overlap writes and still emits the newest state after a slow write', async () => {
    const clock = new ManualClock();
    const timers = new ManualTimers(clock);
    const writes: number[] = [];
    const writeResolvers: Array<() => void> = [];
    const snapshotter = createVizStateSnapshotter({
      write: (next) => {
        writes.push(next.generatedAtMs);
        return new Promise<void>((resolve) => {
          writeResolvers.push(() => resolve());
        });
      },
      clock,
      timers,
    });

    snapshotter.submit(state(0));
    await flushMicrotasks();
    expect(writes).toEqual([0]);
    clock.nowMs = 2_100;
    snapshotter.submit(state(2_100));
    clock.nowMs = 2_200;
    snapshotter.submit(state(2_200));
    await timers.advance(10_000);
    expect(writes).toEqual([0]);

    writeResolvers[0]?.();
    await flushMicrotasks();
    await timers.advance(0);
    expect(writes).toEqual([0, 2_200]);
    snapshotter.stop();
  });

  it('reports write failure without throwing and accepts later states', async () => {
    const clock = new ManualClock();
    const timers = new ManualTimers(clock);
    const errors: unknown[] = [];
    const writes: number[] = [];
    let fail = true;
    const snapshotter = createVizStateSnapshotter({
      write: (next) => {
        if (fail) {
          return Promise.reject(new Error('disk busy'));
        }
        writes.push(next.generatedAtMs);
        return Promise.resolve();
      },
      clock,
      timers,
      onError: (error) => errors.push(error),
    });

    snapshotter.submit(state(0));
    await flushMicrotasks();
    expect(errors).toHaveLength(1);

    clock.nowMs = 2_000;
    fail = false;
    snapshotter.submit(state(2_000));
    await flushMicrotasks();
    expect(writes).toEqual([2_000]);
    snapshotter.stop();
  });
});
