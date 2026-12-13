import type { DataMode, ShellUpdate, VizEvent, VizState } from '../shared/contract';
import { AttentionTracker, summarizeAttention, type AttentionEntry } from '../attention/model';
import type { LifecycleAction, LifecycleView } from '../lifecycle';
import { RamChart } from './chart';
import { buildStage, type StageRefs } from './dom';
import { Feed } from './feed';
import { dotMatrixTextSprite } from './dither';
import { clamp } from './ease';
import { loadFonts } from './fonts';
import { formatGb } from './format';
import { Hud } from './hud';
import { RamAgentListView } from './ramlist';
import { ShellPanel } from './shell';
import { SpriteCache } from './sprites';
import { Wheel } from './wheel';

export { projectKeyOf, projectLabelOf } from './wheel';

export type RecordSize = '1920x1080' | '1080x1920';

export interface RendererOptions {
  record: RecordSize | null;
  fps: boolean;
  /**
   * Viewport the stage lays out against — defaults to the window. The embed
   * build passes its mount container so the instrument sizes to the embed box
   * instead of the host page.
   */
  viewport?: () => { width: number; height: number };
  /**
   * Element that receives the design font size (rem base + --ov-rem). Defaults
   * to the document root; the embed build passes a scoped element so a host
   * page's root font size is never touched.
   */
  fontSizeHost?: HTMLElement;
  /** Registers window.__ovFps — dev/test seam, off in the embed build. */
  debugGlobals?: boolean;
  /** Embed build: hides the side chrome (view reset, minimal, fullscreen). */
  embed?: boolean;
  /** Trial accent hue for packet streams; absent keeps pulses paper white. */
  accent?: string;
  /**
   * The "needs you" counter and director itinerary are desktop-only: the
   * embed showcases attention visuals but has no N-key director, so its
   * counter stays absent. Defaults on.
   */
  attentionUi?: boolean;
}

export interface Renderer {
  readonly controlsHost: HTMLElement;
  readonly musicHost: HTMLElement;
  /** The arena's clipping box — overlay hosts (return digest) mount here. */
  readonly arenaHost: HTMLElement;
  /** Frame timing stats — also reachable as __ovFps.stats() outside embed builds. */
  fpsStats(): FpsStats;
  /** Selection is reported outward so the app can start the shell source. */
  onAgentSelect: ((id: string | null) => void) | null;
  /** Double-click on a node asks the app to focus that agent (e.g. its Orca terminal). */
  onAgentFocus: ((id: string) => void) | null;
  /** Lifecycle button / ghost-toggle presses are reported outward; the app owns the write path. */
  onLifecycleAction: ((action: LifecycleAction) => void) | null;
  /** Talk-back Enter/nudge presses; resolves true when the send landed. */
  onTalkback: ((send: { kind: 'message' | 'nudge'; body: string }) => Promise<boolean>) | null;
  /** Programmatic select — same path as a click. */
  selectAgent(id: string | null): void;
  /** One-shot ring pulse on a node, paired with a spoken announcement. */
  announceNode(id: string | null): void;
  /** Select + glide the camera to the agent's node — the digest's doors. */
  revealAgent(id: string): void;
  /** Currently selected agent id (debug/test seam). */
  selectedId(): string | null;
  /** Update the shell panel's lifecycle action row. */
  setLifecycleView(view: LifecycleView): void;
  /** Agent ids currently in state, workers first (debug/test seam). */
  agentIds(): string[];
  /** Hit-testable node positions in canvas CSS px (debug/test seam). */
  nodePositions(): { id: string; x: number; y: number; r: number }[];
  /** Rings + their idle-collapse chips in canvas CSS px (debug/test seam). */
  ringInfo(): ReturnType<Wheel['ringInfo']>;
  /** Camera pan offset + eased/detented zoom (debug/test seam). */
  cameraState(): { rot: number; zoomIndex: number; zoomC: number; ox: number; oy: number };
  /** Attention itinerary in priority order — the N-key director's list. */
  attentionEntries(): AttentionEntry[];
  /** Glide the camera to centre a node; false when filtered out or gone. */
  focusAgent(id: string): boolean;
  /** Apply the project-filter curation; returns the hidden-member count. */
  setProjectFilter(hidden: ReadonlySet<string>): number;
  /** Reset wheel camera: pan, zoom and rotation back to defaults. */
  resetView(): void;
  setSourceMode(mode: DataMode | null): void;
  setState(state: VizState): void;
  pushEvents(events: VizEvent[]): void;
  pushShell(shell: ShellUpdate): void;
  setRecord(size: RecordSize | null): void;
  reset(): void;
  destroy(): void;
}

