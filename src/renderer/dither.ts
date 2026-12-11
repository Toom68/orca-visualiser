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
      const gx = Math.floor(x / cell) % 4;
      const gy = Math.floor(y / cell) % 4;
      const threshold = (BAYER4[gy]![gx]! + 0.5) / 16;
      if (intensity > threshold) {
        ctx.fillRect(x + Math.floor((cell - dot) / 2), y + Math.floor((cell - dot) / 2), dot, dot);
      }
    }
  }
}

export function dotMatrixTextSprite(text: string, color: string): HTMLCanvasElement {
  const dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
  const fontPx = 11;
  const padX = 1;
  const padY = 2;
  const font = `700 ${fontPx}px "Martian Mono Variable", ui-monospace, monospace`;
  const measure = document.createElement('canvas').getContext('2d');
  if (!measure) return document.createElement('canvas');
  measure.font = font;
  const cssW = Math.ceil(measure.measureText(text).width) + padX * 2;
  const cssH = fontPx + padY * 2;
  const w = cssW * dpr;
  const h = cssH * dpr;
  const source = document.createElement('canvas');
  source.width = w;
  source.height = h;
  const sg = source.getContext('2d');
  const output = document.createElement('canvas');
  output.width = w;
  output.height = h;
  output.style.width = `${cssW}px`;
  output.style.height = `${cssH}px`;
  const og = output.getContext('2d');
  if (!sg || !og) return output;
  sg.scale(dpr, dpr);
  sg.font = font;
  sg.textBaseline = 'middle';
  sg.fillStyle = '#fff';
  sg.fillText(text, padX, cssH / 2 + 0.5);
  const pixels = sg.getImageData(0, 0, w, h).data;
  const cell = 2 * dpr;
  const dot = Math.max(1, dpr);
  og.fillStyle = color;
  for (let y = 0; y < h; y += cell) {
    for (let x = 0; x < w; x += cell) {
      const sx = Math.min(w - 1, x + Math.floor(cell / 2));
      const sy = Math.min(h - 1, y + Math.floor(cell / 2));
      if (pixels[(sy * w + sx) * 4 + 3]! > 48) {
        og.fillRect(x + Math.floor((cell - dot) / 2), y + Math.floor((cell - dot) / 2), dot, dot);
      }
    }
  }
  return output;
}
