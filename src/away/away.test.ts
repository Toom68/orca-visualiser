import { describe, expect, it } from 'vitest';

import { AwayWatcher, type AwayInfo, type AwayTimers } from './away';

class FakeTimers implements AwayTimers {
  queue: { handler: () => void; ms: number }[] = [];
  setTimeout(handler: () => void, timeoutMs: number): unknown {
    const t = { handler, ms: timeoutMs };
    this.queue.push(t);
    return t;
  }
  clearTimeout(handle: unknown): void {
    this.queue = this.queue.filter((t) => t !== handle);
  }
  /** Fire the next scheduled callback. */
  flush(): void {
    const t = this.queue.shift();
    t?.handler();
  }
}

function makeWatcher(opts: {
  readings: (number | null)[];
  now?: number;
  timers?: FakeTimers;
  onReturn?: (info: AwayInfo) => void;
  onAway?: (sinceMs: number) => void;
}) {
  let now = opts.now ?? 100_000;
  const probe = async (): Promise<number | null> => opts.readings.shift() ?? null;
  const returns: AwayInfo[] = [];
  const aways: number[] = [];
  const watcher = new AwayWatcher({
    probe,
    clock: { now: () => now },
    timers: opts.timers,
    thresholdMs: 300_000,
    pollMs: 30_000,
    onReturn: (info) => {
      returns.push(info);
      opts.onReturn?.(info);
    },
    onAway: (since) => {
      aways.push(since);
      opts.onAway?.(since);
    },
  });
  return { watcher, returns, aways, setNow: (t: number) => (now = t) };
}

describe('AwayWatcher', () => {
  it('does nothing while idle stays below the threshold', async () => {
    const { watcher, aways } = makeWatcher({ readings: [12, 30, 120] });
    await watcher.tick();
    await watcher.tick();
    await watcher.tick();
    expect(watcher.away).toBe(false);
    expect(aways.length).toBe(0);
  });

  it('enters away at the threshold, estimating when you left', async () => {
    const { watcher, aways } = makeWatcher({ readings: [400], now: 1_000_000 });
    await watcher.tick();
    expect(watcher.away).toBe(true);
    expect(watcher.sinceMs).toBe(1_000_000 - 400_000);
    expect(aways).toEqual([600_000]);
  });

  it('reports the return with the full away window', async () => {
    const { watcher, returns, setNow } = makeWatcher({ readings: [400, 2], now: 1_000_000 });
    await watcher.tick();
    setNow(1_500_000);
    await watcher.tick();
    expect(watcher.away).toBe(false);
    expect(returns.length).toBe(1);
    expect(returns[0]!.awaySinceMs).toBe(600_000);
    expect(returns[0]!.awayMs).toBe(900_000);
  });

  it('a null probe cannot see — it neither enters nor cancels away', async () => {
    const { watcher, returns } = makeWatcher({ readings: [400, null, null, 3], now: 1_000_000 });
    await watcher.tick();
    expect(watcher.away).toBe(true);
    await watcher.tick();
    await watcher.tick();
    expect(watcher.away).toBe(true); // blindness is not presence
    await watcher.tick();
    expect(returns.length).toBe(1);
  });

  it('adopts the earlier estimate when a later reading reaches further back', async () => {
    const { watcher, setNow } = makeWatcher({ readings: [400, 460], now: 1_000_000 });
    await watcher.tick();
    expect(watcher.sinceMs).toBe(600_000);
    setNow(1_030_000);
    await watcher.tick();
    // 460 s idle at t=1_030_000 puts the last input at 570_000 — earlier wins.
    expect(watcher.sinceMs).toBe(570_000);
  });

  it('schedules polls through the injected timers once started', async () => {
    const timers = new FakeTimers();
    const { watcher, aways } = makeWatcher({ readings: [5, 500, 5], timers });
    watcher.start();
    expect(timers.queue.length).toBe(1);
    timers.flush();
    await Promise.resolve();
    await Promise.resolve();
    expect(timers.queue.length).toBe(1); // re-armed for the next poll
    timers.flush();
    await Promise.resolve();
    await Promise.resolve();
    expect(aways.length).toBe(1);
    watcher.stop();
    expect(timers.queue.length).toBe(0);
  });
});
