/**
 * Orca Visualiser — embed edition entry.
 *
 * One bundle, two consumption paths:
 * - document mode: dist-embed/index.html loads this file with <link> css and a
 *   plain #app div — the instrument fills the page (the iframe path).
 * - widget mode: a host page loads this file as a classic script after a
 *   <div id="orca-vis"> (or [data-orca-vis]); the app mounts inside a shadow
 *   root so neither side's styles leak. Everything is sized from the mount
 *   box, never the window.
 *
 * The edition is locked to demo mode: the fixture bridge replays a scripted
 * 90-second run; there is no Tauri path, no live mode, no write path.
 */
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/martian-mono';
import '@fontsource/silkscreen/700.css';
import '../styles.css';
import './embed.css';
import { startApp, type App } from '../app';
import type { DemoMusicScene } from '../music/demo-source';

/** Colour-trial accent: a restrained blueprint-ink blue on packet streams. */
const TRIAL_ACCENT = '#7ba3c8';
const CSS_FILE = 'orca-visualiser-embed.css';
const FONTS_FILE = 'orca-visualiser-embed-fonts.css';
const JS_FILE = 'orca-visualiser-embed.js';

interface EmbedConfig {
  /** 'trial' enables the packet-stream accent; anything else is monochrome. */
  color?: string;
  /** Demo music scene: cycling (default), paused, no-art, long-title, none. */
  music?: string;
  /** Show the fps readout. */
  fps?: boolean;
}

declare global {
  interface Window {
    OrcaVisualiserConfig?: EmbedConfig;
    OrcaVisualiserEmbed?: {
      version: string;
      mounts: number;
      fps(): unknown;
      destroy(): void;
    };
  }
}

function scriptBase(): string {
  const cur = document.currentScript;
  if (cur instanceof HTMLScriptElement && cur.src) return new URL('.', cur.src).href;
  const own = [...document.querySelectorAll('script[src]')].find((s) => (s as HTMLScriptElement).src.includes(JS_FILE));
  if (own) return new URL('.', (own as HTMLScriptElement).src).href;
  return new URL('.', document.baseURI).href;
}

function configFor(host: HTMLElement | null): EmbedConfig {
  const base = window.OrcaVisualiserConfig ?? {};
  if (!host) return base;
  const d = host.dataset;
  return {
    color: d.color ?? base.color,
    music: d.music ?? base.music,
    fps: d.fps !== undefined ? d.fps !== '0' && d.fps !== 'false' : base.fps,
  };
}

function musicScene(cfg: EmbedConfig): DemoMusicScene {
  const m = cfg.music ?? 'cycling';
  return m === 'paused' || m === 'no-art' || m === 'long-title' || m === 'none' ? m : 'cycling';
}

function accent(cfg: EmbedConfig): string | undefined {
  return cfg.color === 'trial' ? TRIAL_ACCENT : undefined;
}

/**
 * The instrument draws canvas text with its own faces; canvas font resolution
 * reads the document's FontFaceSet, which a shadow tree's scoped @font-face
 * rules do not reach. The build emits orca-visualiser-embed-fonts.css — the
 * @font-face blocks only — so the widget can hang them on the host page's
 * <head>: font-face declarations style nothing and therefore cannot leak.
 */
function registerDocumentFonts(base: string): () => void {
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL(FONTS_FILE, base).href;
  link.dataset.orcaVis = 'fonts';
  document.head.append(link);
  return () => link.remove();
}

const apps: App[] = [];
const cleanups: (() => void)[] = [];

function mountWidget(host: HTMLElement, cfg: EmbedConfig, base: string): void {
  const shadow = host.attachShadow({ mode: 'open' });
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL(CSS_FILE, base).href;
  const mount = document.createElement('div');
  mount.className = 'ov-app';
  mount.style.fontSize = '16px';
  shadow.append(link, mount);

  const boot = (): void => {
    apps.push(
      startApp(mount, 'demo', undefined, undefined, {
        embed: true,
        viewport: () => ({ width: mount.clientWidth || host.clientWidth, height: mount.clientHeight || host.clientHeight }),
        fontSizeHost: mount,
        musicScene: musicScene(cfg),
        accent: accent(cfg),
        fps: cfg.fps,
      }),
    );
  };
  // Wait for the stylesheet so the first paint is already instrument-correct;
  // onload never fires for a missing file, so errors boot unstyled rather
  // than never booting.
  let booted = false;
  const go = (): void => {
    if (booted) return;
    booted = true;
    boot();
  };
  link.addEventListener('load', go, { once: true });
  link.addEventListener('error', go, { once: true });
  setTimeout(go, 3000);
  cleanups.push(registerDocumentFonts(base));
}

function mountDocument(app: HTMLElement, cfg: EmbedConfig): void {
  const params = new URLSearchParams(window.location.search);
  const sceneParam = params.get('demo-music');
  const cfgResolved: EmbedConfig = {
    color: params.get('color') ?? cfg.color,
    music: sceneParam ?? cfg.music ?? 'cycling',
    fps: params.get('fps') === '1' || cfg.fps === true,
  };
  apps.push(
    startApp(app, 'demo', undefined, undefined, {
      embed: true,
      musicScene: musicScene(cfgResolved),
      accent: accent(cfgResolved),
      fps: cfgResolved.fps,
    }),
  );
}

function boot(): void {
  const base = scriptBase();
  const hosts = [...document.querySelectorAll<HTMLElement>('#orca-vis, [data-orca-vis]')];
  const appEl = document.querySelector<HTMLElement>('#app');
  let attempted = 0;
  if (hosts.length > 0) {
    for (const host of hosts) (attempted++, mountWidget(host, configFor(host), base));
  } else if (appEl) {
    attempted++;
    mountDocument(appEl, configFor(null));
  } else if (document.currentScript instanceof HTMLScriptElement) {
    // Bare <script src> with no mount — insert one where the tag sits.
    const host = document.createElement('div');
    host.dataset.orcaVis = '';
    document.currentScript.after(host);
    attempted++;
    mountWidget(host, configFor(host), base);
  }
  if (attempted > 0) {
    window.OrcaVisualiserEmbed = {
      version: '0.9.0',
      get mounts() {
        return apps.length;
      },
      fps: () => apps[0]?.fpsStats() ?? null,
      destroy() {
        for (const app of apps.splice(0)) app.destroy();
        for (const fn of cleanups.splice(0)) fn();
      },
    };
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
