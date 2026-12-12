import { angleDelta, clamp } from './ease';

/**
 * Wheel camera: rotation follows the pointer tangentially; zoom moves in
 * quantized detents so every displayed frame re-derives geometry at an exact
 * step — dots and text re-raster crisply instead of scaling a bitmap.
 */
export const ZOOM_STEPS: readonly number[] = [0.55, 0.7, 0.85, 1, 1.2, 1.45, 1.7];
export const DEFAULT_ZOOM_INDEX = 3;

export class Camera {
  rot = 0;
  zoomIndex = DEFAULT_ZOOM_INDEX;

  private dragging = false;
  private lastAngle = 0;
  private rotVelocity = 0;
  private wheelAcc = 0;

  get zoom(): number {
    return ZOOM_STEPS[this.zoomIndex] ?? 1;
  }

  /** Begin a rotate drag. `angle` is pointer angle about the hub, radians. */
  grab(angle: number): void {
    this.dragging = true;
    this.lastAngle = angle;
    this.rotVelocity = 0;
  }

  /** Move the grabbed pointer; `dt` seconds since the previous sample. */
  dragTo(angle: number, dt: number): void {
    if (!this.dragging) return;
    const d = angleDelta(this.lastAngle, angle);
    this.lastAngle = angle;
    this.rot += d;
    this.rotVelocity = dt > 0.004 ? clamp(d / dt, -3.2, 3.2) : 0;
  }

  /** End the drag. `inertia` keeps a subtle, purely decaying spin. */
  release(inertia: boolean): void {
    this.dragging = false;
    if (!inertia) this.rotVelocity = 0;
  }

  /**
   * Accumulate wheel/pinch input in detent units (1 unit = one step).
   * Returns the signed number of detents actually crossed (0 at the bounds).
   */
  zoomBy(units: number): number {
    this.wheelAcc += units;
    const steps = Math.trunc(this.wheelAcc);
    if (steps === 0) return 0;
    this.wheelAcc -= steps;
    const next = clamp(this.zoomIndex + steps, 0, ZOOM_STEPS.length - 1);
    const moved = next - this.zoomIndex;
    this.zoomIndex = next;
    return moved;
  }

  /** Frame update: applies release inertia as a pure exponential decay. */
  update(dt: number, reduced: boolean): void {
    if (this.dragging || reduced) return;
    if (Math.abs(this.rotVelocity) < 0.002) {
      this.rotVelocity = 0;
      return;
    }
    this.rot += this.rotVelocity * dt;
    this.rotVelocity *= Math.exp(-4.5 * dt);
  }

  reset(): void {
    this.rot = 0;
    this.rotVelocity = 0;
    this.zoomIndex = DEFAULT_ZOOM_INDEX;
    this.wheelAcc = 0;
    this.dragging = false;
  }
}

/** Nearest hit inside each item's disc expanded by `pad` css px. */
export function hitTestNode<T extends { x: number; y: number; r: number }>(items: Iterable<T>, x: number, y: number, pad = 6): T | null {
  let best: T | null = null;
  let bestD = Infinity;
  for (const item of items) {
    const d = Math.hypot(x - item.x, y - item.y) - item.r;
    if (d <= pad && d < bestD) {
      best = item;
      bestD = d;
    }
  }
  return best;
}
