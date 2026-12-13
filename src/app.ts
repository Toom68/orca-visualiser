import { mountControls, notifyUpdate, type ProjectOption, type RecordChoice } from './controls';
import { createRenderer, parseRecord, projectKeyOf, projectLabelOf, type Renderer } from './renderer';
import { createSource } from './sources';
import { initUpdater } from './updater';
import type { AgentNode, CollectorCapabilities, DataMode, MachineStatus, StreamMessage, VizEvent, VizSource, VizState } from './shared/contract';
import { mountNowPlayingStrip } from './music/strip';
import type { DemoMusicScene } from './music/demo-source';
import { LifecycleLedger, NUDGE_BODY, NUDGE_SUBJECT, parkAgent, resumeAgent, sendTalkback } from './lifecycle';
import { confirmAction } from './renderer/confirm';
import { createTauriBridge } from './collector/bridge-tauri';
import { agentName, truncate } from './renderer/format';
import { createVoice } from './voice/voice';
import { AwayWatcher } from './away/away';
import { AwayJournal, composeDigest } from './away/journal';
import { DigestCard } from './renderer/digest';

export interface App {
  destroy(): void;
  /** Frame timing stats — the embed's documented handle reaches them here. */
  fpsStats(): ReturnType<Renderer['fpsStats']>;
}

export interface AppOptions {
  /**
   * Embed edition: demo mode is locked, the controls island is not mounted,
   * and nothing writes to the host page's URL, globals or bridge.
   */
  embed?: boolean;
  /** Layout viewport — embed passes its mount box instead of the window. */
  viewport?: () => { width: number; height: number };
  /** Element that receives the design font size; embed scopes it to the mount. */
  fontSizeHost?: HTMLElement;
  /** Explicit demo music scene for the now-playing strip (embed: 'cycling'). */
  musicScene?: DemoMusicScene;
  /** Colour trial accent hue for packet streams. */
  accent?: string;
  /** Force the fps readout on. */
  fps?: boolean;
}

