import type { Marker, RamPoint, VizState } from '../shared/contract';
import { bucketCandles, niceTicks } from './candles';
import { damp, clamp } from './ease';
import { mono } from './fonts';
import { MARKER_HEX } from './palette';
import { meterFill } from './meter';

const GB = 1024 ** 3;
const LIT = '#d8d6d0';
const TAIL = '#5c5b57';
const UP_TICK = '#6f987f';
const DOWN_TICK = '#aa6f68';

/**
 * RAM meter: LED dot-matrix columns, one per time bucket. Each column lights
 * whole dot rows from the axis floor to `close`; the bucket's `high` shows as a
 * dimmer run of dots above. Dots are quantized to integer device pixels and
 * columns never overlap, so nothing can accumulate into walls near the live edge.
 * Plain Canvas 2D, redrawn at ~30 fps.
 */
export class RamChart {
  private ctx: CanvasRenderingContext2D;
  private w = 0;
  private h = 0;
  private bs = 1;
  private series: readonly RamPoint[] = [];
  private markers: readonly Marker[] = [];
  private loY = 0;
  private hiY = 1;
  private haveRange = false;
  private lastDraw = 0;
  private dirty = true;
  private reduced: () => boolean;

  constructor(
    private canvas: HTMLCanvasElement,
    reduced: () => boolean,
  ) {
    this.ctx = canvas.getContext('2d')!;
    this.reduced = reduced;
  }

  resize(cssW: number, cssH: number, backingW: number, backingH: number): void {
    this.w = cssW;
    this.h = cssH;
    this.canvas.width = Math.max(1, Math.round(backingW));
    this.canvas.height = Math.max(1, Math.round(backingH));
    this.bs = this.canvas.width / Math.max(1, cssW);
    this.dirty = true;
  }

  setState(state: VizState): void {
    this.series = state.ramSeries;
    this.markers = state.markers;
    this.dirty = true;
  }

  reset(): void {
    this.series = [];
    this.markers = [];
    this.haveRange = false;
    this.dirty = true;
  }

  frame(now: number, dt: number): void {
    if (!this.dirty && now - this.lastDraw < 66) return;
    if (now - this.lastDraw < 30) return;
    this.draw(now, dt);
    this.lastDraw = now;
    this.dirty = false;
  }

  private draw(now: number, dt: number): void {
    const ctx = this.ctx;
    const { w, h } = this;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.setTransform(this.bs, 0, 0, this.bs, 0, 0);
    if (w < 40 || h < 30) return;

    const padL = 6;
    const padR = Math.max(74, w * 0.09);
    const padT = 10;
    const laneH = Math.max(18, Math.min(26, h * 0.13));
    const padB = laneH + 14;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    if (plotW < 20 || plotH < 20) return;

    if (this.series.length === 0) {
      ctx.font = mono(500, 13);
      ctx.fillStyle = 'rgba(163,162,156,0.86)';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText('n/a, no RAM samples yet', w / 2, h / 2);
      return;
    }

    // LED grid: dot pitch in css px quantized so a dot is an integer number of
    // device pixels — never a fractional rect that can bleed into its neighbour.
    const pxPitch = Math.max(2, Math.round(3 * this.bs) / this.bs);
    const dot = Math.max(1, Math.round(1.6 * this.bs)) / this.bs;
    const colW = Math.max(pxPitch * 2, Math.round(pxPitch * 2 * this.bs) / this.bs);
    const bars = Math.max(12, Math.min(96, Math.floor(plotW / colW)));
    const rows = Math.max(4, Math.floor(plotH / pxPitch));

    const set = bucketCandles(this.series, bars);
    const nowMs = set.end;
    const winStart = set.start;
    const winMs = Math.max(1, nowMs - winStart);

    let lo = Infinity;
    let hi = -Infinity;
    for (const c of set.candles) {
      lo = Math.min(lo, c.low);
      hi = Math.max(hi, c.high);
    }
    const total = this.series[this.series.length - 1]!.totalBytes;
    const span = Math.max(hi - lo, 1.5 * GB);
    let tLo = lo - span * 0.18;
    let tHi = hi + span * 0.18;
    tLo = Math.max(0, tLo);
    if (tHi > total * 1.02) tHi = total * 1.02;
    if (!this.haveRange || this.reduced()) {
      this.loY = tLo;
      this.hiY = tHi;
      this.haveRange = true;
    } else {
      this.loY = damp(this.loY, tLo, 3, dt);
      this.hiY = damp(this.hiY, tHi, 3, dt);
    }
    const yMin = this.loY;
    const yMax = Math.max(this.hiY, yMin + 0.5 * GB);
    const xOf = (t: number): number => padL + ((t - winStart) / winMs) * plotW;

    // Grid + axis.
    ctx.font = mono(500, 12);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;
    const gridY = (v: number): number => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
    const ticks = niceTicks(yMin / GB, yMax / GB, 4);
    for (const tk of ticks) {
      const y = Math.round(gridY(tk * GB)) + 0.5;
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(163,162,156,0.86)';
      ctx.fillText(`${tk.toFixed(tk % 1 ? 1 : 0)} GB`, padL + plotW + 8, y);
    }
    // Total line when in view.
    if (total <= yMax && total >= yMin) {
      const y = Math.round(gridY(total)) + 0.5;
      ctx.strokeStyle = 'rgba(207,91,87,0.46)';
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(207,91,87,0.9)';
      ctx.fillText('total', padL + plotW + 8, y - 9);
    }

    // Time labels on the lane axis.
    const mins = Math.max(1, Math.round(winMs / 60000));
    ctx.fillStyle = 'rgba(128,128,120,0.92)';
    ctx.textAlign = 'left';
    ctx.fillText(`${mins} min ago`, padL, padT + plotH + 11);
    ctx.textAlign = 'right';
    ctx.fillText('now', padL + plotW, padT + plotH + 11);

    // LED columns: one per bucket, snapped to the dot grid. Rows are quantized
    // to integer device pixels; a bucket's center is clamped inside the window
    // so a partial live bucket can never drift or stack at the right edge.
    const baseY = padT + plotH;
    const rowY = (r: number): number => Math.round((baseY - (r + 0.5) * pxPitch) * this.bs) / this.bs;
    let lastCol = -Infinity;
    for (const c of set.candles) {
      const mid = clamp((c.t0 + c.t1) / 2, winStart, nowMs);
      let cx = Math.round(xOf(mid) * this.bs) / this.bs;
      cx = clamp(cx, padL + colW / 2, padL + plotW - colW / 2);
      if (cx - lastCol < colW) {
        // Two buckets resolved to the same slot: nudge right or skip — never stack.
        cx = lastCol + colW;
        if (cx > padL + plotW - colW / 2) continue;
      }
      lastCol = cx;

      const { litRows, tailRows } = meterFill(c, yMin, yMax, rows);
      const cols = Math.max(1, Math.round(colW / pxPitch) - 0);
      const x0 = Math.round((cx - (cols * pxPitch) / 2) * this.bs) / this.bs;
      for (let r = 0; r < litRows + tailRows; r++) {
        ctx.fillStyle = r < litRows ? LIT : TAIL;
        const y = rowY(r) - dot / 2;
        for (let i = 0; i < cols; i++) {
          const x = x0 + i * pxPitch;
          if (x + dot > padL + plotW) break;
          ctx.fillRect(x, y, dot, dot);
        }
      }

      // Tick under the column: brighter edge when the bucket rose, dimmer when it fell.
      const up = c.close >= c.open;
      ctx.fillStyle = up ? UP_TICK : DOWN_TICK;
      ctx.globalAlpha = 0.75;
      const tx = Math.round(cx * this.bs) / this.bs;
      ctx.fillRect(tx - dot / 2, Math.round((baseY + 3) * this.bs) / this.bs, dot, dot);
      ctx.globalAlpha = 1;
    }

    // Markers: faint verticals plus a glyph in the lane under the plot.
    const laneY = padT + plotH + 16 + (laneH - 14) / 2 + 6;
    for (const m of this.markers) {
      if (m.atMs < winStart || m.atMs > nowMs + 1000) continue;
      const x = xOf(m.atMs);
      const col = MARKER_HEX[m.kind];
      ctx.strokeStyle = col;
      ctx.globalAlpha = m.kind === 'stall' || m.kind === 'fail' ? 0.38 : 0.2;
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, padT);
      ctx.lineTo(Math.round(x) + 0.5, padT + plotH);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      this.glyph(ctx, m.kind, x, laneY, col);
    }

