import { mountControls, notifyUpdate, type RecordChoice } from './controls';
import { createRenderer, parseRecord, type Renderer } from './renderer';
import { createSource } from './sources';
import { initUpdater } from './updater';
import type { AgentNode, CollectorCapabilities, DataMode, MachineStatus, StreamMessage, VizSource, VizState } from './shared/contract';
import { mountNowPlayingStrip } from './music/strip';
import { LifecycleLedger, parkAgent, resumeAgent } from './lifecycle';
import { confirmAction } from './renderer/confirm';
import { createTauriBridge } from './collector/bridge-tauri';
import { agentName } from './renderer/format';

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
    (window as unknown as { __ovSelected: () => string | null }).__ovSelected = () => renderer.selectedId();
    (window as unknown as { __ovNodePos: () => { id: string; x: number; y: number; r: number }[] }).__ovNodePos = () =>
      renderer.nodePositions();
    (window as unknown as { __ovFocusLog: { id: string; terminal: string | null; environment: string }[] }).__ovFocusLog = [];
  }

  const renderer: Renderer = createRenderer(root, { record, fps: params.get('fps') === '1' });
  const musicStrip = mountNowPlayingStrip(renderer.musicHost);

  /* -------------------------------------------------------- lifecycle */
  const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  const lifecycleBridge = inTauri ? createTauriBridge() : null;
  let ledger = new LifecycleLedger();
  let latestRaw: VizState | null = null;

  const shownState = (): VizState | null => (latestRaw ? ledger.apply(latestRaw) : null);

  const refreshLifecycleView = (): void => {
    renderer.setLifecycleView(ledger.viewFor(shownState(), renderer.selectedId()));
  };

  /** Re-apply the ledger overlay to the latest raw snapshot and push it out. */
  const refresh = (): void => {
    const shown = shownState();
    if (shown) renderer.setState(shown);
    refreshLifecycleView();
  };

  const pushLifecycleEvent = (node: AgentNode, text: string): void => {
    renderer.pushEvents([
      {
        id: `lifecycle:${node.id}:${Date.now()}`,
        seq: Date.now(),
        atMs: Date.now(),
        type: 'state_changed',
        tag: 'STATE',
        agentId: node.id,
        targetId: null,
        text: `${agentName(latestRaw, node.id) || node.id} — ${text}`,
      },
    ]);
  };

  const requestPark = (node: AgentNode): void => {
    if (!lifecycleBridge?.agentLifecycle) return;
    const label = agentName(latestRaw, node.id) || node.id;
    void parkAgent({
      ledger,
      lifecycle: lifecycleBridge.agentLifecycle,
      node,
      runId: latestRaw?.run?.id ?? null,
      label,
      confirm: (prompt) =>
        new Promise<boolean>((resolve) => {
          confirmAction({
            title: prompt.title,
            body: prompt.body,
            actionLabel: prompt.actionLabel,
            onDone: resolve,
          });
        }),
      onChange: refresh,
    }).then((outcome) => {
      if (outcome === 'parked') pushLifecycleEvent(node, 'parked by user — terminal closed');
      refresh();
    });
  };

  const requestResume = (agentId: string): void => {
    if (!lifecycleBridge?.agentLifecycle) return;
    const node = ledger.entry(agentId)?.node;
    void resumeAgent({ ledger, lifecycle: lifecycleBridge.agentLifecycle, agentId, onChange: refresh }).then((outcome) => {
      if (outcome === 'resumed' && node) pushLifecycleEvent(node, 'resumed by user — new terminal');
      refresh();
    });
  };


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
    if (event.key !== 'Escape') return;
    if (record) setRecord(null);
    else if (renderer.selectedId() !== null) renderer.selectAgent(null);
  };
  window.addEventListener('keydown', onKey);

  const handle = (gen: number) => (msg: StreamMessage): void => {
    if (gen !== generation) return;
    switch (msg.kind) {
      case 'hello':
        renderer.setSourceMode(msg.mode);
        break;
      case 'snapshot':
        latestRaw = msg.state;
        refresh();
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
    refreshLifecycleView();
  };

  const requestFocus = (node: AgentNode): void => {
    const environment = node.hostId && node.hostId !== 'local' ? node.hostId : 'local';
    if (import.meta.env.DEV) {
      (window as unknown as { __ovFocusLog: { id: string; terminal: string | null; environment: string }[] }).__ovFocusLog.push({
        id: node.id,
        terminal: node.terminal,
        environment,
      });
    }
    if (!node.terminal) {
      pushLifecycleEvent(node, 'cannot focus in Orca — no live terminal handle on record');
      return;
    }
    if (!lifecycleBridge?.agentLifecycle) {
      pushLifecycleEvent(node, 'cannot focus in Orca — no bridge outside the desktop app');
      return;
    }
    void lifecycleBridge
      .agentLifecycle({ op: 'focus', terminal: node.terminal, environment })
      .then((res) => {
        if (res.ok) pushLifecycleEvent(node, 'focused in Orca');
        else pushLifecycleEvent(node, `focus failed — ${res.error ?? 'unknown error'}`);
        refresh();
      })
      .catch((error) => {
        pushLifecycleEvent(node, `focus failed — ${error instanceof Error ? error.message : String(error)}`);
        refresh();
      });
  };

  renderer.onAgentFocus = (id) => {
    if (!latestRaw) return;
    const node = latestRaw.agents.find((a) => a.id === id) ?? (latestRaw.coordinator?.id === id ? latestRaw.coordinator : null);
    if (node) requestFocus(node);
  };

  renderer.onLifecycleAction = (action) => {
    if (!ledger.enabled || !latestRaw) return;
    switch (action.kind) {
      case 'park': {
        const node = latestRaw.agents.find((a) => a.id === action.agentId);
        if (node?.terminal) requestPark(node);
        break;
      }
      case 'resume':
        requestResume(action.agentId);
        break;
      case 'dismiss':
        ledger.dismiss(action.agentId);
        refresh();
        break;
      case 'toggleGhosts':
        ledger.setShowHidden(!ledger.showHidden);
        refresh();
        break;
    }
  };

  const begin = (): void => {
    generation += 1;
    source?.stop();
    renderer.reset();
    ledger = new LifecycleLedger();
    ledger.enabled = mode === 'live' && Boolean(lifecycleBridge?.agentLifecycle);
    latestRaw = null;
    refreshLifecycleView();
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
