import { hexToRgb, rgba } from './palette';

export interface TextSprite {
  canvas: HTMLCanvasElement;
  /** Logical (CSS px) size. */
  w: number;
  h: number;
}

export interface TextStyle {
  font: string;
  color: string;
  /** Text shadow for legibility over busy backgrounds. */
  halo?: boolean;
  maxWidth?: number;
  align?: 'left' | 'center' | 'right';
  lineHeight?: number;
  maxLines?: number;
}

const MAX_TEXT_SPRITES = 480;

/**
 * Offscreen sprite cache. Glow sprites and text sprites are rendered once per
 * (key, scale) and blitted every frame, so the animation loop never rasterises text
 * or gradients.
 */
export class SpriteCache {
  private scale = 1;
  private glows = new Map<string, HTMLCanvasElement>();
  private texts = new Map<string, TextSprite>();
  private measureCtx: CanvasRenderingContext2D;

  constructor() {
    const c = document.createElement('canvas');
    this.measureCtx = c.getContext('2d')!;
  }

  setScale(scale: number): void {
    const s = Math.max(0.5, Math.round(scale * 100) / 100);
    if (s === this.scale) return;
    this.scale = s;
    this.flush();
  }

  flush(): void {
    this.glows.clear();
    this.texts.clear();
  }

  /** Soft radial glow of the given colour, `size` logical px across. */
  glow(hex: string, size: number): HTMLCanvasElement {
    const key = `${hex}|${size}`;
    let c = this.glows.get(key);
    if (c) return c;
    const px = Math.max(8, Math.round(size * this.scale));
    c = document.createElement('canvas');
    c.width = c.height = px;
    const g = c.getContext('2d')!;
    const rgb = hexToRgb(hex);
    const grad = g.createRadialGradient(px / 2, px / 2, 0, px / 2, px / 2, px / 2);
    grad.addColorStop(0, rgba(rgb, 0.95));
    grad.addColorStop(0.18, rgba(rgb, 0.55));
    grad.addColorStop(0.45, rgba(rgb, 0.18));
    grad.addColorStop(0.75, rgba(rgb, 0.04));
    grad.addColorStop(1, rgba(rgb, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, px, px);
    this.glows.set(key, c);
    return c;
  }

  /** A crisp ring sprite (used for pulse waves), `size` logical px across. */
  ring(hex: string, size: number, thickness: number): HTMLCanvasElement {
    const key = `ring|${hex}|${size}|${thickness}`;
    let c = this.glows.get(key);
    if (c) return c;
    const px = Math.max(8, Math.round(size * this.scale));
    c = document.createElement('canvas');
    c.width = c.height = px;
    const g = c.getContext('2d')!;
    const rgb = hexToRgb(hex);
    const t = thickness * this.scale;
    const r = px / 2 - t * 1.5;
    const grad = g.createRadialGradient(px / 2, px / 2, Math.max(0, r - t * 1.5), px / 2, px / 2, r + t * 1.5);
    grad.addColorStop(0, rgba(rgb, 0));
    grad.addColorStop(0.5, rgba(rgb, 0.95));
    grad.addColorStop(1, rgba(rgb, 0));
    g.fillStyle = grad;
    g.fillRect(0, 0, px, px);
    this.glows.set(key, c);
    return c;
  }

  text(text: string, style: TextStyle): TextSprite {
    const key = `${style.font}|${style.color}|${style.halo ? 1 : 0}|${style.maxWidth ?? 0}|${style.align ?? 'l'}|${style.maxLines ?? 1}|${text}`;
    const hit = this.texts.get(key);
    if (hit) {
      this.texts.delete(key);
      this.texts.set(key, hit);
      return hit;
    }
    const sprite = this.renderText(text, style);
    this.texts.set(key, sprite);
    if (this.texts.size > MAX_TEXT_SPRITES) {
      const oldest = this.texts.keys().next().value;
      if (oldest !== undefined) this.texts.delete(oldest);
    }
    return sprite;
  }

  private wrap(text: string, font: string, maxWidth: number, maxLines: number): string[] {
    const m = this.measureCtx;
    m.font = font;
    if (maxWidth <= 0 || m.measureText(text).width <= maxWidth) return [text];
    const words = text.split(/\s+/);
    const lines: string[] = [];
    let line = '';
    for (let i = 0; i < words.length; i++) {
      const word = words[i]!;
      const test = line ? `${line} ${word}` : word;
      if (m.measureText(test).width <= maxWidth || !line) {
        line = test;
      } else {
        lines.push(line);
        line = word;
        if (lines.length === maxLines - 1) {
          line = words.slice(i).join(' ');
          break;
        }
      }
    }
    lines.push(line);
    return lines.slice(0, maxLines).map((l, i, arr) => (i === arr.length - 1 ? this.ellipsize(l, font, maxWidth) : this.ellipsize(l, font, maxWidth)));
  }

  private ellipsize(text: string, font: string, maxWidth: number): string {
    const m = this.measureCtx;
    m.font = font;
    if (maxWidth <= 0 || m.measureText(text).width <= maxWidth) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (m.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    return `${text.slice(0, lo).trimEnd()}…`;
  }

  private renderText(text: string, style: TextStyle): TextSprite {
    const lines = this.wrap(text, style.font, style.maxWidth ?? 0, style.maxLines ?? 1);
    const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(style.font);
    const fontPx = sizeMatch ? Number(sizeMatch[1]) : 12;
    const lh = style.lineHeight ?? Math.round(fontPx * 1.22);
    const m = this.measureCtx;
    m.font = style.font;
    let w = 0;
    for (const l of lines) w = Math.max(w, m.measureText(l).width);
    const pad = style.halo ? 4 : 1;
    const cw = Math.ceil(w) + pad * 2;
    const ch = lh * lines.length + pad * 2;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(cw * this.scale));
    c.height = Math.max(1, Math.ceil(ch * this.scale));
    const g = c.getContext('2d')!;
    g.scale(this.scale, this.scale);
    g.font = style.font;
    g.textBaseline = 'middle';
    g.textAlign = style.align ?? 'left';
    const x = style.align === 'center' ? cw / 2 : style.align === 'right' ? cw - pad : pad;
    for (let i = 0; i < lines.length; i++) {
      const y = pad + lh * i + lh / 2 + 0.5;
      if (style.halo) {
        g.lineJoin = 'round';
        g.lineWidth = 3.2;
        g.strokeStyle = 'rgba(3,7,13,0.92)';
        g.strokeText(lines[i]!, x, y);
      }
      g.fillStyle = style.color;
      g.fillText(lines[i]!, x, y);
    }
    return { canvas: c, w: cw, h: ch };
  }
}
