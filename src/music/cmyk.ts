/**
 * Process-color halftone: album artwork printed as four rotated ink screens —
 * the CMYK rosette of offset print. DESIGN.md grants this one exception to the
 * monochrome rule: album art may carry process color because it is content
 * imagery, not signal.
 *
 * The pipeline is deterministic: a cell grid of per-channel coverage, painted
 * dot-by-dot at integer device pixels. Nothing random, nothing animated.
 */

export interface CmykPlates {
  cells: number;
  /** Ink coverage 0..1 per cell, row-major. */
  c: Float32Array;
  m: Float32Array;
  y: Float32Array;
  k: Float32Array;
}

export interface CmykRenderOptions {
  /** Screen ruling: halftone cells across the image. */
  cells?: number;
  cssSize?: number;
  paper?: string;
}

/** Conventional offset screen angles, degrees. */
const SCREEN_ANGLES = { c: 15, m: 75, y: 0, k: 45 } as const;

/** Process ink colors on a warm paper ground (print, not chrome). */
const INKS = {
  c: [0, 163, 214],
  m: [228, 0, 122],
  y: [255, 200, 24],
  k: [30, 28, 26],
} as const;

const PAPER = '#ddd6c8';

/** Naive GCR-free separation: k = 1 - max(rgb); primaries share the remainder. */
export function rgbToCmyk(r: number, g: number, b: number): [number, number, number, number] {
  const rn = Math.max(0, Math.min(1, r / 255));
  const gn = Math.max(0, Math.min(1, g / 255));
  const bn = Math.max(0, Math.min(1, b / 255));
  const k = 1 - Math.max(rn, gn, bn);
  if (k >= 1) {
    return [0, 0, 0, 1];
  }
  const d = 1 - k;
  return [(1 - rn - k) / d, (1 - gn - k) / d, (1 - bn - k) / d, k];
}

/** Splits packed RGBA pixels into four coverage plates. Pure — testable. */
export function cmykPlatesFromRgba(rgba: Uint8Array | Uint8ClampedArray, cells: number): CmykPlates {
  const plates = {
    cells,
    c: new Float32Array(cells * cells),
    m: new Float32Array(cells * cells),
    y: new Float32Array(cells * cells),
    k: new Float32Array(cells * cells),
  };
  for (let i = 0; i < cells * cells; i++) {
    const [c, m, y, k] = rgbToCmyk(rgba[i * 4] ?? 0, rgba[i * 4 + 1] ?? 0, rgba[i * 4 + 2] ?? 0);
    plates.c[i] = c;
    plates.m[i] = m;
    plates.y[i] = y;
    plates.k[i] = k;
  }
  return plates;
}