    // Current value tag.
    const lastC = set.candles[set.candles.length - 1];
    if (lastC) {
      const y = clamp(gridY(lastC.close), padT + 8, padT + plotH - 8);
      const label = `${(lastC.close / GB).toFixed(1)} GB`;
      ctx.strokeStyle = 'rgba(255,255,255,0.24)';
      ctx.setLineDash([1, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, Math.round(y) + 0.5);
      ctx.lineTo(padL + plotW, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = mono(700, 11);
      const tw = ctx.measureText(label).width + 12;
      const tx = padL + plotW - tw - 4;
      ctx.fillStyle = 'rgba(20,21,23,0.92)';
      ctx.beginPath();
      ctx.roundRect(tx, y - 10, tw, 20, 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#e6e4df';
      ctx.font = mono(700, 11);
      ctx.textAlign = 'left';
      ctx.fillText(label, tx + 6, y + 0.5);
      const lx = Math.round(xOf(clamp((lastC.t0 + lastC.t1) / 2, winStart, nowMs)) * this.bs) / this.bs;
      ctx.fillStyle = this.reduced() ? 'rgba(230,228,223,0.78)' : `rgba(230,228,223,${(0.42 + 0.22 * Math.sin(now / 480)).toFixed(2)})`;
      ctx.fillRect(lx - 2.5, gridY(lastC.close) - 2.5, 5, 5);
    }
  }

  private glyph(ctx: CanvasRenderingContext2D, kind: Marker['kind'], x: number, y: number, col: string): void {
    ctx.fillStyle = col;
    ctx.strokeStyle = col;
    ctx.lineWidth = 1.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const k = 4.6;
    ctx.beginPath();
    switch (kind) {
      case 'start':
        ctx.moveTo(x, y - k);
        ctx.lineTo(x + k, y + k * 0.8);
        ctx.lineTo(x - k, y + k * 0.8);
        ctx.closePath();
        ctx.fill();
        break;
      case 'done':
        ctx.arc(x, y, k * 0.95, 0, Math.PI * 2);
        ctx.fill();
        break;
      case 'fail':
        ctx.moveTo(x - k * 0.8, y - k * 0.8);
        ctx.lineTo(x + k * 0.8, y + k * 0.8);
        ctx.moveTo(x + k * 0.8, y - k * 0.8);
        ctx.lineTo(x - k * 0.8, y + k * 0.8);
        ctx.stroke();
        break;
      case 'stall':
        ctx.moveTo(x, y - k * 1.05);
        ctx.lineTo(x + k * 1.1, y + k * 0.85);
        ctx.lineTo(x - k * 1.1, y + k * 0.85);
        ctx.closePath();
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x, y - k * 0.2);
        ctx.lineTo(x, y + k * 0.25);
        ctx.stroke();
        break;
    }
  }
}
