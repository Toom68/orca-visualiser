import type { Candle } from './candles';
import { clamp } from './ease';

export interface MeterFill {
  /** Rows lit at full strength, counted from the baseline row. */
  litRows: number;
  /** Additional rows lit dim above litRows — the high excursion. */
  tailRows: number;
}

/**
 * Turns one candle bucket into LED column fill rows. The column always lights
 * from the axis floor to `close`; `high` adds a dimmer run above. Whole rows
 * only — the draw pass never draws a fractional dot, so nothing can smear.
 */
export function meterFill(candle: Pick<Candle, 'close' | 'high' | 'low'>, yMin: number, yMax: number, rows: number): MeterFill {
  if (!Number.isFinite(rows) || rows <= 0 || !(yMax > yMin)) {
    return { litRows: 0, tailRows: 0 };
  }
  const rowOf = (v: number): number => Math.round(((v - yMin) / (yMax - yMin)) * rows);
  const lit = clamp(rowOf(Math.max(candle.close, Math.min(candle.low, candle.close))), 0, rows);
  const tail = clamp(rowOf(Math.max(candle.high, candle.close)), 0, rows);
  return { litRows: lit, tailRows: Math.max(0, tail - lit) };
}
