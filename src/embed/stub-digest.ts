import type { DigestCardOptions } from '../renderer/digest';

/**
 * Embed-edition stub: the return digest card is chrome of the standalone
 * instrument — an embedded widget has no away story to report. Aliased over
 * renderer/digest.ts by vite.embed.config.ts.
 */
export class DigestCard {
  constructor(_host: HTMLElement, _opts: DigestCardOptions) {}
  get visible(): boolean {
    return false;
  }
  show(): void {}
  dismiss(): void {}
  destroy(): void {}
}
