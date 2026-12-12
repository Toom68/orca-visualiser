import type { AgentState } from '../shared/contract';

/** Interior print density is the node liveness signal shared by ring and hub nodes. */
export const densityForState = (state: AgentState): number => {
  switch (state) {
    case 'working': return 0.96;
    case 'waiting': return 0.58;
    case 'idle': return 0.3;
    case 'failed': return 0.2;
    case 'done': return 0.045;
    case 'parked': return 0.028;
    default: return 0.12;
  }
};

/** Overall print visibility for a node in a given state. */
export const visibilityForState = (state: AgentState): number => {
  switch (state) {
    case 'working': return 1;
    case 'waiting': return 0.72;
    case 'idle': return 0.42;
    case 'failed': return 0.34;
    case 'done': return 0.15;
    case 'parked': return 0.26;
    default: return 0.22;
  }
};
