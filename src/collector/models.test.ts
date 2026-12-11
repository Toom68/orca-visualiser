import { describe, expect, it } from 'vitest';

import { estimateSpend, modelLabel, parseModelsList } from './models';

const MODELS_TEXT = `Devin models

  swe-2-1-max                     SWE-2.1 Max  [262144 context, Free]
  claude-opus-5-5-high            Claude Opus 5.5 High  [1M context, $4 / 1M Input · $0.2 / 1M Cached input · $20 / 1M Output]
  adaptive                        Adaptive  [$0.5 / 1M Input · $0.1 / 1M Cached input · $2 / 1M Output]
  mystery                         Mystery Model  [price coming soon]
  aliases: swe
`;

describe('models', () => {
  it('parses the model examples and ignores aliases', () => {
    const models = parseModelsList(MODELS_TEXT);
    expect(models.get('swe-2-1-max')?.name).toBe('SWE-2.1 Max');
    expect(models.get('swe-2-1-max')?.price).toBe('free');
    expect(models.get('claude-opus-5-5-high')?.price).toEqual({ input: 4, cachedInput: 0.2, output: 20 });
    expect(models.get('adaptive')?.price).toEqual({ input: 0.5, cachedInput: 0.1, output: 2 });
    expect(models.get('mystery')?.price).toBeNull();
    expect(models.has('aliases:')).toBe(false);
  });

  it('uses display labels and falls back to the raw id', () => {
    const models = parseModelsList(MODELS_TEXT);
    expect(modelLabel('swe-2-1-max', models)).toBe('SWE-2.1 Max');
    expect(modelLabel('unknown-model', models)).toBe('unknown-model');
    expect(modelLabel('', models)).toBeNull();
  });

  it('estimates spend with cache writes billed at input price', () => {
    const models = parseModelsList(MODELS_TEXT);
    const spend = estimateSpend({
      'claude-opus-5-5-high': { input: 1_000_000, output: 100_000, cacheRead: 500_000, cacheWrite: 250_000 },
      'swe-2-1-max': { input: 5_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 },
    }, models);
    expect(spend.usd).toBeCloseTo(4 + 2 + 0.1 + 1, 8);
    expect(spend.includedModels).toContain('swe-2-1-max');
    expect(spend.unpricedModels).toEqual([]);
    expect(spend.basis).toContain('cache writes billed at input price');
  });

  it('excludes and reports unknown prices instead of treating them as zero-cost', () => {
    const models = parseModelsList(MODELS_TEXT);
    const spend = estimateSpend({
      mystery: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 },
    }, models);
    expect(spend.usd).toBe(0);
    expect(spend.includedModels).toEqual([]);
    expect(spend.unpricedModels).toEqual(['mystery']);
    expect(spend.basis).toContain('1 unpriced model excluded');
  });
});
