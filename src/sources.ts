import type { DataMode, SourceName, VizSource } from './shared/contract';
import { createStressSource } from './demo/stress-source';

const SOURCE_NAMES: SourceName[] = ['agents', 'runs', 'workers', 'tasks', 'inbox', 'memory', 'git', 'devin'];

function stressOptions(): Parameters<typeof createStressSource>[0] {
  const params = new URLSearchParams(window.location.search);
  const agents = Number(params.get('agents'));
  const branches = Number(params.get('branches'));
  const seed = Number(params.get('seed'));
  const fail = (params.get('fail') ?? '').split(',').filter((s): s is SourceName => (SOURCE_NAMES as string[]).includes(s));
  return {
    agents: Number.isFinite(agents) && agents > 0 ? agents : undefined,
    branches: Number.isFinite(branches) && branches > 0 ? branches : undefined,
    seed: Number.isFinite(seed) && seed > 0 ? seed : undefined,
    failSources: fail,
  };
}

/**
 * Builds the data source for a mode. The integrator wires `live` and `demo` to the
 * collector and the demo source; until then every mode returns the stress source, so
 * the mode badge (which reads the source's own `mode`) honestly says STRESS.
 */
export function createSource(_mode: DataMode): VizSource {
  return createStressSource(stressOptions());
}
