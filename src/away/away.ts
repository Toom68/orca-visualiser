/**
 * Away detection on the honest signal: OS-level input idle time, polled cheaply
 * (~30 s — never per frame). Away = idle beyond a fixed threshold; a return is
 * idle dropping back below it. While away, the first input event triggers an
 * early probe so the digest lands seconds after you sit down, not half a minute.
 *
 * An unavailable probe (null) is not treated as zero — it simply can't see.
 */

export const AWAY_THRESHOLD_MS = 5 * 60_000;
export const IDLE_POLL_MS = 30_000;

export type IdleProbe = () => Promise<number | null>;

export interface AwayClock {
  now(): number;
}

export interface AwayTimers {
  setTimeout(handler: () => void, timeoutMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface AwayInfo {
  /** Wall-clock estimate of when you left (now minus the idle the OS reported). */
  awaySinceMs: number;
  /** How long you were gone. Always >= the threshold — windows only exist past it. */
  awayMs: number;
}

export interface AwayWatcherOptions {
  probe: IdleProbe;
  clock?: AwayClock;
  timers?: AwayTimers;
  thresholdMs?: number;
  pollMs?: number;
  onReturn(info: AwayInfo): void;
  onAway?(sinceMs: number): void;
}

const DEFAULT_TIMERS: AwayTimers = {
  setTimeout: (h, ms) => setTimeout(h, ms),
  clearTimeout: (h) => clearTimeout(h as number),
};

export class AwayWatcher {
  private readonly probe: IdleProbe;
  private readonly clock: AwayClock;
  private readonly timers: AwayTimers;
  private readonly thresholdMs: number;
  private readonly pollMs: number;
  private awaySinceMs: number | null = null;
  private probing = false;
  private running = false;
  private timer: unknown = null;
  private wakeTimer: unknown = null;

  constructor(private opts: AwayWatcherOptions) {
    this.probe = opts.probe;
    this.clock = opts.clock ?? { now: () => Date.now() };
    this.timers = opts.timers ?? DEFAULT_TIMERS;
    this.thresholdMs = opts.thresholdMs ?? AWAY_THRESHOLD_MS;
    this.pollMs = opts.pollMs ?? IDLE_POLL_MS;
  }

  get away(): boolean {
    return this.awaySinceMs !== null;
  }

  get sinceMs(): number | null {
    return this.awaySinceMs;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    if (typeof window !== 'undefined') {
      window.addEventListener('pointermove', this.onInput, { passive: true });
      window.addEventListener('keydown', this.onInput, { passive: true });
    }
    this.schedule(this.pollMs);
  }

  stop(): void {
    this.running = false;
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', this.onInput);
      window.removeEventListener('keydown', this.onInput);
    }
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    if (this.wakeTimer !== null) this.timers.clearTimeout(this.wakeTimer);
    this.timer = null;
    this.wakeTimer = null;
    this.awaySinceMs = null;
  }

  private schedule(ms: number): void {
    if (!this.running) return;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.tick().finally(() => this.schedule(this.pollMs));
    }, ms);
  }

  /** First input while away: probe again soon — the OS has already reset idle. */
  private onInput = (): void => {
    if (this.awaySinceMs === null || this.wakeTimer !== null) return;
    this.wakeTimer = this.timers.setTimeout(() => {
      this.wakeTimer = null;
      void this.tick();
    }, 150);
  };

  /** One probe cycle — public for the dev/harness seam. */
  async tick(): Promise<void> {
    if (this.probing) return;
    this.probing = true;
    try {
      const sec = await this.probe();
      const now = this.clock.now();
      if (sec === null || !Number.isFinite(sec) || sec < 0) return; // can't see ≠ not away
      const idleMs = sec * 1000;
      if (idleMs >= this.thresholdMs) {
        const since = now - idleMs;
        if (this.awaySinceMs === null) {
          this.awaySinceMs = since;
          this.opts.onAway?.(since);
        } else if (since < this.awaySinceMs) {
          this.awaySinceMs = since;
        }
      } else if (this.awaySinceMs !== null) {
        const since = this.awaySinceMs;
        this.awaySinceMs = null;
        this.opts.onReturn({ awaySinceMs: since, awayMs: now - since });
      }
    } finally {
      this.probing = false;
    }
  }
}
