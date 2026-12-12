import { describe, expect, it } from 'vitest';
import { layoutRings, ringRadius, type RingSpec } from './constellation';

const specs = (counts: number[]): RingSpec[] => counts.map((count, i) => ({ key: `p${i}`, label: `p${i}`, count }));

describe('layoutRings', () => {
  it('centres a single ring on the person', () => {
    const [g] = layoutRings(specs([4]), 500, 300, 1000, 600, 0, 0);
    expect(g).toBeDefined();
    expect(g!.x).toBeCloseTo(500);
    expect(g!.y).toBeCloseTo(300);
  });

  it('keeps five rings non-overlapping at 1920x1080', () => {
    const out = layoutRings(specs([6, 3, 2, 4, 1]), 960, 320, 1500, 640, 0, 0);
    expect(out).toHaveLength(5);
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        const d = Math.hypot(out[i]!.x - out[j]!.x, out[i]!.y - out[j]!.y);
        expect(d).toBeGreaterThanOrEqual(out[i]!.r + out[j]!.r);
      }
    }
  });

  it('never encloses the centre inside a ring', () => {
    for (const counts of [[8, 1], [10, 2, 1], [12, 1, 1, 1], [3, 3, 3, 3, 3]]) {
      const out = layoutRings(specs(counts), 700, 300, 1400, 600, 0, 0);
      for (const g of out) {
        const d = Math.hypot(g.x - 700, g.y - 300);
        // The orbit circle must not swallow the person node at the centre.
        expect(d).toBeGreaterThanOrEqual(g.r);
      }
    }
  });

  it('is deterministic', () => {
    const a = layoutRings(specs([5, 2, 7, 1]), 700, 300, 1400, 600, 0, 0);
    const b = layoutRings(specs([5, 2, 7, 1]), 700, 300, 1400, 600, 0, 0);
    expect(a).toEqual(b);
  });

  it('drops empty specs and orders nothing for none', () => {
    expect(layoutRings(specs([0, 0]), 500, 300, 1000, 600, 0, 0)).toHaveLength(0);
    expect(layoutRings(specs([0, 3]), 500, 300, 1000, 600, 0, 0)).toHaveLength(1);
  });
});

describe('ringRadius', () => {
  it('scales with member count and keeps a floor', () => {
    expect(ringRadius(0)).toBeGreaterThan(0);
    expect(ringRadius(1)).toBe(ringRadius(0));
    expect(ringRadius(8)).toBeGreaterThan(ringRadius(2));
    expect(ringRadius(20)).toBeGreaterThan(ringRadius(8));
  });
});
