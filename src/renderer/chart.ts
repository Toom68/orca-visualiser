import type { Marker, RamPoint, VizState } from '../shared/contract';
import { bucketCandles, niceTicks } from './candles';
import { damp, clamp } from './ease';
import { mono } from './fonts';
import { MARKER_HEX } from './palette';

const GB = 1024 ** 3;
const UP = '#ff9248';
const DOWN = '#34d6c0';

/** RAM candles with start/done/fail/stall markers. Plain Canvas 2D, redrawn at ~30 fps. */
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
      ctx.fillStyle = 'rgba(143,166,189,0.8)';
      ctx.textBaseline = 'middle';
      ctx.textAlign = 'center';
      ctx.fillText('n/a  no RAM samples yet', w / 2, h / 2);
      return;
    }

    const bars = Math.max(12, Math.min(96, Math.floor(plotW / 9)));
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
    const yOf = (v: number): number => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH;
    const xOf = (t: number): number => padL + ((t - winStart) / winMs) * plotW;

    // Grid + axis.
    ctx.font = mono(500, 12);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 1;
    const ticks = niceTicks(yMin / GB, yMax / GB, 4);
    for (const tk of ticks) {
      const y = Math.round(yOf(tk * GB)) + 0.5;
      ctx.strokeStyle = 'rgba(130,190,235,0.10)';
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(143,166,189,0.78)';
      ctx.fillText(`${tk.toFixed(tk % 1 ? 1 : 0)} GB`, padL + plotW + 8, y);
    }
    // Total line when in view.
    if (total <= yMax && total >= yMin) {
      const y = Math.round(yOf(total)) + 0.5;
      ctx.strokeStyle = 'rgba(255,77,109,0.5)';
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(padL + plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(255,120,140,0.9)';
      ctx.fillText('total', padL + plotW + 8, y - 9);
    }

    // Time labels on the lane axis.
    const mins = Math.max(1, Math.round(winMs / 60000));
    ctx.fillStyle = 'rgba(143,166,189,0.7)';
    ctx.textAlign = 'left';
    ctx.fillText(`${mins} min ago`, padL, padT + plotH + 11);
    ctx.textAlign = 'right';
    ctx.fillText('now', padL + plotW, padT + plotH + 11);

    // Candles.
    const bw = Math.max(3, (plotW / (winMs / set.barMs)) * 0.62);
    for (const c of set.candles) {
      const x = xOf((c.t0 + c.t1) / 2);
      if (x < padL - bw || x > padL + plotW + bw) continue;
      const up = c.close >= c.open;
      const col = up ? UP : DOWN;
      const yh = yOf(c.high);
      const yl = yOf(c.low);
      const yo = yOf(c.open);
      const yc = yOf(c.close);
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, yh);
      ctx.lineTo(Math.round(x) + 0.5, yl);
      ctx.stroke();
      const top = Math.min(yo, yc);
      const bh = Math.max(2, Math.abs(yc - yo));
      ctx.globalAlpha = up ? 0.95 : 0.78;
      ctx.fillRect(x - bw / 2, top, bw, bh);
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
      const y = clamp(yOf(lastC.close), padT + 8, padT + plotH - 8);
      const label = `${(lastC.close / GB).toFixed(1)} GB`;
      ctx.strokeStyle = 'rgba(255,255,255,0.38)';
      ctx.setLineDash([1, 4]);
      ctx.beginPath();
      ctx.moveTo(padL, Math.round(y) + 0.5);
      ctx.lineTo(padL + plotW, Math.round(y) + 0.5);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = mono(700, 11);
      const tw = ctx.measureText(label).width + 12;
      ctx.fillStyle = lastC.close >= lastC.open ? UP : DOWN;
      ctx.beginPath();
      ctx.roundRect(padL + plotW + 4, y - 10, tw, 20, 5);
      ctx.fill();
      ctx.fillStyle = '#04101a';
      ctx.font = mono(700, 11);
      ctx.textAlign = 'left';
      ctx.fillText(label, padL + plotW + 9, y + 0.5);
      if (!this.reduced()) {
        const pulse = 0.5 + 0.5 * Math.sin(now / 420);
        const lx = xOf((lastC.t0 + lastC.t1) / 2);
        ctx.fillStyle = `rgba(255,255,255,${(0.25 + 0.3 * pulse).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(lx, yOf(lastC.close), 4 + pulse * 3, 0, Math.PI * 2);
        ctx.fill();
      }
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
