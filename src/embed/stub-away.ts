import type { VizEvent, VizState } from '../shared/contract';
import type { AwayWatcherOptions } from '../away/away';
import type { DigestLine } from '../away/journal';

/**
 * Embed-edition stubs: the return digest is chrome of the standalone
 * instrument — an embedded widget has no OS idle signal and no away story.
 * Aliased over away/away.ts and away/journal.ts by vite.embed.config.ts so
 * none of it enters the embed bundle.
 */
export class AwayWatcher {
  constructor(_opts: AwayWatcherOptions) {}
  get away(): boolean {
    return false;
  }
  get sinceMs(): number | null {
    return null;
  }
  start(): void {}
  stop(): void {}
  async tick(): Promise<void> {}
}

export class AwayJournal {
  get size(): number {
    return 0;
  }
  reset(): void {}
  pushEvents(_events: VizEvent[]): void {}
  learnState(_state: VizState, _nowMs: number): void {}
  entriesSince(_sinceMs: number): never[] {
    return [];
  }
}

export function composeDigest(): DigestLine[] {
  return [];
}
