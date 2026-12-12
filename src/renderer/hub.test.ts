import { describe, expect, it } from 'vitest';
import type { AgentNode } from '../shared/contract';
import { hubNodeRadius, orchestratorHubModel, orchestratorIdentified } from './hub';
import { densityForState } from './state-visuals';

const coordinator = (over: Partial<AgentNode>): AgentNode => ({
  id: 'run:one',
  role: 'coordinator',
  agent: 'claude',
  model: 'Claude Opus 5.5 High',
  title: 'Run objective',
  state: 'working',
  rawState: null,
  liveness: null,
  host: 'local',
  hostId: 'local',
  repo: null,
  project: null,
  workspace: null,
  worktreeId: null,
  worktreePath: null,
  branch: null,
  terminal: null,
  paneKey: null,
  devinSessionId: null,
  dispatchIds: [],
  taskIds: [],
  currentTaskTitle: null,
  lastMessage: null,
  updatedAtMs: null,
  startedAtMs: null,
  memoryBytes: null,
  cpuPercent: null,
  tools: null,
  tokens: null,
  spendUsd: null,
  unhandledMail: 0,
  stall: null,
  ...over,
});

describe('orchestrator hub model', () => {
  it('treats a model- or agent-identified coordinator as the hub node', () => {
    const byModel = coordinator({ agent: 'unknown' });
    const byAgent = coordinator({ model: null, agent: 'claude' });
    expect(orchestratorIdentified(byModel)).toBe(true);
    expect(orchestratorIdentified(byAgent)).toBe(true);
    expect(orchestratorHubModel(null, byModel).monogram).toBe('CO');
  });

  it('does not let a structural unknown run coordinator impersonate an agent', () => {
    const unknown = coordinator({ agent: 'unknown', model: null, devinSessionId: null });
    const model = orchestratorHubModel({ id: 'run_1', objective: 'objective' }, unknown);
    expect(model.identified).toBe(false);
    expect(model.monogram).toBeNull();
    expect(model.absentTitle).toBe('Orchestrator not identified');
    expect(model.density).toBe(densityForState('unknown'));
  });

  it('uses waiting-for-run copy only when there is no run at all', () => {
    const model = orchestratorHubModel(null, null);
    expect(model.identified).toBe(false);
    expect(model.absentTitle).toBe('Waiting for an Orca run');
  });

  it('uses the same density signal as ring nodes when identified', () => {
    const waiting = coordinator({ state: 'waiting' });
    expect(orchestratorHubModel(null, waiting).density).toBe(densityForState('waiting'));
  });
});

describe('hub node radius', () => {
  it('settles at the full hub radius so packet endpoints meet the node edge', () => {
    expect(hubNodeRadius(80, 1)).toBeCloseTo(80);
    expect(hubNodeRadius(80, 0)).toBeCloseTo(67.2);
    expect(hubNodeRadius(80, 0.5)).toBeGreaterThan(67.2);
    expect(hubNodeRadius(80, 0.5)).toBeLessThan(80);
  });

  it('clamps entrance input', () => {
    expect(hubNodeRadius(80, 2)).toBe(80);
    expect(hubNodeRadius(80, -1)).toBeCloseTo(67.2);
  });
});
