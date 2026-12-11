import { describe, expect, it } from 'vitest';

import type { StreamMessage } from '../shared/contract';
import type { CollectorClock, CollectorTimers } from '../collector/collector';
import { createDemoSource } from './demo-source';

class ManualClock implements CollectorClock {
  nowMs = 0;

  now(): number {
    return this.nowMs;
  }
}

class ManualTimers implements CollectorTimers {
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
      const entry = [...this.jobs.entries()].sort((left, right) => left[1].atMs - right[1].atMs || left[0] - right[0])[0];
      if (!entry || entry[1].atMs > target) {
        break;
      }
      const [id, job] = entry;
      this.jobs.delete(id);
      this.clock.nowMs = job.atMs;
      job.handler();
      await flushMicrotasks();
    }
    this.clock.nowMs = target;
    await flushMicrotasks();
  }
}

async function flushMicrotasks(rounds = 35): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

describe('demo source', () => {
  it('runs the real collector pipeline through a scripted 90 second loop and emits every event family', async () => {
    const clock = new ManualClock();
    const timers = new ManualTimers(clock);
    const messages: StreamMessage[] = [];
    const source = createDemoSource({ clock, timers, random: () => 0 });
    expect(source.mode).toBe('demo');
    source.start((message) => messages.push(message));
    await timers.advance(100_000);
    source.stop();

    const events = messages.flatMap((message) => message.kind === 'events' ? message.events : []);
    const tags = new Set(events.map((event) => event.tag));
    for (const tag of ['START', 'SEND', 'ASK', 'REPLY', 'DONE', 'FAIL', 'STALL', 'COMMIT', 'TOOL'] as const) {
      expect(tags.has(tag), `expected ${tag} in ${[...tags].join(',')}`).toBe(true);
    }
    expect(events.some((event) => event.type === 'stall_detected')).toBe(true);
    expect(messages.some((message) => message.kind === 'snapshot' && message.state.mode === 'demo')).toBe(true);
  }, 20_000);

  it('falls back to its single scripted run when another run is pinned', async () => {
    const clock = new ManualClock();
    const timers = new ManualTimers(clock);
    const snapshots: Array<string | null> = [];
    const source = createDemoSource({ clock, timers, random: () => 0 });
    source.start((message) => {
      if (message.kind === 'snapshot') {
        snapshots.push(message.state.run?.id ?? null);
      }
    });
    await timers.advance(3_000);
    source.setPinnedRun('run_ffffffffffff');
    await timers.advance(1_000);
    source.stop();
    expect(snapshots.length).toBeGreaterThan(0);
    expect(snapshots.every((runId) => runId === 'run_91248c7282ea')).toBe(true);
  });
});
