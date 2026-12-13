import { angleDelta, clamp, damp } from './ease';

/**
 * Wheel camera — the constellation is a map, so the primary gestures are the
 * map gestures: wheel/pinch zooms spatially toward the cursor and dragging
 * empty space pans. Rotation survives only as a modifier-drag (Shift) so the
 * orbit grammar remains reachable; it is no longer what a plain drag does.
 *
 * The transform is `screen = world * zoomC + (ox, oy)`: world-space layout
 * (ring centres, orbit radii, member slots) never changes with the camera —
 * only the projection does. zoomC eases toward the current detent so the map
 * glides instead of jumping; the cursor anchor stays pinned while it eases.
 */
export const ZOOM_STEPS: readonly number[] = [0.28, 0.4, 0.5, 0.65, 0.8, 1, 1.3, 1.7, 2.2, 2.8, 3.6, 4.7, 6];
export const DEFAULT_ZOOM_INDEX = 5;

export class Camera {
  rot = 0;
  zoomIndex = DEFAULT_ZOOM_INDEX;
  /** Zoom actually in effect this frame (eased toward the detent). */
  zoomC = 1;
  /** Screen-space offset, CSS px: screen = world * zoomC + offset. */
  ox = 0;
  oy = 0;

  private mode: 'pan' | 'rotate' | null = null;
  private lastX = 0;
  private lastY = 0;
  private lastAngle = 0;
  private rotVelocity = 0;
  private wheelAcc = 0;
  /** Cursor position the current zoom eases around, canvas CSS px. */
  private focusX = 0;
  private focusY = 0;
  /** Flight target offset (screen-space `ox`,`oy`) while the director glides. */
  private flyX = 0;
  private flyY = 0;
  private flying = false;

  get zoom(): number {
    return ZOOM_STEPS[this.zoomIndex] ?? 1;
  }

  /** Begin a pan drag; `x,y` are canvas CSS px. */
  grabPan(x: number, y: number): void {
    this.mode = 'pan';
    this.lastX = x;
    this.lastY = y;
    this.rotVelocity = 0;
    this.flying = false;
  }

  /** Begin a rotate drag (modifier-held). `angle` is pointer angle about the hub, radians. */
  grabRotate(angle: number): void {
    this.mode = 'rotate';
    this.lastAngle = angle;
    this.rotVelocity = 0;
    this.flying = false;
  }

  /** Move the grabbed pointer; `angle` is pointer angle about the hub, `dt` seconds since the previous sample. */
  dragTo(x: number, y: number, angle: number, dt: number): void {
    if (this.mode === 'pan') {
      this.ox += x - this.lastX;
      this.oy += y - this.lastY;
      this.lastX = x;
      this.lastY = y;
      return;
    }
    if (this.mode !== 'rotate') return;
    const d = angleDelta(this.lastAngle, angle);
    this.lastAngle = angle;
    this.rot += d;
    this.rotVelocity = dt > 0.004 ? clamp(d / dt, -3.2, 3.2) : 0;
  }

  /** End the drag. `inertia` keeps a subtle, purely decaying spin for rotate drags only. */
  release(inertia: boolean): void {
    this.mode = null;
    if (!inertia) this.rotVelocity = 0;
  }

  /**
   * Accumulate wheel/pinch input in detent units (1 unit = one step) and, when
   * a detent is crossed, pin the world point under (`fx`, `fy`) — canvas CSS px —
   * so zoom reads as diving toward the cursor, not inflating in place.
   * Returns the signed number of detents actually crossed (0 at the bounds).
   */
  zoomBy(units: number, fx = 0, fy = 0): number {
    this.focusX = fx;
    this.focusY = fy;
    this.flying = false;
    this.wheelAcc += units;
    const steps = Math.trunc(this.wheelAcc);
    if (steps === 0) return 0;
    this.wheelAcc -= steps;
    const next = clamp(this.zoomIndex + steps, 0, ZOOM_STEPS.length - 1);
    const moved = next - this.zoomIndex;
    this.zoomIndex = next;
    return moved;
  }

  /**
   * Frame update: eases zoomC toward the detent while re-anchoring the offset
   * around the last wheel focus, then applies rotate-release inertia as a pure
   * exponential decay.
   */
  /**
   * Glide the map so the given offset becomes the camera offset — the
   * attention director's flight path. Called per frame while a flight is
   * live; any user navigation input cancels it.
   */
  flyTo(ox: number, oy: number): void {
    this.flyX = ox;
    this.flyY = oy;
    this.flying = true;
  }

  /** End a director flight without snapping. */
  stopFly(): void {
    this.flying = false;
  }

  update(dt: number, reduced: boolean): void {
    const z0 = this.zoomC;
    const z1 = this.zoom;
    this.zoomC = reduced ? z1 : damp(z0, z1, 7, dt);
    if (Math.abs(this.zoomC - z1) < 0.0005) this.zoomC = z1;
    if (this.zoomC !== z0) {
      const k = this.zoomC / z0;
      this.ox = this.focusX - (this.focusX - this.ox) * k;
      this.oy = this.focusY - (this.focusY - this.oy) * k;
    }
    if (this.flying) {
      this.ox = reduced ? this.flyX : damp(this.ox, this.flyX, 5.2, dt);
      this.oy = reduced ? this.flyY : damp(this.oy, this.flyY, 5.2, dt);
      if (Math.abs(this.ox - this.flyX) < 0.4 && Math.abs(this.oy - this.flyY) < 0.4) this.flying = false;
    }
    if (this.mode !== null || reduced || Math.abs(this.rotVelocity) < 0.002) {
      if (this.mode === null || reduced) this.rotVelocity = 0;
      return;
    }
    this.rot += this.rotVelocity * dt;
    this.rotVelocity *= Math.exp(-4.5 * dt);
  }

  reset(): void {
    this.rot = 0;
    this.rotVelocity = 0;
    this.zoomIndex = DEFAULT_ZOOM_INDEX;
    this.zoomC = 1;
    this.ox = 0;
    this.oy = 0;
    this.focusX = 0;
    this.focusY = 0;
    this.wheelAcc = 0;
    this.mode = null;
    this.flying = false;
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
