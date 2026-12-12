import { describe, expect, it } from 'vitest';
import { DemoNowPlayingSource, parseDemoMusicScene } from './demo-source';

describe('demo music source', () => {
  it('parses supported scenes', () => {
    expect(parseDemoMusicScene(null)).toBeNull();
    expect(parseDemoMusicScene('paused')).toBe('paused');
    expect(parseDemoMusicScene('no-art')).toBe('no-art');
    expect(parseDemoMusicScene('')).toBe('cycling');
  });

  it('has no session in the none scene', async () => {
    expect(await new DemoNowPlayingSource('none').read()).toBeNull();
  });

  it('toggles playback through the transport contract', async () => {
    const source = new DemoNowPlayingSource('paused');
    expect((await source.read())?.status).toBe('paused');
    await source.control('toggle');
    expect((await source.read())?.status).toBe('playing');
  });

  it('cycles tracks without network artwork URLs', async () => {
    const source = new DemoNowPlayingSource('cycling');
    const first = (await source.read())!;
    await source.control('next');
    const second = (await source.read())!;
    expect(second.title).not.toBe(first.title);
    expect((second as { demoArtworkUrl?: string }).demoArtworkUrl).not.toMatch(/^https?:/);
  });
});