export function startApp(root: HTMLElement, initialMode: DataMode, capabilities?: CollectorCapabilities, machineStatusProvider?: () => MachineStatus | null, options: AppOptions = {}): App {
  const params = new URLSearchParams(window.location.search);
  let record: RecordChoice | null = options.embed ? null : parseRecord(params.get('record'));
  let mode: DataMode = initialMode;
  let source: VizSource | null = null;
  let generation = 0;

  /* ---------------------------------------------------- project filter */
  // The filter is the user's curation of the map: which project rings exist
  // at all. It persists across sessions — the hidden set, not the shown set,
  // so projects appearing later show up unfiltered.
  const FILTER_LS = 'ov:projectFilter';
  const readFilter = (): Set<string> => {
    try {
      const raw = JSON.parse(localStorage.getItem(FILTER_LS) ?? '[]') as unknown;
      return new Set(Array.isArray(raw) ? raw.filter((k): k is string => typeof k === 'string') : []);
    } catch {
      return new Set();
    }
  };
  let hiddenProjects = readFilter();
  const persistFilter = (): void => {
    try {
      localStorage.setItem(FILTER_LS, JSON.stringify([...hiddenProjects]));
    } catch {
      /* storage unavailable */
    }
  };
  const projectsOf = (state: VizState): ProjectOption[] => {
    const map = new Map<string, string>();
    for (const a of state.agents) {
      const key = projectKeyOf(a);
      if (!map.has(key)) map.set(key, projectLabelOf(a));
    }
    if (state.coordinator) {
      const key = projectKeyOf(state.coordinator);
      if (!map.has(key)) map.set(key, projectLabelOf(state.coordinator));
    }
    return [...map.entries()]
      .map(([key, label]) => ({ key, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  };
  /** Push the curation into the wheel and controls; returns the hidden count. */
  const applyFilter = (state: VizState | null): number => {
    const projects = state ? projectsOf(state) : [];
    const known = new Set(projects.map((p) => p.key));
    let pruned = false;
    for (const key of [...hiddenProjects]) {
      if (!known.has(key)) {
        hiddenProjects.delete(key);
        pruned = true;
      }
    }
    if (pruned) persistFilter();
    const hiddenCount = renderer.setProjectFilter(hiddenProjects);
    controls.update({ projects, hiddenProjects, hiddenCount });
    return hiddenCount;
  };

  if (import.meta.env.DEV) {
    (window as unknown as { __ovNotifyUpdate: typeof notifyUpdate }).__ovNotifyUpdate = notifyUpdate;
    (window as unknown as { __ovSelect: (id: string | null) => void; __ovAgents: () => string[] }).__ovSelect = (id) =>
      renderer.selectAgent(id);
    (window as unknown as { __ovAgents: () => string[] }).__ovAgents = () => renderer.agentIds();
    (window as unknown as { __ovSelected: () => string | null }).__ovSelected = () => renderer.selectedId();
    (window as unknown as { __ovNodePos: () => { id: string; x: number; y: number; r: number }[] }).__ovNodePos = () =>
      renderer.nodePositions();
    (window as unknown as { __ovCamera: () => ReturnType<Renderer['cameraState']> }).__ovCamera = () => renderer.cameraState();
    (window as unknown as { __ovRings: () => ReturnType<Renderer['ringInfo']> }).__ovRings = () => renderer.ringInfo();
    (window as unknown as { __ovAttention: () => ReturnType<Renderer['attentionEntries']> }).__ovAttention = () => renderer.attentionEntries();
    (window as unknown as { __ovSelect: (id: string | null) => void }).__ovSelect = (id) => renderer.selectAgent(id);
    (window as unknown as { __ovFocus: (id: string) => boolean }).__ovFocus = (id) => renderer.focusAgent(id);
    (window as unknown as { __ovFilter: (keys: string[]) => number }).__ovFilter = (keys) => {
      hiddenProjects = new Set(keys);
      persistFilter();
      return applyFilter(latestRaw);
    };
    (window as unknown as { __ovFocusLog: { id: string; terminal: string | null; environment: string }[] }).__ovFocusLog = [];
    (
      window as unknown as {
        __ovAway: {
          status(): { away: boolean; sinceMs: number | null; entries: number; card: boolean };
          /** Drives the real return path — same handler the watcher calls. */
          show(awayMs: number, sinceMs?: number): void;
          hide(): void;
          tick(): Promise<void>;
        };
      }
    ).__ovAway = {
      status: () => ({ away: watcher.away, sinceMs: watcher.sinceMs, entries: journal.size, card: digest.visible }),
      show: (awayMs, sinceMs) => onReturn({ awaySinceMs: sinceMs ?? Date.now() - awayMs, awayMs }),
      hide: () => digest.dismiss(),
      tick: () => watcher.tick(),
    };
  }

  const renderer: Renderer = createRenderer(root, {
    record,
    fps: params.get('fps') === '1' || options.fps === true,
    viewport: options.viewport,
    fontSizeHost: options.fontSizeHost,
    debugGlobals: !options.embed,
    embed: options.embed,
    accent: options.accent,
    attentionUi: !options.embed,
  });
  const musicStrip = mountNowPlayingStrip(renderer.musicHost, options.musicScene);

  /* -------------------------------------------------------- lifecycle */
  const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
  const lifecycleBridge = inTauri && !options.embed ? createTauriBridge() : null;
  let ledger = new LifecycleLedger();
  let latestRaw: VizState | null = null;

  /* ------------------------------------------------- the return digest */
  // Away detection watches OS idle; the journal keeps the memory-only list of
  // things worth reporting when you come back. Embeds never get either — the
  // feature is chrome of the standalone instrument.
  const journal = new AwayJournal();
  const digest = new DigestCard(renderer.arenaHost, {
    onNavigate: (agentId) => renderer.revealAgent(agentId),
  });
  const onReturn = (info: { awaySinceMs: number; awayMs: number }): void => {
    // A small grace past the detected edge: input-idle and event clocks are
    // both honest but never exactly aligned.
    const lines = composeDigest(journal.entriesSince(info.awaySinceMs - 15_000), Date.now());
    if (lines.length) digest.show(lines, info.awayMs);
  };
  const watcher = new AwayWatcher({
    probe: () => lifecycleBridge?.systemIdle?.() ?? Promise.resolve(null),
    onReturn,
  });
  if (!options.embed) watcher.start();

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

  const pushLifecycleEvent = (
    node: AgentNode,
    text: string,
    kind?: 'park' | 'resume',
    type: VizEvent['type'] = 'state_changed',
    tag: VizEvent['tag'] = 'STATE',
  ): void => {
    const ev: VizEvent = {
      id: `lifecycle:${kind ?? 'note'}:${node.id}:${Date.now()}`,
      seq: Date.now(),
      atMs: Date.now(),
      type,
      tag,
      agentId: node.id,
      targetId: null,
      text: `${agentName(latestRaw, node.id) || node.id} — ${text}`,
    };
    journal.pushEvents([ev]);
    renderer.pushEvents([ev]);
    voice.pushEvents([ev]);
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
      if (outcome === 'parked') pushLifecycleEvent(node, 'parked by user — terminal closed', 'park');
      else if (outcome === 'failed') {
        const error = ledger.entry(node.id)?.lastError ?? 'unknown error';
        console.warn(`[lifecycle] park ${label} failed: ${error}`);
        pushLifecycleEvent(node, `park failed — ${error}`);
      }
      refresh();
    });
  };

  const requestResume = (agentId: string): void => {
    if (!lifecycleBridge?.agentLifecycle) return;
    const node = ledger.entry(agentId)?.node;
    void resumeAgent({ ledger, lifecycle: lifecycleBridge.agentLifecycle, agentId, onChange: refresh }).then((outcome) => {
      if (outcome === 'resumed' && node) pushLifecycleEvent(node, 'resumed by user — new terminal', 'resume');
      else if (outcome === 'failed') {
        const error = ledger.entry(agentId)?.lastError ?? 'unknown error';
        console.warn(`[lifecycle] resume ${agentId} failed: ${error}`);
        if (node) pushLifecycleEvent(node, `resume failed — ${error}`);
      }
      refresh();
    });
  };


  const controls = mountControls(renderer.controlsHost, {
    mode,
    projects: [],
    hiddenProjects,
    hiddenCount: 0,
    hidden: record !== null,
    onModeChange: (next) => switchMode(next),
    onProjectToggle: (key, hide) => {
      if (hide) hiddenProjects.add(key);
      else hiddenProjects.delete(key);
      persistFilter();
      applyFilter(latestRaw);
    },
    onProjectsReset: () => {
      hiddenProjects.clear();
      persistFilter();
      applyFilter(latestRaw);
    },
    onRecord: (size) => setRecord(size),
  });

  /* ------------------------------------------------------------- voice */
  // The voice is permanently off in the embed edition: `embed` makes every
  // path an honest no-op and no control is ever mounted there.
  const voice = createVoice({
    embed: options.embed === true,
    bridge: lifecycleBridge,
    machineSettings: () => machineStatusProvider?.()?.settings ?? null,
    onChange: (ui) => controls.update({ voice: { enabled: ui.enabled, volume: ui.volume, available: ui.available } }),
    onAnnounce: (agentId) => renderer.announceNode(agentId),
  });
  if (!options.embed) {
    const ui = voice.uiState();
    controls.update({
      voice: { enabled: ui.enabled, volume: ui.volume, available: ui.available },
      onVoiceToggle: () => voice.setEnabled(!voice.uiState().enabled),
      onVoiceVolume: (volume) => voice.setVolume(volume),
    });
  }

  const setRecord = (size: RecordChoice | null): void => {
    record = size;
    renderer.setRecord(size);
    controls.update({ hidden: size !== null });
    if (options.embed) return; // an embed never rewrites the host page's URL
    const url = new URL(window.location.href);
    if (size) url.searchParams.set('record', size);
    else url.searchParams.delete('record');
    window.history.replaceState(null, '', url);
  };

  /* ------------------------------------------------- attention director */
  // `n` cycles selection through nodes carrying attention in priority order
  // and flies the camera to each. Hidden projects' attention still counts in
  // the HUD number — truth — but cycling only visits visible nodes; if all
  // attention is filtered out the key honestly does nothing. Desktop-only.
  const directorVisited = new Set<string>();
  const cycleAttention = (): void => {
    const entries = renderer.attentionEntries();
    const visible = entries.filter((entry) => {
      const node = latestRaw?.agents.find((a) => a.id === entry.id) ?? (latestRaw?.coordinator?.id === entry.id ? latestRaw.coordinator : undefined);
      return node !== undefined && node !== null && !hiddenProjects.has(projectKeyOf(node));
    });
    if (!visible.length) {
      directorVisited.clear();
      return;
    }
    const remaining = visible.filter((entry) => !directorVisited.has(entry.id));
    if (!remaining.length) directorVisited.clear();
    const entry = (remaining.length ? remaining : visible)[0]!;
    directorVisited.add(entry.id);
    // Selecting acknowledges — the visit itself is the acknowledgment.
    renderer.selectAgent(entry.id);
    renderer.focusAgent(entry.id);
  };

  const isTypingTarget = (target: EventTarget | null): boolean =>
    target instanceof HTMLElement && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);

  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      if (record) setRecord(null);
      else if (renderer.selectedId() !== null) renderer.selectAgent(null);
      return;
    }
    if (options.embed || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
    if (event.key === 'n' || event.key === 'N') cycleAttention();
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
        journal.learnState(msg.state, msg.state.generatedAtMs);
        refresh();
        applyFilter(latestRaw);
        voice.setState(msg.state);
        break;
      case 'events':
        journal.pushEvents(msg.events);
        renderer.pushEvents(msg.events);
        voice.pushEvents(msg.events);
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
        else {
          console.warn(`[lifecycle] focus ${node.terminal} failed: ${res.error ?? 'unknown error'}`);
          pushLifecycleEvent(node, `focus failed — ${res.error ?? 'unknown error'}`);
        }
        refresh();
      })
      .catch((error) => {
        console.warn('[lifecycle] focus invoke rejected', error);
        pushLifecycleEvent(node, `focus failed — ${error instanceof Error ? error.message : String(error)}`);
        refresh();
      });
  };

  renderer.onAgentFocus = (id) => {
    if (!latestRaw) return;
    const node = latestRaw.agents.find((a) => a.id === id) ?? (latestRaw.coordinator?.id === id ? latestRaw.coordinator : null);
    if (node) requestFocus(node);
  };

  /**
   * The talk-back line: mail the selected agent through the orchestration
   * channel. The subject is the first line of the typed text; the body carries
   * honest provenance — the agent should know the human at the instrument
   * typed this, not the app.
   */
  renderer.onTalkback = async ({ kind, body }) => {
    const bridge = lifecycleBridge?.agentLifecycle;
    const shown = shownState();
    const id = renderer.selectedId();
    const node = id && shown ? shown.agents.find((a) => a.id === id) ?? (shown.coordinator?.id === id ? shown.coordinator : null) : null;
    if (!bridge || !ledger.enabled || !latestRaw || !node) return false;
    const text = body.trim();
    if (kind === 'message' && !text) return false;
    const subject = kind === 'nudge' ? NUDGE_SUBJECT : truncate(text.split('\n')[0]!, 72);
    const ask = kind === 'nudge' ? NUDGE_BODY : text;
    const outcome = await sendTalkback({
      ledger,
      lifecycle: bridge,
      node,
      runId: latestRaw.run?.id ?? null,
      subject,
      body: `Talk-back from the human operator via Orca Visualiser:\n\n${ask}`,
      onChange: refresh,
    });
    if (outcome === 'sent') pushLifecycleEvent(node, 'talk-back sent to the agent', undefined, 'message_sent', 'SEND');
    else if (outcome === 'failed') pushLifecycleEvent(node, 'talk-back failed — see panel for the error');
    refresh();
    return outcome === 'sent';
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
    journal.reset();
    digest.dismiss();
    ledger = new LifecycleLedger();
    ledger.enabled = mode === 'live' && Boolean(lifecycleBridge?.agentLifecycle);
    ledger.talkback = options.embed !== true;
    latestRaw = null;
    refreshLifecycleView();
    source = createSource(mode, capabilities, machineStatusProvider);
    renderer.setSourceMode(source.mode);
    source.setPinnedRun(null);
    source.start(handle(generation));
  };

  const switchMode = (next: DataMode): void => {
    if (options.embed || next === mode) return;
    mode = next;
    controls.update({ mode });
    begin();
  };

  begin();

  const disposeUpdater = initUpdater((update) => notifyUpdate(update));

  return {
    fpsStats: () => renderer.fpsStats(),
    destroy() {
      generation += 1;
      window.removeEventListener('keydown', onKey);
      watcher.stop();
      digest.destroy();
      disposeUpdater();
      source?.stop();
      controls.unmount();
      musicStrip.destroy();
      voice.destroy();
      renderer.destroy();
    },
  };
}
