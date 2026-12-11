import { bayer4Threshold, DotBatch } from './dither';
import { hexToRgb, rgba } from './palette';

export interface TextSprite {
  canvas: HTMLCanvasElement;
  /** Logical (CSS px) size. */
  w: number;
  h: number;
}

export interface ShapeSprite {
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
const MAX_SHAPE_SPRITES = 384;

/**
 * Offscreen sprite cache. Shape and text sprites are rendered once per
 * (key, scale) and blitted every frame, so the animation loop never rasterises text
 * or reconstructs halftone plates.
 */
export class SpriteCache {
  private scale = 1;
  private shapes = new Map<string, HTMLCanvasElement>();
  private shapeSizes = new Map<string, { w: number; h: number }>();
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
    this.shapeSizes.clear();
    this.texts.clear();
  }

  private hitShape(key: string): HTMLCanvasElement | null {
    const hit = this.shapes.get(key);
    if (!hit) return null;
    this.shapes.delete(key);
    this.shapes.set(key, hit);
    return hit;
  }

  private storeShape(key: string, canvas: HTMLCanvasElement, w: number, h: number): ShapeSprite {
    this.shapes.set(key, canvas);
    this.shapeSizes.set(key, { w, h });
    if (this.shapes.size > MAX_SHAPE_SPRITES) {
      const oldest = this.shapes.keys().next().value;
      if (oldest !== undefined) {
        this.shapes.delete(oldest);
        this.shapeSizes.delete(oldest);
      }
    }
    return { canvas, w, h };
  }

  private shape(key: string): ShapeSprite | null {
    const canvas = this.hitShape(key);
    const size = this.shapeSizes.get(key);
    return canvas && size ? { canvas, w: size.w, h: size.h } : null;
  }

  /** A crisp ring sprite, reserved for the flat hot-orange stall alarm. */
  ring(hex: string, size: number, thickness: number): HTMLCanvasElement {
    const key = `ring|${hex}|${size}|${thickness}`;
    const hit = this.hitShape(key);
    if (hit) return hit;
    const px = Math.max(8, Math.round(size * this.scale));
    const c = document.createElement('canvas');
    c.width = c.height = px;
    const g = c.getContext('2d')!;
    const rgb = hexToRgb(hex);
    const t = Math.max(1, thickness * this.scale);
    g.strokeStyle = rgba(rgb, 0.95);
    g.lineWidth = t;
    g.beginPath();
    g.arc(px / 2, px / 2, Math.max(1, px / 2 - t), 0, Math.PI * 2);
    g.stroke();
    this.storeShape(key, c, size, size);
    return c;
  }

  /**
   * A halftone disc whose interior density is data. Density is continuous at the
   * model layer and quantised to the 16 Bayer levels inherent in the print pattern;
   * every level is cached, so state tweens cost one sprite blit per frame.
   */
  halftoneDisc(radius: number, density: number, hex: string, detail?: { label?: string; labelFont?: string; scanPhase?: number; scanWaiting?: boolean }): ShapeSprite {
    const qr = Math.max(2, Math.round(radius * 2) / 2);
    const level = Math.max(0, Math.min(16, Math.round(density * 16)));
    const key = `disc|${hex}|${qr}|${level}|${detail?.label ?? ''}|${detail?.labelFont ?? ''}`;
    const hit = this.shape(key);
    if (hit) return hit;

    const pad = 3;
    const logical = Math.max(4, Math.ceil((qr + pad) * 2));
    const c = document.createElement('canvas');
    c.width = Math.max(2, Math.ceil(logical * this.scale));
    c.height = c.width;
    const g = c.getContext('2d')!;
    g.scale(this.scale, this.scale);
    const center = logical / 2;
    const cell = Math.max(2.0, Math.min(3.1, qr * 0.13));
    const dot = Math.max(1.25, Math.min(1.75, cell * 0.52));
    const batch = new DotBatch(this.scale);
    const extent = Math.ceil((qr + cell) / cell);
    const d = level / 16;
    for (let gy = -extent; gy <= extent; gy++) {
      for (let gx = -extent; gx <= extent; gx++) {
        const x = gx * cell;
        const y = gy * cell;
        const dist = Math.hypot(x, y);
        if (dist > qr) continue;
        const edge = qr - dist;
        let intensity = d;
        // A dotted rim keeps even a sparse dormant node legible as a circle while
        // the interior carries the density signal.
        if (edge < cell * 0.72) intensity = Math.max(intensity, Math.min(0.68, 0.1 + d * 0.58));
        if (intensity >= bayer4Threshold(gx, gy)) batch.dot(center + x, center + y, dot);
      }
    }
    const rgb = hexToRgb(hex);
    g.fillStyle = rgba(rgb, 1);
    batch.fill(g);
    if (detail?.label) {
      const label = this.text(detail.label, { font: detail.labelFont ?? '650 10px sans-serif', color: '#ffffff', align: 'center' });
      const plateW = label.w + 4;
      const plateH = label.h + 2;
      g.fillStyle = '#0e0f10';
      g.beginPath();
      g.roundRect(center - plateW / 2, center - plateH / 2, plateW, plateH, 2);
      g.fill();
      g.drawImage(label.canvas, center - label.w / 2, center - label.h / 2, label.w, label.h);
    }
    return this.storeShape(key, c, logical, logical);
  }

