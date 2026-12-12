import type { Bridge } from '../shared/contract';

/**
 * Embed-edition stub: the bundle never reaches the Rust bridge — demo mode is
 * the only mode and it runs on the fixture bridge. Aliased over
 * collector/bridge-tauri.ts by vite.embed.config.ts so @tauri-apps/* never
 * enters the embed bundle. It returns null so any stray caller degrades
 * quietly rather than attempting an invoke outside Tauri.
 */
export function createTauriBridge(): Bridge {
  return null as unknown as Bridge;
}
