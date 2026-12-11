import { describe, expect, it } from 'vitest';
import type { AgentNode, RamPoint } from '../shared/contract';
import { bucketCandles, niceTicks } from './candles';
import { angleDelta, damp, easeOutExpo } from './ease';
import { NA, formatAgo, formatDuration, formatGb, formatInt, formatLines, modeBadge, modelLabel, monogram, taskPhase, truncate } from './format';

const GB = 1024 ** 3;

const point = (atMs: number, used: number, orca: number | null = null): RamPoint => ({ atMs, usedBytes: used * GB, totalBytes: 32 * GB, orcaBytes: orca === null ? null : orca * GB });

const node = (over: Partial<AgentNode>): AgentNode =>
  ({
    id: 'a',
    role: 'worker',
    agent: 'devin',
    model: null,
    title: null,
    currentTaskTitle: null,
    ...over,
  }) as AgentNode;

describe('bucketCandles', () => {
  it('returns nothing for an empty series', () => {
    expect(bucketCandles([], 40).candles).toEqual([]);
  });

  it('builds open, close, high and low per bucket', () => {
    const series = [point(0, 10), point(1000, 14), point(2000, 9), point(3000, 12), point(60000, 11)];
    const set = bucketCandles(series, 60);
    expect(set.barMs).toBe(1000);
    const first = set.candles[0]!;
    expect(first.open).toBe(10 * GB);
    expect(first.close).toBe(10 * GB);
    const merged = bucketCandles(series, 1, 60000, 60000);
    expect(merged.candles).toHaveLength(2);
    const c = merged.candles[0]!;
    expect(c.open).toBe(10 * GB);
    expect(c.close).toBe(12 * GB);
    expect(c.high).toBe(14 * GB);
    expect(c.low).toBe(9 * GB);
  });

  it('keeps the newest sample as the window end and keeps orca bytes optional', () => {
    const series = [point(0, 8), point(120000, 9, 2)];
    const set = bucketCandles(series, 24);
    expect(set.end).toBe(120000);
    expect(set.start).toBe(0);
    expect(set.candles[0]!.orca).toBeNull();
    expect(set.candles[set.candles.length - 1]!.orca).toBe(2 * GB);
  });

  it('drops samples older than the max window', () => {
    const series = [point(0, 5), point(20 * 60000, 6)];
    const set = bucketCandles(series, 30, 15 * 60000);
    expect(set.candles).toHaveLength(1);
    expect(set.candles[0]!.open).toBe(6 * GB);
  });
});

describe('niceTicks', () => {
  it('returns round values inside the range', () => {
    const ticks = niceTicks(13.2, 19.7, 4);
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    for (const t of ticks) {
      expect(t).toBeGreaterThanOrEqual(13.2);
      expect(t).toBeLessThanOrEqual(19.7 + 1e-9);
    }
    expect(niceTicks(5, 5)).toEqual([5]);
  });
});

describe('format helpers never invent numbers', () => {
  it('shows n/a for missing values', () => {
    expect(formatGb(null)).toBe(NA);
    expect(formatInt(undefined)).toBe(NA);
    expect(formatAgo(null, 1000)).toBe(NA);
  });

  it('formats values', () => {
    expect(formatGb(16 * GB)).toBe('16.0 GB');
    expect(formatLines(1234)).toBe('1.2k');
    expect(formatLines(42)).toBe('42');
    expect(formatDuration(95000)).toBe('1m 35s');
    expect(formatAgo(0, 30000)).toBe('30s ago');
    expect(truncate('abcdefghij', 5)).toBe('abcd…');
  });

  it('labels data modes honestly', () => {
    expect(modeBadge('live').text).toBe('LIVE');
    expect(modeBadge('demo').text).toBe('DEMO · replaying fixtures');
    expect(modeBadge('stress').text).toBe('STRESS TEST · synthetic data');
    expect(modeBadge(null).kind).toBe('none');
  });

  it('derives labels from the node only', () => {
    expect(modelLabel(node({ model: 'SWE-2.1 Max' }))).toBe('SWE-2.1 Max');
    expect(modelLabel(node({ model: null, agent: 'codex' }))).toBe('Codex');
    expect(monogram(node({ model: 'SWE-2.1 Max' }))).toBe('SW');
    expect(monogram(node({ model: 'Claude Sonnet 5.5 High' }))).toBe('CS');
    expect(monogram(node({ model: null, agent: 'devin' }))).toBe('DE');
  });

  it('maps task statuses to phases', () => {
    expect(taskPhase('completed')).toBe('done');
    expect(taskPhase('in_progress')).toBe('active');
    expect(taskPhase('pending')).toBe('pending');
    expect(taskPhase('failed')).toBe('failed');
    expect(taskPhase('weird')).toBe('other');
  });
});

describe('ease helpers', () => {
  it('handles angle wrap and smoothing', () => {
    expect(angleDelta(0.1, Math.PI * 2 - 0.1)).toBeCloseTo(-0.2, 6);
    expect(damp(0, 10, 100, 1)).toBeCloseTo(10, 3);
    expect(damp(0, 10, 5, 0)).toBe(0);
    expect(easeOutExpo(0)).toBeCloseTo(0, 3);
    expect(easeOutExpo(1)).toBe(1);
  });
});
