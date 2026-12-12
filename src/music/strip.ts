import type { NowPlayingSnapshot, NowPlayingTransportCommand } from '../shared/contract';
import { dotMatrixTextSprite } from '../renderer/dither';
import { renderCmykArtwork, renderCmykNoArtworkPlate } from './cmyk';
import type { DemoMusicScene, DemoNowPlayingSnapshot } from './demo-source';
import { createNowPlayingSource, type NowPlayingSource } from './source';

export interface NowPlayingStripHandle {
  destroy(): void;
}

const POLL_MS = 1000;
const PROGRESS_MS = 250;
const INK = '#e6e4df';

function fmtTime(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '';
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('artwork decode failed'));
    image.src = src;
  });
}

function artworkObjectUrl(snapshot: NowPlayingSnapshot): string | null {
  const art = snapshot.artwork;
  if (!art?.bytesBase64) return null;
  const binary = atob(art.bytesBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: art.mimeType || 'image/jpeg' }));
}

function fitDotCanvas(text: string, maxWidth: number, color: string): HTMLCanvasElement {
  let canvas = dotMatrixTextSprite(text, color, 1);
  if (canvas.width / (window.devicePixelRatio || 1) <= maxWidth) return canvas;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    canvas = dotMatrixTextSprite(`${text.slice(0, mid)}…`, color, 1);
    if (canvas.width / (window.devicePixelRatio || 1) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return dotMatrixTextSprite(`${text.slice(0, lo)}…`, color, 1);
}

export function mountNowPlayingStrip(host: HTMLElement, sceneOverride?: DemoMusicScene): NowPlayingStripHandle {
  const source = createNowPlayingSource(sceneOverride);
  if (!source) return { destroy() {} };
  return mountWithSource(host, source);
}

export function mountWithSource(host: HTMLElement, source: NowPlayingSource): NowPlayingStripHandle {
  const reducedQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const forceReduced = new URLSearchParams(window.location.search).get('motion') === 'reduced';
  const reduced = () => forceReduced || reducedQuery.matches;

  host.innerHTML = `
<section class="music-strip" data-state="playing" hidden aria-label="Now playing">
  <div class="music-grip" role="separator" aria-label="Drag to move the now-playing strip"></div>
  <div class="music-art" aria-hidden="true"></div>
  <div class="music-copy">
    <div class="music-line music-title"><span class="music-clip"></span></div>
    <div class="music-line music-artist"><span class="music-clip"></span></div>
  </div>
  <div class="music-transport" aria-label="Playback controls">
    <button type="button" data-command="previous" aria-label="Previous track">back</button>
    <button type="button" data-command="toggle" aria-label="Play or pause">pause</button>
    <button type="button" data-command="next" aria-label="Next track">next</button>
  </div>
  <div class="music-time" aria-hidden="true"></div>
  <div class="music-progress" aria-hidden="true"><i></i></div>
  <button type="button" class="music-collapse" aria-label="Collapse or expand the now-playing strip">–</button>
</section>`;

  const strip = host.querySelector<HTMLElement>('.music-strip')!;
  const grip = host.querySelector<HTMLElement>('.music-grip')!;
  const collapseBtn = host.querySelector<HTMLButtonElement>('.music-collapse')!;
  const art = host.querySelector<HTMLElement>('.music-art')!;
  const titleClip = host.querySelector<HTMLElement>('.music-title .music-clip')!;
  const artistClip = host.querySelector<HTMLElement>('.music-artist .music-clip')!;
  const time = host.querySelector<HTMLElement>('.music-time')!;
  const progress = host.querySelector<HTMLElement>('.music-progress i')!;
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('.music-transport button')];
  const artCache = new Map<string, HTMLCanvasElement>();

  let destroyed = false;
  let snapshot: NowPlayingSnapshot | null = null;
  let polling = false;
  let renderSeq = 0;
  let textKey = '';
  let artKey = '';

  const positionNow = (s: NowPlayingSnapshot, now = Date.now()): number | null => {
    if (s.positionMs === null) return null;
    let pos = s.positionMs;
    if (s.status === 'playing' && s.positionUpdatedAtMs !== null) {
      pos += Math.max(0, now - s.positionUpdatedAtMs) * (s.playbackRate ?? 1);
    }
    return s.durationMs !== null && s.durationMs > 0 ? Math.min(pos, s.durationMs) : pos;
  };

  const setLine = (clip: HTMLElement, text: string): void => {
    clip.replaceChildren();
    const width = Math.max(40, clip.clientWidth || clip.parentElement?.clientWidth || 150);
    const upper = text.toUpperCase();
    const canvas = dotMatrixTextSprite(upper, INK, 1);
    const cssWidth = canvas.width / (window.devicePixelRatio || 1);
    if (cssWidth <= width || reduced()) {
      clip.append(fitDotCanvas(upper, width, INK));
      clip.classList.remove('marquee');
      return;
    }
    const lane = document.createElement('span');
    lane.className = 'music-marquee-lane';
    lane.style.setProperty('--music-distance', `${Math.ceil(cssWidth + 18)}px`);
    lane.append(canvas, dotMatrixTextSprite(upper, INK, 1));
    clip.append(lane);
    clip.classList.add('marquee');
  };

  const renderText = (): void => {
    if (!snapshot) return;
    const key = `${snapshot.title}|${snapshot.artist ?? ''}|${reduced()}`;
    if (key === textKey) return;
    textKey = key;
    setLine(titleClip, snapshot.title);
    setLine(artistClip, snapshot.artist || snapshot.album || snapshot.player || 'unknown player');
  };

  const renderArt = async (): Promise<void> => {
    if (!snapshot) return;
    const demoUrl = (snapshot as DemoNowPlayingSnapshot).demoArtworkUrl;
    const byteLen = snapshot.artwork?.bytesBase64.length ?? 0;
    const key = snapshot.artwork ? `os:${byteLen}:${snapshot.artwork.mimeType}:${snapshot.artwork.bytesBase64.slice(0, 32)}:${snapshot.artwork.bytesBase64.slice(-32)}` : demoUrl ? `demo:${demoUrl}` : 'plate';
    if (key === artKey) return;
    artKey = key;
    const seq = ++renderSeq;
    let canvas = artCache.get(key) ?? null;
    if (!canvas) {
      try {
        if (snapshot.artwork || demoUrl) {
          const objectUrl = snapshot.artwork ? artworkObjectUrl(snapshot) : null;
          const src = objectUrl ?? demoUrl!;
          try {
            canvas = renderCmykArtwork(await loadImage(src), { cells: 34, cssSize: 72 });
          } finally {
            if (objectUrl) URL.revokeObjectURL(objectUrl);
          }
        } else {
          canvas = renderCmykNoArtworkPlate({ cells: 34, cssSize: 72 });
        }
        artCache.set(key, canvas);
      } catch {
        canvas = renderCmykNoArtworkPlate({ cells: 34, cssSize: 72 });
      }
    }
    if (destroyed || seq !== renderSeq || !canvas) return;
    const next = canvas.cloneNode(true) as HTMLCanvasElement;
    const copy = next.getContext('2d');
    copy?.drawImage(canvas, 0, 0);
    next.className = 'music-art-plate incoming';
    const old = [...art.children] as HTMLElement[];
    art.append(next);
    requestAnimationFrame(() => next.classList.add('settled'));
    const removeOld = () => old.forEach((el) => el.remove());
    if (reduced()) removeOld();
    else setTimeout(removeOld, 190);
  };

  const updateProgress = (): void => {
    if (!snapshot) return;
    const pos = positionNow(snapshot);
    const dur = snapshot.durationMs;
    progress.style.transform = pos !== null && dur ? `scaleX(${Math.max(0, Math.min(1, pos / dur)).toFixed(4)})` : 'scaleX(0)';
    time.textContent = pos !== null && dur ? `${fmtTime(pos)} / ${fmtTime(dur)}` : '';
  };

  const render = (): void => {
    if (!snapshot) {
      strip.hidden = true;
      textKey = '';
      artKey = '';
      return;
    }
    strip.hidden = false;
    strip.dataset.state = snapshot.status;
    const [previous, toggle, next] = buttons;
    if (previous) previous.disabled = !snapshot.capabilities.previous;
    if (toggle) {
      toggle.disabled = !snapshot.capabilities.toggle;
      toggle.textContent = snapshot.status === 'playing' ? 'pause' : 'play';
    }
    if (next) next.disabled = !snapshot.capabilities.next;
    renderText();
    void renderArt();
    updateProgress();
  };

  const poll = async (): Promise<void> => {
    if (polling || destroyed) return;
    polling = true;
    try {
      snapshot = await source.read().catch(() => null);
      render();
    } finally {
      polling = false;
    }
  };

  const control = async (command: NowPlayingTransportCommand): Promise<void> => {
    await source.control(command).catch(() => false);
    await poll();
  };

  const listeners = buttons.map((button) => {
    const command = button.dataset.command as NowPlayingTransportCommand;
    const listener = () => void control(command);
    button.addEventListener('click', listener);
    return { button, listener };
  });

  /* ------------------------------------------- position + collapsed state */
  // The strip lives on .music-host inside the wheel arena. Position and the
  // collapsed flag persist as fractions of the arena so they survive resizes.
  const LS_MUSIC = 'ov:music';
  interface MusicPos { fx: number; fy: number; collapsed: boolean }
  const readPos = (): Partial<MusicPos> => {
    try {
      return JSON.parse(localStorage.getItem(LS_MUSIC) ?? '{}') as Partial<MusicPos>;
    } catch {
      return {};
    }
  };
  const writePos = (): void => {
    try {
      const wrap = host.parentElement;
      if (!wrap) return;
      const b = wrap.getBoundingClientRect();
      const r = host.getBoundingClientRect();
      localStorage.setItem(
        LS_MUSIC,
        JSON.stringify({ fx: r.left / Math.max(1, b.width), fy: r.top / Math.max(1, b.height), collapsed: strip.dataset.collapsed === '1' }),
      );
    } catch {
      /* storage unavailable */
    }
  };
  const applyPos = (p: Partial<MusicPos>): void => {
    if (typeof p.fx !== 'number' || typeof p.fy !== 'number') return;
    const wrap = host.parentElement;
    if (!wrap) return;
    const b = wrap.getBoundingClientRect();
    host.style.transform = 'none';
    host.style.left = `${Math.round(p.fx * b.width)}px`;
    host.style.top = `${Math.round(p.fy * b.height)}px`;
    host.style.bottom = 'auto';
  };
  const setCollapsed = (v: boolean): void => {
    strip.dataset.collapsed = v ? '1' : '0';
    collapseBtn.textContent = v ? '+' : '–';
    collapseBtn.setAttribute('aria-expanded', v ? 'false' : 'true');
    writePos();
  };
  const saved = readPos();
  if (saved.collapsed !== undefined) strip.dataset.collapsed = saved.collapsed ? '1' : '0';
  collapseBtn.textContent = strip.dataset.collapsed === '1' ? '+' : '–';
  // Position applies once fonts/layout settle; the strip is hidden until the
  // first snapshot so a deferred apply is fine.
  requestAnimationFrame(() => applyPos(saved));

  const onGripDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    const wrap = host.parentElement;
    if (!wrap) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    strip.dataset.dragging = '1';
    const b = wrap.getBoundingClientRect();
    const r = host.getBoundingClientRect();
    const ox = e.clientX - r.left;
    const oy = e.clientY - r.top;
    host.style.transform = 'none';
    host.style.bottom = 'auto';
    const move = (ev: PointerEvent): void => {
      const x = Math.min(Math.max(0, ev.clientX - b.left - ox), Math.max(0, b.width - r.width));
      const y = Math.min(Math.max(0, ev.clientY - b.top - oy), Math.max(0, b.height - r.height));
      host.style.left = `${Math.round(x)}px`;
      host.style.top = `${Math.round(y)}px`;
    };
    const up = (): void => {
      strip.dataset.dragging = '0';
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      writePos();
    };
    // Window-level listeners: the host sits under pointer-events:none parents
    // where pointer capture retargeting doesn't reach reliably.
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  grip.addEventListener('pointerdown', onGripDown);
  const onCollapseClick = (): void => setCollapsed(strip.dataset.collapsed !== '1');
  collapseBtn.addEventListener('click', onCollapseClick);
  const pollTimer = setInterval(() => void poll(), POLL_MS);
  const progressTimer = setInterval(updateProgress, PROGRESS_MS);
  const fontsRefresh = () => {
    textKey = '';
    renderText();
  };
  void document.fonts?.ready.then(fontsRefresh).catch(() => undefined);
  void poll();

  return {
    destroy() {
      destroyed = true;
      clearInterval(pollTimer);
      clearInterval(progressTimer);
      for (const { button, listener } of listeners) button.removeEventListener('click', listener);
      grip.removeEventListener('pointerdown', onGripDown);
      collapseBtn.removeEventListener('click', onCollapseClick);
      host.replaceChildren();
    },
  };
}