export interface FpsStats {
  frames: number;
  avgMs: number;
  worstMs: number;
  p99Ms: number;
  over20: number;
  seconds: number;
  workMs: number;
  workWorstMs: number;
}

const DESIGN: Record<RecordSize, [number, number]> = {
  '1920x1080': [1920, 1080],
  '1080x1920': [1080, 1920],
};

export function parseRecord(value: string | null): RecordSize | null {
  return value === '1920x1080' || value === '1080x1920' ? value : null;
}

export function createRenderer(root: HTMLElement, options: RendererOptions): Renderer {
  const refs: StageRefs = buildStage(root);
  const html = document.documentElement;
  const fontHost = options.fontSizeHost ?? html;
  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const forceReduced = new URLSearchParams(window.location.search).get('motion') === 'reduced';
  const reduced = (): boolean => forceReduced || reducedQuery.matches;

  const sprites = new SpriteCache();
  const wheel = new Wheel(refs.canvas, sprites, { reducedMotion: reduced(), accent: options.accent });
  const attention = new AttentionTracker();
  const attentionUi = options.attentionUi !== false;
  const pushAttention = (): void => {
    wheel.setAttention(attention.signals);
    hud.setAttention(attentionUi ? summarizeAttention(attention.signals.values()) : null);
  };
  if (import.meta.env.DEV) (window as unknown as { __ovWheel: Wheel }).__ovWheel = wheel;
  const chart = new RamChart(refs.chartCanvas, reduced);
  const hud = new Hud(refs, reduced);
  const feed = new Feed(refs.feedClip, refs.feedList, refs.feedCount, reduced);
  const ramList = new RamAgentListView(refs.chartPanel, refs.chartAgents, refs.chartAgentsNote);
  const shell = new ShellPanel(refs.shellPanel, refs.shellTitle, refs.shellStatus, refs.shellTail, refs.shellActions);

  let record: RecordSize | null = options.record;
  let latest: VizState | null = null;
  let selected: string | null = null;
  let destroyed = false;
  let raf = 0;
  let last = performance.now();
  let lastSecond = 0;

  refs.stage.dataset.reduced = reduced() ? '1' : '0';
  refs.stage.dataset.embed = options.embed ? '1' : '0';
  if (options.fps) refs.fps.hidden = false;

  /* ------------------------------------------------------------ fps meter */
  const samples = new Float32Array(2048);
  let sampleN = 0;
  let sampleStart = performance.now();
  let sampleWorst = 0;
  let sampleSum = 0;
  let workSum = 0;
  let workWorst = 0;
  let shown = 0;
  const fpsStats = (): FpsStats => {
    const n = Math.min(sampleN, samples.length);
    const sorted = Array.from(samples.subarray(0, n)).sort((a, b) => a - b);
    return {
      frames: sampleN,
      avgMs: sampleN ? sampleSum / sampleN : 0,
      worstMs: sampleWorst,
      p99Ms: sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]! : 0,
      over20: sorted.filter((v) => v > 20).length,
      seconds: (performance.now() - sampleStart) / 1000,
      workMs: sampleN ? workSum / sampleN : 0,
      workWorstMs: workWorst,
    };
  };
  const fpsReset = (): void => {
    sampleN = 0;
    sampleSum = 0;
    workSum = 0;
    workWorst = 0;
    sampleWorst = 0;
    sampleStart = performance.now();
  };
  if (options.debugGlobals !== false) {
    (window as unknown as { __ovFps: { stats: () => FpsStats; reset: () => void } }).__ovFps = { stats: fpsStats, reset: fpsReset };
  }

  /* -------------------------------------------------------------- layout */
  // The design sizes through the root font size; `rem` in the bundle maps onto
  // --ov-rem so the embed build can scale inside a scoped host without
  // touching the page's documentElement.
  const setRootSize = (px: string): void => {
    fontHost.style.fontSize = px;
    fontHost.style.setProperty('--ov-rem', px);
  };
  const apply = (): void => {
    const box = options.viewport?.();
    const W = box?.width ?? window.innerWidth;
    const H = box?.height ?? window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    let layout: 'landscape' | 'portrait';
    let scale = 1;
    const stage = refs.stage;
    if (record) {
      const [dw, dh] = DESIGN[record];
      layout = dw < dh ? 'portrait' : 'landscape';
      scale = Math.min(W / dw, H / dh);
      setRootSize(layout === 'portrait' ? '20px' : '16px');
      stage.style.width = `${dw}px`;
      stage.style.height = `${dh}px`;
      stage.style.transform = `translate(${(W - dw * scale) / 2}px, ${(H - dh * scale) / 2}px) scale(${scale})`;
    } else {
      layout = W / H < 0.78 ? 'portrait' : 'landscape';
      const unit = layout === 'portrait' ? Math.min(W / 1080, H / 1920) : Math.min(W / 1920, H / 1080);
      setRootSize(`${Math.min(38, Math.max(12.8, (layout === 'portrait' ? 20 : 16) * unit))}px`);
      stage.style.width = '';
      stage.style.height = '';
      stage.style.transform = '';
    }
    stage.dataset.layout = layout;
    stage.dataset.narrow = !record && W / (parseFloat(fontHost.style.fontSize) || 16) < 114 ? '1' : '0';
    stage.dataset.compact = !record && layout === 'landscape' && (W < 1200 || H < 800) ? '1' : '0';
    // Below the chrome's honest floor the embed drops every panel but the
    // wheel: at that size rails and readouts are noise, the constellation is
    // the instrument.
    stage.dataset.micro = !record && (W < 620 || H < 430) ? '1' : '0';
    stage.dataset.record = record ? '1' : '0';
    fontHost.dataset.record = record ? '1' : '0';
    syncCanvases(dpr * scale);
  };

  const syncCanvases = (backingScale: number): void => {
    const ww = refs.wheelWrap;
    const cw = ww.clientWidth;
    const ch = ww.clientHeight;
    if (cw > 0 && ch > 0) {
      const landscape = refs.stage.dataset.layout === 'landscape';
      // Rails hidden by the micro layout collapse to offsetLeft 0 — read them
      // only while they actually lay out, else the "inset" becomes huge.
      const colL = landscape && refs.colLeft.offsetParent !== null ? refs.colLeft : null;
      const colR = landscape && refs.colRight.offsetParent !== null ? refs.colRight : null;
      const insetL = colL ? colL.offsetWidth + colL.offsetLeft - ww.offsetLeft + 8 : 0;
      const insetR = colR ? ww.offsetLeft + cw - colR.offsetLeft + 8 : 0;
      wheel.resize(cw, ch, cw * backingScale, ch * backingScale, Math.max(0, insetL), Math.max(0, insetR));
    }
    const body = refs.chartCanvas.parentElement!;
    const bw = body.clientWidth;
    const bh = body.clientHeight;
    if (bw > 0 && bh > 0) {
      refs.chartCanvas.style.width = `${bw}px`;
      refs.chartCanvas.style.height = `${bh}px`;
      chart.resize(bw, bh, bw * backingScale, bh * backingScale);
    }
    feed.measure();
  };

  const ro = new ResizeObserver(() => {
    if (!destroyed) apply();
  });
  // The mount root itself: in the embed build the container — not the window —
  // is the viewport, so its resizes must re-run layout.
  ro.observe(root);
  ro.observe(refs.wheelWrap);
  ro.observe(refs.chartCanvas.parentElement!);
  ro.observe(refs.feedClip);
  const onResize = (): void => apply();
  window.addEventListener('resize', onResize);

  /* ------------------------------------------------- split handles + view */
  // Sizes persist across sessions; everything is stored in px so it survives
  // the stage's font scaling.
  const LS = 'ov:layout';
  const readLayout = (): { bottom?: number; railL?: number; railR?: number; panelW?: number[]; minimal?: boolean } => {
    try {
      return JSON.parse(localStorage.getItem(LS) ?? '{}') as { bottom?: number; railL?: number; railR?: number; panelW?: number[]; minimal?: boolean };
    } catch {
      return {};
    }
  };
  // Bottom-panel columns: fr weights sized from real px so the proportions the
  // user dragged are what persist, regardless of rem scaling.
  const applyPanelW = (w: number[]): void => {
    const [c, f, s] = w;
    if (!c || !f || !s) return;
    refs.stage.style.setProperty('--w-chart', `${c}fr`);
    refs.stage.style.setProperty('--w-feed', `${f}fr`);
    refs.stage.style.setProperty('--w-shell', `${s}fr`);
  };
  const saved = readLayout();
  if (saved.bottom) refs.stage.style.setProperty('--bottom-h', `${saved.bottom}px`);
  if (saved.railL) refs.stage.style.setProperty('--rail-l', `${saved.railL}px`);
  if (saved.railR) refs.stage.style.setProperty('--rail-r', `${saved.railR}px`);
  if (Array.isArray(saved.panelW)) applyPanelW(saved.panelW);
  const persistLayout = (): void => {
    try {
      localStorage.setItem(
        LS,
        JSON.stringify({
          ...readLayout(),
          bottom: refs.chartPanel.getBoundingClientRect().height || undefined,
          railL: refs.colLeft.offsetWidth || undefined,
          railR: refs.colRight.offsetWidth || undefined,
          panelW:
            refs.stage.dataset.minimal === '1' || refs.chartPanel.offsetParent === null
              ? readLayout().panelW
              : [
                  refs.chartPanel.getBoundingClientRect().width,
                  refs.feedPanel.getBoundingClientRect().width,
                  refs.shellPanel.getBoundingClientRect().width,
                ],
          minimal: refs.stage.dataset.minimal === '1' ? true : undefined,
        }),
      );
    } catch {
      /* storage unavailable */
    }
  };
  const dragSplit = (el: HTMLElement, start: () => number, onMove: (size: number, dx: number, dy: number) => void): void => {
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      el.dataset.active = '1';
      const x0 = e.clientX;
      const y0 = e.clientY;
      const size0 = start();
      const move = (ev: PointerEvent): void => onMove(size0, ev.clientX - x0, ev.clientY - y0);
      const up = (): void => {
        el.dataset.active = '0';
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        persistLayout();
      };
      // Window-level listeners: elements under pointer-events:none ancestors
      // don't get capture retargeting reliably, and it costs nothing elsewhere.
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  };
  dragSplit(
    refs.splitBottom,
    () => refs.chartPanel.getBoundingClientRect().height,
    (size, _dx, dy) => refs.stage.style.setProperty('--bottom-h', `${clamp(size - dy, 120, refs.stage.clientHeight * 0.6)}px`),
  );
  dragSplit(
    refs.splitLeft,
    () => refs.colLeft.offsetWidth,
    (size, dx) => {
      refs.stage.style.setProperty('--rail-l', `${clamp(size + dx, 140, refs.stage.clientWidth * 0.34)}px`);
      apply();
    },
  );
  dragSplit(
    refs.splitRight,
    () => refs.colRight.offsetWidth,
    (size, dx) => {
      refs.stage.style.setProperty('--rail-r', `${clamp(size - dx, 140, refs.stage.clientWidth * 0.4)}px`);
      apply();
    },
  );
  // The bottom row splits between chart | feed | shell. The dragged pair keeps
  // the third untouched: all three columns are reweighted in px units at drag
  // start so the untouched one keeps its real size, then the boundary move
  // redistributes only the pair.
  const dragPanelPair = (splitEl: HTMLElement, left: HTMLElement, right: HTMLElement, third: HTMLElement, varL: string, varR: string, varT: string): void => {
    splitEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      splitEl.setPointerCapture(e.pointerId);
      splitEl.dataset.active = '1';
      const x0 = e.clientX;
      const wL0 = left.getBoundingClientRect().width;
      const wR0 = right.getBoundingClientRect().width;
      const wT0 = third.getBoundingClientRect().width;
      refs.stage.style.setProperty(varT, `${wT0}fr`);
      const move = (ev: PointerEvent): void => {
        const dx = ev.clientX - x0;
        const wL = clamp(wL0 + dx, 160, wL0 + wR0 - 160);
        const wR = wL0 + wR0 - wL;
        refs.stage.style.setProperty(varL, `${wL}fr`);
        refs.stage.style.setProperty(varR, `${wR}fr`);
      };
      const up = (): void => {
        splitEl.dataset.active = '0';
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        persistLayout();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  };
  dragPanelPair(refs.splitChart, refs.chartPanel, refs.feedPanel, refs.shellPanel, '--w-chart', '--w-feed', '--w-shell');
  dragPanelPair(refs.splitFeed, refs.feedPanel, refs.shellPanel, refs.chartPanel, '--w-feed', '--w-shell', '--w-chart');

  // Minimal bottom row: one toggle, persisted with the rest of the layout.
  // An inline --bottom-h would beat the strip's CSS height, so the user's
  // height lives only in storage while the strip is up.
  const setMinimal = (v: boolean): void => {
    refs.stage.dataset.minimal = v ? '1' : '0';
    refs.minToggle.dataset.on = v ? '1' : '0';
    if (v) {
      refs.stage.style.removeProperty('--bottom-h');
    } else {
      const bottom = readLayout().bottom;
      if (bottom) refs.stage.style.setProperty('--bottom-h', `${bottom}px`);
    }
    persistLayout();
  };
  refs.minToggle.addEventListener('click', () => setMinimal(refs.stage.dataset.minimal !== '1'));
  if (saved.minimal) setMinimal(true);

  // Fullscreen: the cluster button and F11 both route here. In the Tauri shell
  // the native window API owns the chrome; in a browser we use the DOM API.
  const toggleFullscreen = (): void => {
    if (options.embed) return;
    const w = window as unknown as { __TAURI_INTERNALS__?: unknown };
    if (w.__TAURI_INTERNALS__) {
      void import('@tauri-apps/api/window')
        .then(async ({ getCurrentWindow }) => {
          const win = getCurrentWindow();
          await win.setFullscreen(!(await win.isFullscreen()));
        })
        .catch(() => undefined);
      return;
    }
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  };
  const onFullscreenChange = (): void => {
    refs.fsToggle.dataset.on = document.fullscreenElement ? '1' : '0';
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'F11' && !options.embed) {
      e.preventDefault();
      toggleFullscreen();
    }
  };
  refs.fsToggle.addEventListener('click', toggleFullscreen);
  document.addEventListener('fullscreenchange', onFullscreenChange);
  window.addEventListener('keydown', onKeyDown);
  refs.viewReset.addEventListener('click', () => api.resetView());
  const onReduced = (): void => {
    wheel.setReducedMotion(reduced());
    refs.stage.dataset.reduced = reduced() ? '1' : '0';
  };
  reducedQuery.addEventListener('change', onReduced);

  void loadFonts().then(() => {
    sprites.flush();
    wheel.invalidateText();
    hud.refreshDotType();
  });

  /* ---------------------------------------------------------- frame loop */
  const loop = (t: number): void => {
    if (destroyed) return;
    raf = requestAnimationFrame(loop);
    const dt = t - last;
    last = t;
    if (dt <= 0) return;
    const w0 = performance.now();
    wheel.frame(t, dt);
    chart.frame(t, dt / 1000);
    hud.frame(t);
    const work = performance.now() - w0;
    workSum += work;
    if (work > workWorst) workWorst = work;
    if (t - lastSecond > 1000) {
      lastSecond = t;
      hud.refreshAgo();
    }
    if (dt < 1000) {
      samples[sampleN % samples.length] = dt;
      sampleN++;
      sampleSum += dt;
      if (dt > sampleWorst) sampleWorst = dt;
    }
    if (options.fps && t - shown > 1000) {
      shown = t;
      const s = fpsStats();
      const fpsText = `${(1000 / Math.max(0.001, s.avgMs)).toFixed(1)} fps  avg ${s.avgMs.toFixed(2)} ms  p99 ${s.p99Ms.toFixed(1)}  worst ${s.worstMs.toFixed(1)} ms  js ${s.workMs.toFixed(2)}/${s.workWorstMs.toFixed(1)} ms  ${s.seconds.toFixed(0)} s  >20ms: ${s.over20}`;
      refs.fps.setAttribute('aria-label', fpsText);
      refs.fps.replaceChildren(dotMatrixTextSprite(fpsText, '#a3a29c', 1));
    }
  };

  apply();
  raf = requestAnimationFrame(loop);

  /* ----------------------------------------------------------------- api */
  const updateChartHeader = (state: VizState): void => {
    const last = state.ramSeries[state.ramSeries.length - 1];
    if (!last) {
      refs.chartValue.textContent = 'n/a';
      refs.chartSub.textContent = '';
      return;
    }
    refs.chartValue.textContent = formatGb(last.usedBytes);
    refs.chartSub.textContent = `${((last.usedBytes / last.totalBytes) * 100).toFixed(0)}% of ${formatGb(last.totalBytes, 0)}${last.orcaBytes !== null ? `, Orca ${formatGb(last.orcaBytes)}` : ''}`;
  };

  const api: Renderer = {
    controlsHost: refs.controlsHost,
    musicHost: refs.musicHost,
    arenaHost: refs.wheelWrap,
    fpsStats,
    onAgentSelect: null,
    onAgentFocus: null,
    onLifecycleAction: null,
    onTalkback: null,
    selectAgent(id) {
      select(id);
    },
    announceNode(id) {
      if (id) wheel.announceNode(id, performance.now());
    },
    revealAgent(id) {
      select(id);
      wheel.flyToAgent(id);
    },
    selectedId() {
      return selected;
    },
    setLifecycleView(view) {
      shell.setLifecycle(view);
      shell.setTalkback(view.talkback);
    },
    agentIds() {
      if (!latest) return [];
      const workers = latest.agents.filter((a) => a.role === 'worker').map((a) => a.id);
      const rest = latest.agents.filter((a) => a.role !== 'worker').map((a) => a.id);
      return [...workers, ...rest];
    },
    nodePositions() {
      return wheel.nodePositions();
    },
    ringInfo() {
      return wheel.ringInfo();
    },
    cameraState() {
      return wheel.cameraState();
    },
    attentionEntries() {
      return attention.ordered();
    },
    focusAgent(id) {
      return wheel.focusNode(id);
    },
    setProjectFilter(hidden) {
      return wheel.setProjectFilter(hidden);
    },
    resetView() {
      wheel.resetView();
    },
    setSourceMode(mode) {
      refs.stage.dataset.sourceMode = mode ?? 'none';
      hud.setMode(mode);
    },
    setState(state) {
      latest = state;
      const now = performance.now();
      hud.setMode(state.mode);
      hud.setState(state, now);
      attention.update(state, now);
      pushAttention();
      wheel.setState(state);
      chart.setState(state);
      feed.setState(state);
      ramList.setState(state);
      updateChartHeader(state);
    },
    pushEvents(events) {
      if (!events.length) return;
      wheel.pushEvents(events, performance.now());
      feed.push(events);
    },
    pushShell(update) {
      shell.update(update);
    },
    setRecord(size) {
      record = size;
      apply();
    },
    reset() {
      latest = null;
      attention.reset();
      pushAttention();
      wheel.reset();
      chart.reset();
      feed.reset();
      ramList.reset();
      shell.hide();
      refs.stage.dataset.stale = '0';
      api.onAgentSelect?.(null);
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      reducedQuery.removeEventListener('change', onReduced);
      void latest;
    },
  };

  const select = (id: string | null): void => {
    selected = id;
    wheel.setSelected(id);
    ramList.setSelected(id);
    // Selecting acknowledges: failed/mail/finished clear for that node; a
    // stall is truth and stays until the stall itself clears.
    if (id !== null) {
      attention.acknowledge(id);
      pushAttention();
    }
    const node =
      id === null || !latest ? null : (latest.agents.find((a) => a.id === id) ?? (latest.coordinator?.id === id ? latest.coordinator : null));
    if (id === null) shell.hide();
    else shell.setAgent(node, latest);
    api.onAgentSelect?.(id);
  };
  wheel.onSelect = select;
  wheel.onFocus = (id) => api.onAgentFocus?.(id);
  ramList.onSelect = select;
  shell.onAction = (kind) => {
    if (kind === 'toggleGhosts') {
      api.onLifecycleAction?.({ kind: 'toggleGhosts' });
    } else if (selected && (kind === 'park' || kind === 'resume' || kind === 'dismiss')) {
      api.onLifecycleAction?.({ kind, agentId: selected });
    }
  };
  shell.onTalk = (kind, text) => api.onTalkback?.({ kind, body: text }) ?? Promise.resolve(false);

  return api;
}