  /** The hub recess as a static print plate: sparse centre, dense dotted rim. */
  halftoneHub(radius: number, hex: string): ShapeSprite {
    const qr = Math.max(8, Math.round(radius * 2) / 2);
    const key = `hub|${hex}|${qr}`;
    const hit = this.shape(key);
    if (hit) return hit;

    const pad = 4;
    const logical = Math.ceil((qr + pad) * 2);
    const c = document.createElement('canvas');
    c.width = Math.max(2, Math.ceil(logical * this.scale));
    c.height = c.width;
    const g = c.getContext('2d')!;
    g.scale(this.scale, this.scale);
    const center = logical / 2;
    const cell = Math.max(3.1, Math.min(4.8, qr / 15));
    const dot = Math.max(1.35, Math.min(1.9, cell * 0.42));
    const batch = new DotBatch(this.scale);
    const extent = Math.ceil((qr + cell) / cell);
    for (let gy = -extent; gy <= extent; gy++) {
      for (let gx = -extent; gx <= extent; gx++) {
        const x = gx * cell;
        const y = gy * cell;
        const dist = Math.hypot(x, y);
        if (dist > qr) continue;
        const q = dist / qr;
        let intensity = 0.035 + 0.16 * q * q;
        if (q > 0.78) intensity += 0.24;
        if (q > 0.92) intensity += 0.26;
        if (intensity >= bayer4Threshold(gx, gy)) batch.dot(center + x, center + y, dot);
      }
    }
    batch.arc(center, center, Math.max(1, qr - 1.5), 0, Math.PI * 2, { spacing: 4.4, size: 1.75, closed: true });
    batch.arc(center, center, Math.max(1, qr - 6), 0, Math.PI * 2, { spacing: 5.8, size: 1.35, closed: true });
    const rgb = hexToRgb(hex);
    g.fillStyle = rgba(rgb, 1);
    batch.fill(g);
    return this.storeShape(key, c, logical, logical);
  }

  /** A cached scanline row clipped to a node disc; phase is quantised before lookup. */
  scanlineDisc(radius: number, phase: number, waiting: boolean): ShapeSprite {
    const qr = Math.max(5, Math.round(radius * 2) / 2);
    const qp = Math.max(0, Math.min(11, Math.round(phase * 11)));
    const key = 'scan|' + qr + '|' + qp + '|' + (waiting ? 'w' : 'a');
    const hit = this.shape(key);
    if (hit) return hit;
    const pad = 3;
    const logical = Math.max(4, Math.ceil((qr + pad) * 2));
    const c = document.createElement('canvas');
    c.width = Math.max(2, Math.ceil(logical * this.scale));
    c.height = c.width;
    const g = c.getContext('2d')!;
    g.scale(this.scale, this.scale);
    const center = logical / 2;
    const k = qp / 11;
    const sy = center - qr + qr * 2 * k;
    const half = Math.sqrt(Math.max(0, qr * qr - (sy - center) * (sy - center)));
    const batch = new DotBatch(this.scale);
    if (half > 2) batch.line(center - half, sy, center + half, sy, { spacing: waiting ? 3.1 : 2.35, size: waiting ? 1.45 : 1.75 });
    const rgb = hexToRgb('#ffffff');
    g.fillStyle = rgba(rgb, 1);
    batch.fill(g);
    return this.storeShape(key, c, logical, logical);
  }

