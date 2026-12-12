export const BAYER4: readonly (readonly number[])[] = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

export function densityLevel(value: number, max: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.max(0, Math.min(16, Math.round((value / max) * 16)));
}

export function bayer4Threshold(x: number, y: number): number {
  const gx = ((Math.floor(x) % 4) + 4) % 4;
  const gy = ((Math.floor(y) % 4) + 4) % 4;
  return (BAYER4[gy]![gx]! + 0.5) / 16;
}

/** Snaps a logical coordinate so its backing-store edge lands on an integer device pixel. */
export function snapDevice(value: number, scale: number): number {
  const s = Math.max(0.5, scale);
  return Math.round(value * s) / s;
}

/** A logical size whose backing-store size is an integer number of device pixels. */
export function deviceSize(value: number, scale: number, minimumPx = 1): number {
  const s = Math.max(0.5, scale);
  return Math.max(minimumPx, Math.round(value * s)) / s;
}

export interface DottedLineOptions {
  /** Centre-to-centre spacing in logical px. */
  spacing?: number;
  /** Dot width in logical px before device-pixel snapping. */
  size?: number;
  /** Include both endpoints for open lines/arcs. Full circles never duplicate the seam. */
  closed?: boolean;
}

/**
 * Batches device-aligned dots into one Path2D so a dotted arc or stream costs one
 * canvas fill instead of hundreds of tiny state changes. Coordinates are logical CSS
 * pixels; all rectangle positions and sizes are aligned in backing-store pixels.
 */
export class DotBatch {
  private path = new Path2D();
  private scale: number;
  private count = 0;

  constructor(scale: number) {
    this.scale = Math.max(0.5, scale);
  }

  get length(): number {
    return this.count;
  }

  dot(cx: number, cy: number, size = 1.6): void {
    const s = this.scale;
    const sizePx = Math.max(1, Math.round(size * s));
    const xPx = Math.round(cx * s - sizePx / 2);
    const yPx = Math.round(cy * s - sizePx / 2);
    const logical = sizePx / s;
    this.path.rect(xPx / s, yPx / s, logical, logical);
    this.count++;
  }

  line(x0: number, y0: number, x1: number, y1: number, options: DottedLineOptions = {}): void {
    const spacing = Math.max(1.2, options.spacing ?? 6);
    const size = options.size ?? 1.6;
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.hypot(dx, dy);
    if (!Number.isFinite(length) || length <= 0.01) {
      this.dot(x0, y0, size);
      return;
    }
    const count = Math.max(1, Math.floor(length / spacing) + (options.closed === false ? 1 : 1));
    for (let i = 0; i < count; i++) {
      const t = count === 1 ? 0 : i / (count - 1);
      this.dot(x0 + dx * t, y0 + dy * t, size);
    }
  }

  arc(cx: number, cy: number, radius: number, a0: number, a1: number, options: DottedLineOptions = {}): void {
    const spacing = Math.max(1.2, options.spacing ?? 6);
    const size = options.size ?? 1.6;
    const closed = options.closed ?? false;
    const sweep = a1 - a0;
    const length = Math.abs(sweep) * Math.max(0, radius);
    if (!Number.isFinite(length) || radius <= 0 || length <= 0.01) {
      this.dot(cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius, size);
      return;
    }
    if (closed) {
      const count = Math.max(4, Math.floor(length / spacing));
      for (let i = 0; i < count; i++) {
        const a = a0 + (i / count) * sweep;
        this.dot(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, size);
      }
      return;
    }
    const count = Math.max(2, Math.floor(length / spacing) + 1);
    for (let i = 0; i < count; i++) {
      const a = a0 + (i / (count - 1)) * sweep;
      this.dot(cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, size);
    }
  }

  fill(ctx: CanvasRenderingContext2D): void {
    if (this.count > 0) ctx.fill(this.path);
  }
}

