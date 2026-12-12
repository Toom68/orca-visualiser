import { describe, expect, it } from 'vitest';
import type { AgentNode, VizState } from '../shared/contract';
import { agentRamRows } from './ramlist';

const GB = 1024 ** 3;

const node = (over: Partial<AgentNode>): AgentNode =>
  ({
    id: 'a',
    role: 'worker',
    agent: 'devin',
    model: 'swe-2-1-max',
    title: null,
    currentTaskTitle: null,
    state: 'working',
    memoryBytes: 1 * GB,
    ...over,
  }) as AgentNode;

const state = (agents: AgentNode[]): VizState => ({ agents } as unknown as VizState);

describe('agentRamRows', () => {
  it('sorts live agents by attributed memory, descending', () => {
    const { rows } = agentRamRows(
      state([
        node({ id: 'small', memoryBytes: 0.5 * GB }),
        node({ id: 'big', memoryBytes: 3 * GB }),
        node({ id: 'mid', memoryBytes: 1.5 * GB }),
      ]),
    );
    expect(rows.map((r) => r.id)).toEqual(['big', 'mid', 'small']);
    expect(rows[0]!.bytes).toBe(3 * GB);
  });

  it('sinks dead agents to the bottom and reports them n/a', () => {
    const { rows, attributed } = agentRamRows(
      state([
        node({ id: 'gone', state: 'done', memoryBytes: 9 * GB }),
        node({ id: 'alive', state: 'working', memoryBytes: 1 * GB }),
      ]),
    );
    expect(rows.map((r) => r.id)).toEqual(['alive', 'gone']);
    expect(rows[1]!.bytes).toBeNull();
    expect(attributed).toBe(1);
  });

  it('keeps unattributed live agents honest — n/a, never a guess', () => {
    const { rows, attributed } = agentRamRows(state([node({ id: 'x', memoryBytes: null })]));
    expect(attributed).toBe(0);
    expect(rows[0]!.bytes).toBeNull();
  });

  it('caps the list and exposes the peak for the row meter scale', () => {
    const agents = Array.from({ length: 30 }, (_, i) => node({ id: `w${i}`, memoryBytes: i * GB }));
    const { rows, peak } = agentRamRows(state(agents), 14);
    expect(rows).toHaveLength(14);
    expect(peak).toBe(29 * GB);
    expect(rows[0]!.id).toBe('w29');
  });

  it('handles an empty roster', () => {
    const { rows, attributed, peak } = agentRamRows(state([]));
    expect(rows).toEqual([]);
    expect(attributed).toBe(0);
    expect(peak).toBe(0);
  });
});
