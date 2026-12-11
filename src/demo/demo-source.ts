import type { VizSource } from '../shared/contract';
import { createCollector, type CollectorClock, type CollectorTimers } from '../collector/collector';
import { createFixtureBridge } from './fixture-bridge';
import { DEMO_LOOP_MS } from './scenario';

export interface CreateDemoSourceOptions {
  clock?: CollectorClock;
  timers?: CollectorTimers;
  random?: () => number;
  loopMs?: number;
}

export function createDemoSource(options: CreateDemoSourceOptions = {}): VizSource {
  const clock = options.clock ?? { now: () => Date.now() };
  const bridge = createFixtureBridge({ clock, loopMs: options.loopMs ?? DEMO_LOOP_MS });
  return createCollector({
    bridge,
    mode: 'demo',
    clock,
    timers: options.timers,
    random: options.random,
  });
}
