import type { NowPlayingSnapshot, NowPlayingTransportCommand } from '../shared/contract';
import hendrixCoverUrl from '../demo/assets/covers/are-you-experienced.jpg';
import kingGizzardCoverUrl from '../demo/assets/covers/polygondwanaland.jpg';

export interface DemoNowPlayingSnapshot extends NowPlayingSnapshot {
  demoArtworkUrl?: string;
}

interface DemoTrack {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationMs: number;
  artworkUrl?: string;
}

/**
 * Fixture covers are public-domain album artwork hosted by Wikimedia Commons:
 * Are You Experienced (PD-US-no notice) and Polygondwanaland (released into the
 * public domain by King Gizzard & the Lizard Wizard). They are bundled assets;
 * demo mode never performs a network lookup for artwork.
 */
const TRACKS: DemoTrack[] = [
  { id: 'purple-haze', title: 'Purple Haze', artist: 'The Jimi Hendrix Experience', album: 'Are You Experienced', durationMs: 170_000, artworkUrl: hendrixCoverUrl },
  { id: 'crumbling-castle', title: 'Crumbling Castle', artist: 'King Gizzard & the Lizard Wizard', album: 'Polygondwanaland', durationMs: 645_000, artworkUrl: kingGizzardCoverUrl },
];

const NO_ART_TRACK: DemoTrack = { id: 'plate-test', title: 'Unlabeled acetate', artist: 'Anonymous presser', album: 'No artwork fixture', durationMs: 214_000 };
const LONG_TRACK: DemoTrack = { id: 'long-title', title: 'A very long composition title that keeps moving across the small glass display', artist: 'The Orchestra of Extremely Long Names', album: 'Marquee test', durationMs: 321_000, artworkUrl: hendrixCoverUrl };

export type DemoMusicScene = 'cycling' | 'paused' | 'no-art' | 'long-title' | 'none';

export function parseDemoMusicScene(value: string | null): DemoMusicScene | null {
  if (value === null) return null;
  if (value === 'paused' || value === 'no-art' || value === 'long-title' || value === 'none') return value;
  return 'cycling';
}

/** Deterministic fixture-backed media session used only when ?demo-music is present. */
export class DemoNowPlayingSource {
  private index = 0;
  private status: 'playing' | 'paused' = 'playing';
  private positionMs = 18_000;
  private positionAtMs = Date.now();
  private readonly startAtMs = Date.now();

  constructor(private readonly scene: DemoMusicScene) {
    if (scene === 'paused') this.status = 'paused';
  }

  private track(): DemoTrack {
    if (this.scene === 'no-art') return NO_ART_TRACK;
    if (this.scene === 'long-title') return LONG_TRACK;
    if (this.scene === 'cycling') {
      const cycle = Math.floor((Date.now() - this.startAtMs) / 35_000);
      return TRACKS[(this.index + cycle + TRACKS.length) % TRACKS.length]!;
    }
    return TRACKS[(this.index + TRACKS.length) % TRACKS.length]!;
  }

  private advanceClock(): void {
    if (this.status !== 'playing') return;
    const now = Date.now();
    this.positionMs += now - this.positionAtMs;
    this.positionAtMs = now;
  }

  async read(): Promise<DemoNowPlayingSnapshot | null> {
    if (this.scene === 'none') return null;
    this.advanceClock();
    const track = this.track();
    const positionMs = this.positionMs % track.durationMs;
    return {
      status: this.status,
      title: track.title,
      artist: track.artist,
      album: track.album,
      player: 'fixture demo',
      sessionId: track.id,
      durationMs: track.durationMs,
      positionMs,
      positionUpdatedAtMs: Date.now(),
      playbackRate: this.status === 'playing' ? 1 : 0,
      artwork: null,
      demoArtworkUrl: track.artworkUrl,
      capabilities: { previous: true, toggle: true, next: true },
      updatedAtMs: Date.now(),
    };
  }

  async control(command: NowPlayingTransportCommand): Promise<boolean> {
    this.advanceClock();
    if (command === 'toggle') {
      this.status = this.status === 'playing' ? 'paused' : 'playing';
      this.positionAtMs = Date.now();
      return true;
    }
    this.index += command === 'next' ? 1 : -1;
    this.positionMs = 0;
    this.positionAtMs = Date.now();
    return true;
  }
}
