import type { AgentNode, AgentState, RunInfo } from '../shared/contract';
import { monogram } from './format';
import { densityForState, visibilityForState } from './state-visuals';

export interface OrchestratorHubModel {
  /** Whether the data identifies a real orchestrator agent rather than just a run. */
  identified: boolean;
  state: AgentState;
  density: number;
  visibility: number;
  monogram: string | null;
  absentTitle: string | null;
}

/**
 * A run can exist while the local data cannot identify which agent is driving it.
 * In live data normalize.ts still creates a structural run coordinator in that
 * case, with unknown agent/model/session. Treat that as absence instead of letting
 * the hub impersonate a node.
 */
export function orchestratorIdentified(coordinator: AgentNode | null): boolean {
  if (!coordinator) return false;
  if (coordinator.devinSessionId) return true;
  if (coordinator.model?.trim()) return true;
  const agent = coordinator.agent.trim().toLowerCase();
  return agent !== '' && agent !== 'unknown';
}

export function orchestratorHubModel(run: RunInfo | null, coordinator: AgentNode | null): OrchestratorHubModel {
  const identified = orchestratorIdentified(coordinator);
  const state: AgentState = identified ? coordinator?.state ?? 'unknown' : 'unknown';
  return {
    identified,
    state,
    density: densityForState(state),
    visibility: visibilityForState(state),
    monogram: identified && coordinator ? monogram(coordinator) : null,
    absentTitle: identified ? null : run ? 'Orchestrator not identified' : 'Waiting for an Orca run',
  };
}

/** Radius of the actual orchestrator node disc at the current entrance amount. */
export function hubNodeRadius(hubRadius: number, appear01: number): number {
  const clamped = Math.max(0, Math.min(1, appear01));
  const eased = 1 - (1 - clamped) ** 3;
  return hubRadius * (0.84 + 0.16 * eased);
}
