import { createTauriBridge } from '../collector/bridge-tauri';
import type { NowPlayingSnapshot, NowPlayingTransportCommand } from '../shared/contract';
import { DemoNowPlayingSource, parseDemoMusicScene } from './demo-source';

export interface NowPlayingSource {
  read(): Promise<NowPlayingSnapshot | null>;
  control(command: NowPlayingTransportCommand): Promise<boolean>;
}

class TauriNowPlayingSource implements NowPlayingSource {
  private readonly bridge = createTauriBridge();

  async read(): Promise<NowPlayingSnapshot | null> {
    return this.bridge.nowPlaying ? this.bridge.nowPlaying() : null;
  }

  async control(command: NowPlayingTransportCommand): Promise<boolean> {
    return this.bridge.controlNowPlaying ? this.bridge.controlNowPlaying(command) : false;
  }
}

function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * The real source is the OS media session layer. ?demo-music deliberately
 * overrides it for fixture review; without that query browser demo mode has no
 * fabricated music either, so absence of the strip remains reviewable.
 */
export function createNowPlayingSource(): NowPlayingSource | null {
  const scene = parseDemoMusicScene(new URLSearchParams(window.location.search).get('demo-music'));
  if (scene) return new DemoNowPlayingSource(scene);
  if (inTauri()) return new TauriNowPlayingSource();
  return null;
}
