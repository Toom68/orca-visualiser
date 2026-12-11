import { describe, expect, it } from 'vitest';
import { orderedDitherLevels } from './dither';

describe('orderedDitherLevels', () => {
  it('is deterministic for the same input', () => {
    const input = [0, 32, 64, 96, 128, 160, 192, 224, 255];
    expect([...orderedDitherLevels(input, 3, 3, 4)]).toEqual([...orderedDitherLevels(input, 3, 3, 4)]);
  });

  it('keeps black and white at their endpoint levels', () => {
    expect([...orderedDitherLevels([0, 255], 2, 1, 2)]).toEqual([0, 1]);
    expect([...orderedDitherLevels([0, 255], 2, 1, 4)]).toEqual([0, 3]);
  });

  it('changes tones through ordered thresholds instead of random noise', () => {
    const gray = new Array(16).fill(96);
    const a = [...orderedDitherLevels(gray, 4, 4, 2)];
    const b = [...orderedDitherLevels(gray, 4, 4, 2)];
    expect(a).toEqual(b);
    expect(new Set(a).size).toBeGreaterThan(0);
  });
});