  /** A dotted human bust inside a dotted rim, cached as one print plate. */
  halftonePerson(radius: number, hex: string): ShapeSprite {
    const qr = Math.max(6, Math.round(radius * 2) / 2);
    const key = 'person|' + hex + '|' + qr;
    const hit = this.shape(key);
    if (hit) return hit;
    const pad = 3;
    const logical = Math.ceil((qr + pad) * 2);
    const c = document.createElement('canvas');
    c.width = Math.max(2, Math.ceil(logical * this.scale));
    c.height = c.width;
    const g = c.getContext('2d')!;
    g.scale(this.scale, this.scale);
    const center = logical / 2;
    const batch = new DotBatch(this.scale);
    batch.arc(center, center, qr - 1.2, 0, Math.PI * 2, { spacing: 2.7, size: 1.35, closed: true });
    const unit = Math.max(1.35, qr / 6.2);
    const dot = Math.max(1.25, unit * 0.62);
    // The bust is a five-by-six dot-matrix glyph rather than an abstract filled
    // disc: head, neck, shoulders, and torso remain readable down to 14 px.
    const glyph = [
      '..#..',
      '.###.',
      '..#..',
      '.###.',
      '#####',
      '#...#',
    ];
    const x0 = center - unit * 2;
    const y0 = center - unit * 2.45;
    for (let yy = 0; yy < glyph.length; yy++) {
      for (let xx = 0; xx < glyph[yy]!.length; xx++) {
        if (glyph[yy]![xx] === '#') batch.dot(x0 + xx * unit, y0 + yy * unit, dot);
      }
    }
    const rgb = hexToRgb(hex);
    g.fillStyle = rgba(rgb, 1);
    batch.fill(g);
    return this.storeShape(key, c, logical, logical);
  }

  /** The Orca fin and wave rasterised once, then printed as a halftone plate. */
  halftoneFin(width: number, hex: string): ShapeSprite {
    const qw = Math.max(16, Math.round(width * 2) / 2);
    const key = `fin|${hex}|${qw}`;
    const hit = this.shape(key);
    if (hit) return hit;

    const finScale = qw / 32;
    const logicalW = Math.ceil(qw + 3);
    const logicalH = Math.ceil(25 * finScale + 3);
    const src = document.createElement('canvas');
    src.width = Math.max(2, Math.ceil(logicalW * this.scale));
    src.height = Math.max(2, Math.ceil(logicalH * this.scale));
    const sg = src.getContext('2d', { willReadFrequently: true })!;
    sg.scale(this.scale, this.scale);
    sg.translate(1.5, 1);
    sg.scale(finScale, finScale);
    sg.fillStyle = '#fff';
    sg.strokeStyle = '#fff';
    sg.fill(new Path2D('M3 20 C 9 18, 14 10, 17.6 2.6 C 18.8 10, 22.4 16, 29 20 Z'));
    sg.lineWidth = 1.35 / finScale;
    sg.lineCap = 'round';
    sg.beginPath();
    sg.moveTo(1, 22.4);
    sg.quadraticCurveTo(8, 20, 16, 22.4);
    sg.quadraticCurveTo(24, 24.8, 31, 22.4);
    sg.stroke();

    const pixels = sg.getImageData(0, 0, src.width, src.height).data;
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const g = c.getContext('2d')!;
    g.scale(this.scale, this.scale);
    const cell = Math.max(1.9, Math.min(2.8, qw / 13));
    const dot = Math.max(1.35, Math.min(1.9, cell * 0.58));
    const batch = new DotBatch(this.scale);
    let gy = 0;
    for (let y = cell / 2; y < logicalH; y += cell, gy++) {
      let gx = 0;
      for (let x = cell / 2; x < logicalW; x += cell, gx++) {
        const sx = Math.max(0, Math.min(src.width - 1, Math.round(x * this.scale)));
        const sy = Math.max(0, Math.min(src.height - 1, Math.round(y * this.scale)));
        let alpha = pixels[(sy * src.width + sx) * 4 + 3]! / 255;
        // Sample one backing-pixel neighbourhood so the thin wave survives as dots.
        const sx1 = Math.max(0, Math.min(src.width - 1, sx + 1));
        const sy1 = Math.max(0, Math.min(src.height - 1, sy + 1));
        alpha = Math.max(alpha, pixels[(sy1 * src.width + sx1) * 4 + 3]! / 255);
        if (alpha > 0.08 && alpha + 0.18 >= bayer4Threshold(gx, gy)) batch.dot(x, y, dot);
      }
    }
    const rgb = hexToRgb(hex);
    g.fillStyle = rgba(rgb, 1);
    batch.fill(g);
    return this.storeShape(key, c, logicalW, logicalH);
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
