import { describe, expect, it } from 'vitest';

import { CONTRACT_VERSION } from './contract';

describe('shared contract', () => {
  it('uses version 1', () => {
    expect(CONTRACT_VERSION).toBe(1);
  });
});
