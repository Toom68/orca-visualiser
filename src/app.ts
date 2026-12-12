import { mountControls, notifyUpdate, type RecordChoice } from './controls';
import { createRenderer, parseRecord, type Renderer } from './renderer';
import { createSource } from './sources';
import { initUpdater } from './updater';
import type { CollectorCapabilities, DataMode, MachineStatus, StreamMessage, VizSource } from './shared/contract';
import { mountNowPlayingStrip } from './music/strip';

export interface App {
  destroy(): void;
}

export function startApp(root: HTMLElement, initialMode: DataMode, capabilities?: CollectorCapabilities, machineStatusProvider?: () => MachineStatus | null): App {
  const params = new URLSearchParams(window.location.search);
  let record: RecordChoice | null = parseRecord(params.get('record'));
  let mode: DataMode = initialMode;
  let pinned: string | null = null;
  let source: VizSource | null = null;
  let generation = 0;

  if (import.meta.env.DEV) {
    (window as unknown as { __ovNotifyUpdate: typeof notifyUpdate }).__ovNotifyUpdate = notifyUpdate;
    (window as unknown as { __ovSelect: (id: string | null) => void; __ovAgents: () => string[] }).__ovSelect = (id) =>
      renderer.selectAgent(id);
    (window as unknown as { __ovAgents: () => string[] }).__ovAgents = () => renderer.agentIds();
  }

  const renderer: Renderer = createRenderer(root, { record, fps: params.get('fps') === '1' });
  const musicStrip = mountNowPlayingStrip(renderer.musicHost);

  const controls = mountControls(renderer.controlsHost, {
    mode,
    runs: [],
    pinnedRunId: null,
    hidden: record !== null,
    onModeChange: (next) => switchMode(next),
    onRunChange: (runId) => {
      pinned = runId;
      source?.setPinnedRun(runId);
      controls.update({ pinnedRunId: runId });
    },
    onRecord: (size) => setRecord(size),
  });

  const setRecord = (size: RecordChoice | null): void => {
    record = size;
    renderer.setRecord(size);
    controls.update({ hidden: size !== null });
    const url = new URL(window.location.href);
    if (size) url.searchParams.set('record', size);
    else url.searchParams.delete('record');
    window.history.replaceState(null, '', url);
  };

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && record) setRecord(null);
  };
  window.addEventListener('keydown', onKey);

  const handle = (gen: number) => (msg: StreamMessage): void => {
    if (gen !== generation) return;
    switch (msg.kind) {
      case 'hello':
        renderer.setSourceMode(msg.mode);
        break;
      case 'snapshot':
        renderer.setState(msg.state);
        controls.update({ runs: msg.state.runs, pinnedRunId: pinned });
        break;
      case 'events':
        renderer.pushEvents(msg.events);
        break;
      case 'shell':
        renderer.pushShell(msg.shell);
        break;
    }
  };

  renderer.onAgentSelect = (id) => {
    source?.setSelectedAgent?.(id);
  };

  const begin = (): void => {
    generation += 1;
    source?.stop();
    renderer.reset();
    source = createSource(mode, capabilities, machineStatusProvider);
    renderer.setSourceMode(source.mode);
    source.setPinnedRun(pinned);
    source.start(handle(generation));
  };

  const switchMode = (next: DataMode): void => {
    if (next === mode) return;
    mode = next;
    pinned = null;
    controls.update({ mode, pinnedRunId: null, runs: [] });
    begin();
  };

  begin();

  const disposeUpdater = initUpdater((update) => notifyUpdate(update));

  return {
    destroy() {
      generation += 1;
      window.removeEventListener('keydown', onKey);
      disposeUpdater();
      source?.stop();
      controls.unmount();
      musicStrip.destroy();
      renderer.destroy();
    },
  };
}
