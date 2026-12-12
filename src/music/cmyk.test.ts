import { describe, expect, it } from 'vitest';

import { cmykPlatesFromRgba, rgbToCmyk, screenHit } from './cmyk';

describe('rgbToCmyk', () => {
  it('separates primaries, neutrals and black', () => {
    expect(rgbToCmyk(255, 0, 0)).toEqual([0, 1, 1, 0]);
    expect(rgbToCmyk(0, 255, 0)).toEqual([1, 0, 1, 0]);
    expect(rgbToCmyk(0, 0, 255)).toEqual([1, 1, 0, 0]);
    expect(rgbToCmyk(0, 255, 255)).toEqual([1, 0, 0, 0]);
    expect(rgbToCmyk(0, 0, 0)).toEqual([0, 0, 0, 1]);
    const [, , , k] = rgbToCmyk(128, 128, 128);
    expect(k).toBeCloseTo(1 - 128 / 255, 5);
  });
});

describe('cmykPlatesFromRgba', () => {
  it('is deterministic for the same input', () => {
    const rgba = new Uint8ClampedArray(4 * 9).fill(200);
    const a = cmykPlatesFromRgba(rgba, 3);
    const b = cmykPlatesFromRgba(rgba, 3);
    expect([...a.c]).toEqual([...b.c]);
    expect([...a.k]).toEqual([...b.k]);
  });

  it('puts a red pixel only on the magenta and yellow plates', () => {
    const rgba = new Uint8ClampedArray([255, 0, 0, 255]);
    const plates = cmykPlatesFromRgba(rgba, 1);
    expect(plates.c[0]).toBe(0);
    expect(plates.m[0]).toBe(1);
    expect(plates.y[0]).toBe(1);
    expect(plates.k[0]).toBe(0);
  });
});

describe('screenHit', () => {
  const full = new Float32Array(9).fill(1);
  const empty = new Float32Array(9).fill(0);

  it('inks most of a full-coverage screen and none of an empty one', () => {
    // At 100% tint the dots merge but tiny paper diamonds remain between the
    // four circle tangencies — real screens behave the same way.
    let inked = 0;
    for (let y = 0; y < 9; y++) {
      for (let x = 0; x < 9; x++) {
        if (screenHit(x + 0.5, y + 0.5, 3, Math.PI / 4, full, 3, 9)) {
          inked += 1;
        }
        expect(screenHit(x + 0.5, y + 0.5, 3, Math.PI / 4, empty, 3, 9)).toBe(false);
      }
    }
    expect(inked).toBeGreaterThan(70);
  });

  it('prints a disc at each screen cell centre whose area matches coverage', () => {
    const half = new Float32Array(9).fill(0.5);
    let inked = 0;
    for (let y = 0; y < 9; y++) {
      for (let x = 0; x < 9; x++) {
        if (screenHit(x + 0.5, y + 0.5, 3, 0, half, 3, 9)) {
          inked += 1;
        }
      }
    }
    // 9 cells × 9px each = 81 px; half coverage should ink roughly half.
    expect(inked).toBeGreaterThan(24);
    expect(inked).toBeLessThan(60);
  });

  it('rotated screens shift which pixels are inked', () => {
    const half = new Float32Array(64).fill(0.5);
    const a: number[] = [];
    const b: number[] = [];
    for (let y = 0; y < 24; y++) {
      for (let x = 0; x < 24; x++) {
        if (screenHit(x + 0.5, y + 0.5, 3, 0, half, 8, 24)) {
          a.push(y * 24 + x);
        }
        if (screenHit(x + 0.5, y + 0.5, 3, Math.PI / 4, half, 8, 24)) {
          b.push(y * 24 + x);
        }
      }
    }
    expect(a).not.toEqual(b);
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBeGreaterThan(0);
  });
});
