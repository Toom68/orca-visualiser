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
  /** Solid backing plate for legibility over the wheel. */
  plate?: boolean;
  plateColor?: string;
  plateBorder?: string;
  maxWidth?: number;
  align?: 'left' | 'center' | 'right';
  lineHeight?: number;
  maxLines?: number;
}

const MAX_TEXT_SPRITES = 480;

/**
 * Offscreen sprite cache. Shape and text sprites are rendered once per
 * (key, scale) and blitted every frame, so the animation loop never rasterises text.
 */
export class SpriteCache {
  private scale = 1;
  private shapes = new Map<string, HTMLCanvasElement>();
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
    this.shapes.clear();
    this.texts.clear();
  }

  /** A crisp ring sprite (used for pulse waves), `size` logical px across. */
  ring(hex: string, size: number, thickness: number): HTMLCanvasElement {
    const key = `ring|${hex}|${size}|${thickness}`;
    let c = this.shapes.get(key);
    if (c) return c;
    const px = Math.max(8, Math.round(size * this.scale));
    c = document.createElement('canvas');
    c.width = c.height = px;
    const g = c.getContext('2d')!;
    const rgb = hexToRgb(hex);
    const t = Math.max(1, thickness * this.scale);
    g.strokeStyle = rgba(rgb, 0.95);
    g.lineWidth = t;
    g.beginPath();
    g.arc(px / 2, px / 2, Math.max(1, px / 2 - t), 0, Math.PI * 2);
    g.stroke();
    this.shapes.set(key, c);
    return c;
  }

  text(text: string, style: TextStyle): TextSprite {
    const key = `${style.font}|${style.color}|${style.plate ? 1 : 0}|${style.plateColor ?? ''}|${style.plateBorder ?? ''}|${style.maxWidth ?? 0}|${style.align ?? 'l'}|${style.maxLines ?? 1}|${text}`;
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
    return lines.slice(0, maxLines).map((l) => this.ellipsize(l, font, maxWidth));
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
    const pad = style.plate ? 4 : 1;
    const cw = Math.ceil(w) + pad * 2;
    const ch = lh * lines.length + pad * 2;
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(cw * this.scale));
    c.height = Math.max(1, Math.ceil(ch * this.scale));
    const g = c.getContext('2d')!;
    g.scale(this.scale, this.scale);
    if (style.plate) {
      g.beginPath();
      g.roundRect(0.5, 0.5, cw - 1, ch - 1, 2);
      g.fillStyle = style.plateColor ?? 'rgba(14,15,16,0.85)';
      g.fill();
      if (style.plateBorder) {
        g.strokeStyle = style.plateBorder;
        g.lineWidth = 1;
        g.stroke();
      }
    }
    g.font = style.font;
    g.textBaseline = 'middle';
    g.textAlign = style.align ?? 'left';
    const x = style.align === 'center' ? cw / 2 : style.align === 'right' ? cw - pad : pad;
    for (let i = 0; i < lines.length; i++) {
      const y = pad + lh * i + lh / 2 + 0.5;
      g.fillStyle = style.color;
      g.fillText(lines[i]!, x, y);
    }
    return { canvas: c, w: cw, h: ch };
  }
}