function hexToRgb(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

/**
 * Is device pixel (x, y) inside the halftone dot for a channel whose screen is
 * rotated by `angle` radians? The screen cell that contains the rotated pixel
 * carries the coverage sampled at its centre (un-rotated back to image space);
 * the dot is a disc whose area equals coverage·cell².
 */
export function screenHit(x: number, y: number, cellPx: number, angle: number, coverage: Float32Array, cells: number, sizePx: number): boolean {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const u = x * cos + y * sin;
  const v = -x * sin + y * cos;
  const iu = Math.floor(u / cellPx);
  const iv = Math.floor(v / cellPx);
  const cu = (iu + 0.5) * cellPx;
  const cv = (iv + 0.5) * cellPx;
  const ox = cu * cos - cv * sin;
  const oy = cu * sin + cv * cos;
  const sx = Math.max(0, Math.min(cells - 1, Math.floor((ox / sizePx) * cells)));
  const sy = Math.max(0, Math.min(cells - 1, Math.floor((oy / sizePx) * cells)));
  const amount = coverage[sy * cells + sx] ?? 0;
  if (amount <= 0) {
    return false;
  }
  const radius = cellPx * Math.sqrt(amount / Math.PI);
  const du = u - cu;
  const dv = v - cv;
  return du * du + dv * dv < radius * radius;
}

/** Prints the four separations onto a paper ground at integer device pixels. */
export function paintCmykPlate(target: HTMLCanvasElement, plates: CmykPlates, cssSize: number, paper = PAPER): void {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const sizePx = Math.max(1, Math.round(cssSize * dpr));
  target.width = sizePx;
  target.height = sizePx;
  target.style.width = `${cssSize}px`;
  target.style.height = `${cssSize}px`;
  const ctx = target.getContext('2d');
  if (!ctx) {
    return;
  }
  ctx.imageSmoothingEnabled = false;
  const cellPx = sizePx / plates.cells;
  const base = hexToRgb(paper);
  const channels: ReadonlyArray<readonly [Float32Array, readonly number[], number]> = [
    [plates.c, INKS.c, (SCREEN_ANGLES.c * Math.PI) / 180],
    [plates.m, INKS.m, (SCREEN_ANGLES.m * Math.PI) / 180],
    [plates.y, INKS.y, (SCREEN_ANGLES.y * Math.PI) / 180],
    [plates.k, INKS.k, (SCREEN_ANGLES.k * Math.PI) / 180],
  ];
  const image = ctx.createImageData(sizePx, sizePx);
  const data = image.data;
  const hitInks: Array<readonly number[] | null> = [null, null, null, null];
  for (let py = 0; py < sizePx; py++) {
    for (let px = 0; px < sizePx; px++) {
      let r = base[0];
      let g = base[1];
      let b = base[2];
      let any = false;
      for (let i = 0; i < channels.length; i++) {
        const [coverage, ink, angle] = channels[i]!;
        hitInks[i] = screenHit(px + 0.5, py + 0.5, cellPx, angle, coverage, plates.cells, sizePx) ? ink : null;
        any = any || hitInks[i] !== null;
      }
      if (any) {
        for (const ink of hitInks) {
          if (!ink) {
            continue;
          }
          r = (r * ink[0]!) / 255;
          g = (g * ink[1]!) / 255;
          b = (b * ink[2]!) / 255;
        }
      }
      const offset = (py * sizePx + px) * 4;
      data[offset] = Math.round(r);
      data[offset + 1] = Math.round(g);
      data[offset + 2] = Math.round(b);
      data[offset + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
}

function sampleRgba(image: HTMLImageElement, cells: number): Uint8ClampedArray {
  const sample = document.createElement('canvas');
  sample.width = cells;
  sample.height = cells;
  const ctx = sample.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return new Uint8ClampedArray(cells * cells * 4);
  }
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  const side = Math.max(1, Math.min(iw, ih));
  const sx = Math.max(0, (iw - side) / 2);
  const sy = Math.max(0, (ih - side) / 2);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, sx, sy, side, side, 0, 0, cells, cells);
  return ctx.getImageData(0, 0, cells, cells).data;
}

/** Downscales square-cropped artwork and prints it as a CMYK process plate. */
export function renderCmykArtwork(image: HTMLImageElement, options: CmykRenderOptions = {}): HTMLCanvasElement {
  const cells = options.cells ?? 30;
  const cssSize = options.cssSize ?? 72;
  const output = document.createElement('canvas');
  paintCmykPlate(output, cmykPlatesFromRgba(sampleRgba(image, cells), cells), cssSize, options.paper);
  return output;
}

/** The no-artwork state: a single K screen — print texture, not clipart. */
export function renderCmykNoArtworkPlate(options: CmykRenderOptions = {}): HTMLCanvasElement {
  const cells = options.cells ?? 30;
  const cssSize = options.cssSize ?? 72;
  const plates = {
    cells,
    c: new Float32Array(cells * cells),
    m: new Float32Array(cells * cells),
    y: new Float32Array(cells * cells),
    k: new Float32Array(cells * cells),
  };
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const dx = x - cells / 2 + 0.5;
      const dy = y - cells / 2 + 0.5;
      const r = Math.hypot(dx, dy) / (cells / 2);
      const wave = 0.5 + 0.5 * Math.sin(r * 15 - Math.atan2(dy, dx) * 2);
      const ring = Math.max(0, 1 - Math.abs(r - 0.58) * 5);
      plates.k[y * cells + x] = Math.max(0.04, Math.min(0.72, ring * 0.58 + wave * 0.08));
    }
  }
  const output = document.createElement('canvas');
  paintCmykPlate(output, plates, cssSize, options.paper);
  return output;
}
