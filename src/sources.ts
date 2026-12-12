import type { CollectorCapabilities, DataMode, MachineStatus, SourceName, VizSource } from './shared/contract';
import { createCollector } from './collector/collector';
import { createTauriBridge } from './collector/bridge-tauri';
import { createDemoSource } from './demo/demo-source';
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
    remoteDown: params.get('hostdown') === '1',
    dense: params.get('dense') === '1',
  };
}

function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Builds the data source for a mode. All three modes run the same collector pipeline
 * (normalize, stall detection, diff, events); only the bridge differs:
 * - live: real Orca/devin/git data through the Rust bridge (Tauri only).
 * - demo: scripted fixture-derived bridge, labelled DEMO by its own mode.
 * - stress: synthetic in-page source, labelled STRESS.
 * Outside Tauri there is no live bridge, so `live` honestly degrades to demo.
 */
export function createSource(mode: DataMode, capabilities?: CollectorCapabilities, machineStatusProvider?: () => MachineStatus | null): VizSource {
  if (mode === 'stress') {
    return createStressSource(stressOptions());
  }
  if (mode === 'live' && inTauri()) {
    return createCollector({ bridge: createTauriBridge(), mode: 'live', capabilities, machineStatusProvider });
  }
  return createDemoSource();
}
