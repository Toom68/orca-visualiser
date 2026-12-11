import { describe, expect, it } from 'vitest';

import { machineStatusExample } from './machine-examples';
import { evaluateProvisioning } from './provisioning';
import { densityLevel } from '../renderer/dither';

describe('provisioning state machine', () => {
  it('blocks calmly only when Orca itself is missing or unusable', () => {
    const state = evaluateProvisioning(machineStatusExample('no-orca'));
    expect(state.phase).toBe('setup-needed');
    expect(state.blocking).toBe(true);
    expect(state.expectations.orca).toBe(false);
  });

  it('keeps partial provisioning running with honest per-source expectations', () => {
    const state = evaluateProvisioning(machineStatusExample('partial'));
    expect(state.phase).toBe('degraded');
    expect(state.blocking).toBe(false);
    expect(state.expectations).toEqual({ orca: true, git: true, devin: false });
    expect(state.issues.join(' ')).toContain('sessions.db');
  });

  it('reports a fully healthy machine as ready', () => {
    const state = evaluateProvisioning(machineStatusExample('healthy'));
    expect(state.phase).toBe('ready');
    expect(state.issues).toEqual([]);
  });
});

describe('ordered dither density', () => {
  it('clamps density to the sixteen Bayer levels', () => {
    expect(densityLevel(-1, 100)).toBe(0);
    expect(densityLevel(0, 100)).toBe(0);
    expect(densityLevel(50, 100)).toBe(8);
    expect(densityLevel(500, 100)).toBe(16);
  });
});