/** Draws the onboarding halftone plate once, at integer backing pixels. */
export function drawOnboardingDither(canvas: HTMLCanvasElement): void {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const cssW = 260;
  const cssH = 150;
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const cell = 2 * dpr;
  const dot = Math.max(1, dpr);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#a3a29c';
  for (let y = 0; y < h; y += cell) {
    for (let x = 0; x < w; x += cell) {
      const nx = x / w;
      const ny = y / h;
      const ax = nx - 0.5;
      const by = 0.84 - 0.72 * Math.max(0, 1 - Math.abs(ax) * 3.1);
      let intensity = 0.025;
      if (ny < 0.84 && ny > by && nx > 0.2 && nx < 0.8) {
        intensity = 0.2 + 0.58 * (1 - ny);
      }
      const waveY = 0.84 + 0.025 * Math.sin(nx * Math.PI * 5);
      if (Math.abs(ny - waveY) < 0.018) intensity = Math.max(intensity, 0.48);
      if (ny > 0.9) intensity = Math.max(intensity, 0.08);
      const threshold = bayer4Threshold(x / cell, y / cell);
      if (intensity > threshold) {
        ctx.fillRect(x + Math.floor((cell - dot) / 2), y + Math.floor((cell - dot) / 2), dot, dot);
      }
    }
  }
}

/**
 * Rasterises Silkscreen — a real pixel typeface by Jason Kottke, licensed under
 * SIL OFL 1.1 and bundled through Fontsource — then quantises its raster into
 * device-aligned cells drawn as discrete dots with a one-pixel gap, like the
 * dot-matrix readout on a physical instrument. The letterforms come from the
 * font; this pass only removes antialiasing and prints the grid. At 24px sampled
 * 2×2, caps land on roughly an 8×12 dot field — fine enough that "PLANET TELEX"
 * stops reading as "PLANIT".
 */
export function dotMatrixTextSprite(text: string, color: string, pixel = 2): HTMLCanvasElement {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const fontPx = 24;
  const sample = 2;
  const font = `700 ${fontPx}px "Silkscreen", ui-monospace, monospace`;
  const measure = document.createElement('canvas').getContext('2d');
  const output = document.createElement('canvas');
  if (!measure) return output;
  measure.font = font;

  // Keep the font's own advance widths and bitmap phase. Splitting into
  // per-character draws loses that phase and turns a pixel face into broken type.
  const textW = Math.max(1, measure.measureText(text).width);
  const srcW = Math.ceil(textW) + 4;
  const srcH = fontPx + 2;
  const source = document.createElement('canvas');
  source.width = srcW;
  source.height = srcH;
  const sg = source.getContext('2d', { willReadFrequently: true });
  if (!sg) return output;
  sg.font = font;
  sg.textBaseline = 'top';
  sg.fillStyle = '#fff';
  sg.fillText(text, 2, 1);

  const pixels = sg.getImageData(0, 0, srcW, srcH).data;
  const cellsX = Math.ceil(srcW / sample);
  const cellsY = Math.ceil(srcH / sample);
  const cssW = cellsX * pixel;
  const cssH = cellsY * pixel;
  output.width = Math.max(1, Math.round(cssW * dpr));
  output.height = Math.max(1, Math.round(cssH * dpr));
  output.style.width = `${cssW}px`;
  output.style.height = `${cssH}px`;
  const og = output.getContext('2d');
  if (!og) return output;
  og.fillStyle = color;

  const cellX = output.width / cellsX;
  const cellY = output.height / cellsY;
  // A dot is the cell minus a one-device-pixel gap when the pitch affords it.
  const dotW = Math.max(1, Math.round(cellX) - (cellX >= 1.5 ? 1 : 0));
  const dotH = Math.max(1, Math.round(cellY) - (cellY >= 1.5 ? 1 : 0));
  for (let cy = 0; cy < cellsY; cy++) {
    for (let cx = 0; cx < cellsX; cx++) {
      let alpha = 0;
      let samples = 0;
      for (let yy = 0; yy < sample; yy++) {
        for (let xx = 0; xx < sample; xx++) {
          const sx = Math.min(srcW - 1, cx * sample + xx);
          const sy = Math.min(srcH - 1, cy * sample + yy);
          alpha += pixels[(sy * srcW + sx) * 4 + 3]!;
          samples++;
        }
      }
      if (alpha / (samples * 255) > 0.24) {
        const x0 = Math.round(cx * cellX + (cellX - dotW) / 2);
        const y0 = Math.round(cy * cellY + (cellY - dotH) / 2);
        og.fillRect(x0, y0, dotW, dotH);
      }
    }
  }
  return output;
}
