import type { MachineStatus } from '../shared/contract';

export type ProvisioningPhase = 'ready' | 'degraded' | 'setup-needed';

export interface SourceExpectations {
  orca: boolean;
  git: boolean;
  devin: boolean;
}

export interface ProvisioningState {
  phase: ProvisioningPhase;
  blocking: boolean;
  summary: string;
  issues: string[];
  expectations: SourceExpectations;
}

export function evaluateProvisioning(status: MachineStatus): ProvisioningState {
  const issues: string[] = [];
  const orcaMissing = status.orca.state === 'missing' || status.orca.state === 'unusable';
  if (orcaMissing) {
    return {
      phase: 'setup-needed',
      blocking: true,
      summary: 'Orca is not usable on this machine yet.',
      issues: [status.orca.error ?? 'Orca CLI not found'],
      expectations: { orca: false, git: status.git.state === 'ok', devin: status.devinDb.readable },
    };
  }

  if (status.orca.state === 'below-minimum') {
    issues.push(`Orca ${status.orca.version ?? 'unknown'} is below the verified floor ${status.minimumOrcaVersion}.`);
  }
  if (status.git.state !== 'ok') {
    issues.push(status.git.state === 'missing' ? 'git was not found; branch arcs are n/a.' : 'git is not usable; branch arcs are n/a.');
  }
  if (!status.devinDb.readable) {
    issues.push(status.devinDb.state === 'missing' ? 'Devin sessions.db was not found; token and spend data are n/a.' : 'Devin sessions.db is not readable; token and spend data are n/a.');
  }

  return {
    phase: issues.length ? 'degraded' : 'ready',
    blocking: false,
    summary: issues.length ? 'Running with the healthy local sources.' : 'This machine is ready.',
    issues,
    expectations: {
      orca: status.orca.state === 'ok',
      git: status.git.state === 'ok',
      devin: status.devinDb.readable,
    },
  };
}
