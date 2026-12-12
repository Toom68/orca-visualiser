import { describe, expect, it } from 'vitest';
import type { RamPoint } from '../shared/contract';
import { bucketCandles } from './candles';
import { meterFill } from './meter';

const GB = 1024 ** 3;
const point = (atMs: number, used: number): RamPoint => ({ atMs, usedBytes: used * GB, totalBytes: 32 * GB, orcaBytes: null });

describe('meterFill', () => {
  it('lights rows from the floor to close, whole rows only', () => {
    const f = meterFill({ close: 8 * GB, high: 8 * GB, low: 8 * GB }, 0, 16 * GB, 20);
    expect(f.litRows).toBe(10);
    expect(f.tailRows).toBe(0);
  });

  it('shows the high excursion as a dimmer tail above close', () => {
    const f = meterFill({ close: 8 * GB, high: 14 * GB, low: 7 * GB }, 0, 16 * GB, 16);
    expect(f.litRows).toBe(8);
    expect(f.tailRows).toBe(6);
  });

  it('clamps a close above the range to full height', () => {
    const f = meterFill({ close: 40 * GB, high: 44 * GB, low: 30 * GB }, 0, 16 * GB, 10);
    expect(f.litRows).toBe(10);
    expect(f.tailRows).toBe(0);
  });

  it('lights nothing when the bucket sits at the floor', () => {
    const f = meterFill({ close: 0, high: 0, low: 0 }, 0, 16 * GB, 10);
    expect(f.litRows).toBe(0);
  });

  it('degrades gracefully for degenerate ranges', () => {
    expect(meterFill({ close: 5, high: 5, low: 5 }, 4, 4, 8)).toEqual({ litRows: 0, tailRows: 0 });
    expect(meterFill({ close: 5, high: 5, low: 5 }, 0, 4, 0)).toEqual({ litRows: 0, tailRows: 0 });
    expect(meterFill({ close: 5, high: 5, low: 5 }, 0, 4, Number.NaN)).toEqual({ litRows: 0, tailRows: 0 });
  });
});

describe('near-edge buckets (the live partial column)', () => {
  it('a young run produces columns no taller than full height', () => {
    // All samples land in the last couple of buckets — exactly the regime where
    // the old candle pass piled walls near 'now'. Fills must stay bounded.
    const now = 50_000;
    const series = Array.from({ length: 20 }, (_, i) => point(now - (19 - i) * 2500, 6 + (i % 5) * 0.5));
    const set = bucketCandles(series, 96);
    expect(set.end).toBe(now);
    for (const c of set.candles) {
      const f = meterFill(c, 0, 16 * GB, 24);
      expect(f.litRows).toBeGreaterThanOrEqual(0);
      expect(f.litRows + f.tailRows).toBeLessThanOrEqual(24);
    }
  });

  it('the live bucket centered past now still yields a valid fill', () => {
    // barMs-aligned bucket whose midpoint is in the future: the chart clamps its
    // center, and the fill itself is already row-quantized so nothing can smear.
    const series = [point(60_000, 4), point(61_000, 12), point(62_000, 9)];
    const set = bucketCandles(series, 60);
    const live = set.candles[set.candles.length - 1]!;
    const f = meterFill(live, 0, 16 * GB, 16);
    expect(f.litRows).toBeLessThanOrEqual(16);
    expect(f.litRows + f.tailRows).toBeLessThanOrEqual(16);
  });
});
