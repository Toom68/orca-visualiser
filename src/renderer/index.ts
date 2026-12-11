import type { DataMode, VizEvent, VizState } from '../shared/contract';
import { RamChart } from './chart';
import { buildStage, type StageRefs } from './dom';
import { Feed } from './feed';
import { dotMatrixTextSprite } from './dither';
import { loadFonts } from './fonts';
import { formatGb } from './format';
import { Hud } from './hud';
import { SpriteCache } from './sprites';
import { Wheel } from './wheel';

export type RecordSize = '1920x1080' | '1080x1920';

export interface RendererOptions {
  record: RecordSize | null;
  fps: boolean;
}

export interface Renderer {
  readonly controlsHost: HTMLElement;
  readonly musicHost: HTMLElement;
  setSourceMode(mode: DataMode | null): void;
  setState(state: VizState): void;
  pushEvents(events: VizEvent[]): void;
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
  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const forceReduced = new URLSearchParams(window.location.search).get('motion') === 'reduced';
  const reduced = (): boolean => forceReduced || reducedQuery.matches;

  const sprites = new SpriteCache();
  const wheel = new Wheel(refs.canvas, sprites, { reducedMotion: reduced() });
  const chart = new RamChart(refs.chartCanvas, reduced);
  const hud = new Hud(refs, reduced);
  const feed = new Feed(refs.feedClip, refs.feedList, refs.feedCount, reduced);

  let record: RecordSize | null = options.record;
  let latest: VizState | null = null;
  let destroyed = false;
  let raf = 0;
  let last = performance.now();
  let lastSecond = 0;

  refs.stage.dataset.reduced = reduced() ? '1' : '0';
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
  (window as unknown as { __ovFps: { stats: () => FpsStats; reset: () => void } }).__ovFps = { stats: fpsStats, reset: fpsReset };

  /* -------------------------------------------------------------- layout */
  const apply = (): void => {
    const W = window.innerWidth;
    const H = window.innerHeight;
    const dpr = window.devicePixelRatio || 1;
    let layout: 'landscape' | 'portrait';
    let scale = 1;
    const stage = refs.stage;
    if (record) {
      const [dw, dh] = DESIGN[record];
      layout = dw < dh ? 'portrait' : 'landscape';
      scale = Math.min(W / dw, H / dh);
      html.style.fontSize = layout === 'portrait' ? '20px' : '16px';
      stage.style.width = `${dw}px`;
      stage.style.height = `${dh}px`;
      stage.style.transform = `translate(${(W - dw * scale) / 2}px, ${(H - dh * scale) / 2}px) scale(${scale})`;
    } else {
      layout = W / H < 0.78 ? 'portrait' : 'landscape';
      const unit = layout === 'portrait' ? Math.min(W / 1080, H / 1920) : Math.min(W / 1920, H / 1080);
      html.style.fontSize = `${Math.min(38, Math.max(12.8, (layout === 'portrait' ? 20 : 16) * unit))}px`;
      stage.style.width = '';
      stage.style.height = '';
      stage.style.transform = '';
    }
    stage.dataset.layout = layout;
    stage.dataset.narrow = !record && W / (parseFloat(html.style.fontSize) || 16) < 114 ? '1' : '0';
    stage.dataset.compact = !record && layout === 'landscape' && (W < 1200 || H < 800) ? '1' : '0';
    stage.dataset.record = record ? '1' : '0';
    html.dataset.record = record ? '1' : '0';
    syncCanvases(dpr * scale);
  };

  const syncCanvases = (backingScale: number): void => {
    const ww = refs.wheelWrap;
    const cw = ww.clientWidth;
    const ch = ww.clientHeight;
    if (cw > 0 && ch > 0) {
      const landscape = refs.stage.dataset.layout === 'landscape';
      const insetL = landscape ? refs.colLeft.offsetWidth + refs.colLeft.offsetLeft - ww.offsetLeft + 8 : 0;
      const insetR = landscape ? ww.offsetLeft + cw - refs.colRight.offsetLeft + 8 : 0;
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
  ro.observe(refs.wheelWrap);
  ro.observe(refs.chartCanvas.parentElement!);
  ro.observe(refs.feedClip);
  const onResize = (): void => apply();
  window.addEventListener('resize', onResize);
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

  return {
    controlsHost: refs.controlsHost,
    musicHost: refs.musicHost,
    setSourceMode(mode) {
      refs.stage.dataset.sourceMode = mode ?? 'none';
      hud.setMode(mode);
    },
    setState(state) {
      latest = state;
      const now = performance.now();
      hud.setMode(state.mode);
      hud.setState(state, now);
      wheel.setState(state);
      chart.setState(state);
      feed.setState(state);
      updateChartHeader(state);
    },
    pushEvents(events) {
      if (!events.length) return;
      wheel.pushEvents(events, performance.now());
      feed.push(events);
    },
    setRecord(size) {
      record = size;
      apply();
    },
    reset() {
      latest = null;
      wheel.reset();
      chart.reset();
      feed.reset();
      refs.stage.dataset.stale = '0';
    },
    destroy() {
      destroyed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', onResize);
      reducedQuery.removeEventListener('change', onReduced);
      void latest;
    },
  };
}
