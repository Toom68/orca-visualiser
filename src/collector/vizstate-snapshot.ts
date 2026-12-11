import type { VizState } from '../shared/contract';

export const VIZSTATE_SNAPSHOT_SCHEMA_VERSION = 1 as const;
export const VIZSTATE_SNAPSHOT_INTERVAL_MS = 2_000;

export interface VizStateSnapshotMeta {
  schemaVersion: typeof VIZSTATE_SNAPSHOT_SCHEMA_VERSION;
  generatedAtMs: number;
  appVersion: string;
}

export interface VizStateSnapshotClock {
  now(): number;
}

export interface VizStateSnapshotTimers {
  setTimeout(handler: () => void, timeoutMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface CreateVizStateSnapshotterOptions {
  write(state: VizState): Promise<unknown>;
  clock?: VizStateSnapshotClock;
  timers?: VizStateSnapshotTimers;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

export interface VizStateSnapshotter {
  submit(state: VizState): void;
  stop(): void;
}

const DEFAULT_TIMERS: VizStateSnapshotTimers = {
  setTimeout(handler, timeoutMs) {
    return setTimeout(handler, timeoutMs);
  },
  clearTimeout(handle) {
    clearTimeout(handle as number);
  },
};

export function createVizStateSnapshotMeta(state: VizState, appVersion: string): VizStateSnapshotMeta {
  return {
    schemaVersion: VIZSTATE_SNAPSHOT_SCHEMA_VERSION,
    generatedAtMs: state.generatedAtMs,
    appVersion,
  };
}

/**
 * Serializes writes for the local vizstate cache. The newest state always wins:
 * updates during a throttle window or an in-flight write collapse into one trailing write.
 */
export function createVizStateSnapshotter(options: CreateVizStateSnapshotterOptions): VizStateSnapshotter {
  const clock = options.clock ?? { now: () => Date.now() };
  const timers = options.timers ?? DEFAULT_TIMERS;
  const intervalMs = options.intervalMs ?? VIZSTATE_SNAPSHOT_INTERVAL_MS;
  let lastWriteStartedAtMs: number | null = null;
  let pending: VizState | null = null;
  let timer: unknown = null;
  let inFlight = false;
  let stopped = false;

  function clearTimer(): void {
    if (timer !== null) {
      timers.clearTimeout(timer);
      timer = null;
    }
  }

  function schedule(delayMs: number): void {
    if (stopped || timer !== null || inFlight || !pending) {
      return;
    }
    timer = timers.setTimeout(() => {
      timer = null;
      flush();
    }, Math.max(0, delayMs));
  }

  function flush(): void {
    if (stopped || inFlight || !pending) {
      return;
    }
    const state = pending;
    pending = null;
    inFlight = true;
    lastWriteStartedAtMs = clock.now();
    Promise.resolve()
      .then(() => options.write(state))
      .catch((error) => {
        try {
          options.onError?.(error);
        } catch {
          // Snapshot persistence is observational; even error reporting must not affect the app.
        }
      })
      .finally(() => {
        inFlight = false;
        if (stopped || !pending) {
          return;
        }
        const elapsed = clock.now() - (lastWriteStartedAtMs ?? clock.now());
        schedule(Math.max(0, intervalMs - elapsed));
      });
  }

  return {
    submit(state: VizState): void {
      if (stopped) {
        return;
      }
      pending = state;
      if (inFlight) {
        return;
      }
      const elapsed = lastWriteStartedAtMs === null ? intervalMs : clock.now() - lastWriteStartedAtMs;
      if (elapsed >= intervalMs) {
        flush();
      } else {
        schedule(intervalMs - elapsed);
      }
    },
    stop(): void {
      stopped = true;
      pending = null;
      clearTimer();
    },
  };
}
