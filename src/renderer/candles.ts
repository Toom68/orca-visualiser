import type { RamPoint } from '../shared/contract';

export interface Candle {
  /** Bucket start, ms. */
  t0: number;
  t1: number;
  open: number;
  close: number;
  high: number;
  low: number;
  orca: number | null;
  count: number;
}

export interface CandleSet {
  candles: Candle[];
  /** Window start and end in ms (end is the newest sample). */
  start: number;
  end: number;
  barMs: number;
}

/**
 * Buckets RAM samples into open/close/high/low candles. The bucket grid is aligned to
 * absolute time so bars keep their shape as the window slides.
 */
export function bucketCandles(series: readonly RamPoint[], targetBars: number, maxWindowMs = 15 * 60 * 1000, minWindowMs = 60 * 1000): CandleSet {
  if (series.length === 0 || targetBars < 1) return { candles: [], start: 0, end: 0, barMs: 1 };
  const end = series[series.length - 1]!.atMs;
  const first = series[0]!.atMs;
  const window = Math.min(maxWindowMs, Math.max(minWindowMs, end - first));
  const barMs = Math.max(1000, Math.ceil(window / targetBars / 1000) * 1000);
  const start = end - window;
  const candles: Candle[] = [];
  let cur: Candle | null = null;
  for (const p of series) {
    if (p.atMs < start) continue;
    const idx = Math.floor(p.atMs / barMs);
    const t0 = idx * barMs;
    if (!cur || cur.t0 !== t0) {
      cur = { t0, t1: t0 + barMs, open: p.usedBytes, close: p.usedBytes, high: p.usedBytes, low: p.usedBytes, orca: p.orcaBytes, count: 0 };
      candles.push(cur);
    }
    cur.close = p.usedBytes;
    cur.high = Math.max(cur.high, p.usedBytes);
    cur.low = Math.min(cur.low, p.usedBytes);
    if (p.orcaBytes !== null) cur.orca = p.orcaBytes;
    cur.count++;
  }
  return { candles, start, end, barMs };
}

/** Nice axis ticks: returns values spanning [lo, hi]. */
export function niceTicks(lo: number, hi: number, target = 4): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / target;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const frac = raw / pow;
  const step = (frac < 1.5 ? 1 : frac < 3 ? 2 : frac < 7 ? 5 : 10) * pow;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(Math.round(v / step) * step);
  return out;
}
