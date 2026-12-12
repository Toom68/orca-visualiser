import { bayer4Threshold } from '../renderer/dither';

export interface DitherRenderOptions {
  cells?: number;
  levels?: 2 | 4;
  cssSize?: number;
  ink?: string;
  paper?: string;
}

const INK = '#e6e4df';
const PAPER = '#141517';

/**
 * Quantises luminance samples with a 4×4 ordered Bayer matrix. This is the
 * pure, deterministic part of the artwork pipeline; canvas resizing happens
 * afterwards and cannot affect the matrix decision for a given sample set.
 */
export function orderedDitherLevels(luminance: Uint8Array | number[], width: number, height: number, levels: 2 | 4 = 2): Uint8Array {
  const out = new Uint8Array(width * height);
  const maxLevel = levels - 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const luma = Math.max(0, Math.min(1, (luminance[y * width + x] ?? 0) / 255));
      const threshold = bayer4Threshold(x, y);
      const level = Math.max(0, Math.min(maxLevel, Math.floor(luma * maxLevel + threshold)));
      out[y * width + x] = level;
    }
  }
  return out;
}

/** Paints quantised levels as crisp paper-white halftone dots on graphite. */
export function paintDitherLevels(target: HTMLCanvasElement, levels: Uint8Array, cells: number, maxLevel: 1 | 3, cssSize: number, ink = INK, paper = PAPER): void {
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  const width = Math.max(1, Math.round(cssSize * dpr));
  target.width = width;
  target.height = width;
  target.style.width = `${cssSize}px`;
  target.style.height = `${cssSize}px`;
  const ctx = target.getContext('2d');
  if (!ctx) return;
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, width);
  ctx.fillStyle = ink;
  const cw = width / cells;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const level = levels[y * cells + x] ?? 0;
      if (level <= 0) continue;
      const intensity = level / maxLevel;
      const x0 = Math.round(x * cw);
      const y0 = Math.round(y * cw);
      const x1 = Math.round((x + 1) * cw);
      const y1 = Math.round((y + 1) * cw);
      const cellW = Math.max(1, x1 - x0);
      const cellH = Math.max(1, y1 - y0);
      const dotW = Math.max(1, Math.round((cellW - 1) * Math.sqrt(intensity)));
      const dotH = Math.max(1, Math.round((cellH - 1) * Math.sqrt(intensity)));
      ctx.fillRect(x0 + Math.floor((cellW - dotW) / 2), y0 + Math.floor((cellH - dotH) / 2), dotW, dotH);
    }
  }
}

function sampleLuminance(image: HTMLImageElement, cells: number): Uint8Array {
  const sample = document.createElement('canvas');
  sample.width = cells;
  sample.height = cells;
  const ctx = sample.getContext('2d', { willReadFrequently: true });
  if (!ctx) return new Uint8Array(cells * cells);
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  const side = Math.max(1, Math.min(iw, ih));
  const sx = Math.max(0, (iw - side) / 2);
  const sy = Math.max(0, (ih - side) / 2);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, sx, sy, side, side, 0, 0, cells, cells);
  const rgba = ctx.getImageData(0, 0, cells, cells).data;
  const luma = new Uint8Array(cells * cells);
  for (let i = 0; i < cells * cells; i++) {
    luma[i] = Math.round(rgba[i * 4]! * 0.2126 + rgba[i * 4 + 1]! * 0.7152 + rgba[i * 4 + 2]! * 0.0722);
  }
  return luma;
}

/** Downscales square-cropped artwork and prints it as a monochrome Bayer plate. */
export function renderDitheredArtwork(image: HTMLImageElement, options: DitherRenderOptions = {}): HTMLCanvasElement {
  const cells = options.cells ?? 22;
  const levels = options.levels ?? 4;
  const cssSize = options.cssSize ?? 54;
  const maxLevel = levels - 1 as 1 | 3;
  const quantised = orderedDitherLevels(sampleLuminance(image, cells), cells, cells, levels);
  const output = document.createElement('canvas');
  paintDitherLevels(output, quantised, cells, maxLevel, cssSize, options.ink, options.paper);
  return output;
}

/** The no-artwork state is generated print texture, not a music-note clipart substitute. */
export function renderNoArtworkPlate(options: DitherRenderOptions = {}): HTMLCanvasElement {
  const cells = options.cells ?? 22;
  const levels = options.levels ?? 4;
  const cssSize = options.cssSize ?? 54;
  const luma = new Uint8Array(cells * cells);
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const dx = x - cells / 2 + 0.5;
      const dy = y - cells / 2 + 0.5;
      const r = Math.hypot(dx, dy) / (cells / 2);
      const wave = 0.5 + 0.5 * Math.sin(r * 15 - Math.atan2(dy, dx) * 2);
      const ring = Math.max(0, 1 - Math.abs(r - 0.58) * 5);
      luma[y * cells + x] = Math.round(255 * Math.max(0.04, Math.min(0.72, ring * 0.58 + wave * 0.08)));
    }
  }
  const quantised = orderedDitherLevels(luma, cells, cells, levels);
  const output = document.createElement('canvas');
  paintDitherLevels(output, quantised, cells, levels - 1 as 1 | 3, cssSize, options.ink, options.paper);
  return output;
}
