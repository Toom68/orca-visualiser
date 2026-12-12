import { TAU, clamp } from './ease';

/**
 * Project-constellation layout: one orbit ring per project checkout, placed
 * around the person node at the canvas centre. Deterministic — same inputs
 * always give the same placements, so rings never wander between frames.
 */

export interface RingSpec {
  /** Stable project key (lowercased project/repo name). */
  key: string;
  /** Display label for the ring centre. */
  label: string;
  /** Member count, including agents mid-exit so rings don't jump. */
  count: number;
}

export interface RingPlacement {
  key: string;
  x: number;
  y: number;
  r: number;
}

const NODE_PITCH = 46; // arc length budget per member on the orbit
const RING_MIN = 46;
const RING_PAD = 30; // clearance between neighbouring orbit circles
const EDGE = 34; // breathing room between an orbit's far edge and the canvas edge
const RELAX_ITERS = 12;

/** Orbit radius for `count` members spaced NODE_PITCH apart; scales modestly. */
export function ringRadius(count: number): number {
  return Math.max(RING_MIN, (Math.max(1, count) * NODE_PITCH) / TAU);
}

/**
 * Place project rings around (cx, cy) inside the rect
 * [insetL, 0]–[w - insetR, h] so no two orbit circles overlap when they fit.
 * A single ring centres on the person; several rings sit on a shared orbit
 * whose radius is derived from the worst adjacent ring pair.
 */
export function layoutRings(
  specs: RingSpec[],
  cx: number,
  cy: number,
  w: number,
  h: number,
  insetL: number,
  insetR: number,
): RingPlacement[] {
  const rings = specs
    .filter((s) => s.count > 0)
    .map((s) => ({ key: s.key, x: cx, y: cy, r: ringRadius(s.count) }))
    .sort((a, b) => b.r - a.r || a.key.localeCompare(b.key));
  const n = rings.length;
  if (n === 0) return [];

  const x0 = insetL;
  const x1 = Math.max(x0 + 1, w - insetR);
  const y0 = 0;
  const y1 = h;
  // How far a ring centre may sit from the constellation centre while its
  // orbit still clears the nearest canvas edge (roughly; nodes overhang a
  // little and the edge margin absorbs that).
  const hw = Math.max(1, Math.min(cx - x0, x1 - cx));
  const hh = Math.max(1, Math.min(cy - y0, y1 - cy));

  if (n === 1) {
    const g = rings[0]!;
    const mx = Math.min(g.r + EDGE, hw);
    const my = Math.min(g.r + EDGE, hh);
    g.x = clamp(cx, x0 + mx, x1 - mx);
    g.y = clamp(cy, y0 + my, y1 - my);
    return rings;
  }

  // Alternate big/small around the shared orbit so the largest orbits are
  // never adjacent to each other.
  const seq: RingPlacement[] = [];
  for (let i = 0, j = n - 1; i <= j; ) {
    seq.push(rings[i++]!);
    if (i <= j) seq.push(rings[j--]!);
  }

  const maxR = seq[0]!.r;
  let maxPair = 0;
  for (let i = 0; i < n; i++) maxPair = Math.max(maxPair, seq[i]!.r + seq[(i + 1) % n]!.r);
  // Two constraints: neighbouring orbits must clear each other, and the
  // largest orbit must not enclose the person at the centre.
  const need = Math.max((maxPair + RING_PAD) / (2 * Math.sin(Math.PI / n)), maxR + 70);
  const fit = Math.max(0, Math.min(hw, hh) - maxR - EDGE);
  const d = Math.max(0, Math.min(need, fit));

  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i / n) * TAU;
    seq[i]!.x = cx + Math.cos(a) * d;
    seq[i]!.y = cy + Math.sin(a) * d;
  }

  // Deterministic relaxation: only bites when the fit clamp squeezed the
  // orbit below what the pair constraint asked for (small canvases).
  for (let iter = 0; iter < RELAX_ITERS; iter++) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = seq[i]!;
        const b = seq[j]!;
        const want = a.r + b.r + RING_PAD * 0.6;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist >= want) continue;
        const push = (want - dist) / 2;
        const ux = dist > 0.001 ? dx / dist : 1;
        const uy = dist > 0.001 ? dy / dist : 0;
        a.x -= ux * push;
        a.y -= uy * push;
        b.x += ux * push;
        b.y += uy * push;
      }
    }
    for (const g of seq) {
      const m = Math.min(g.r * 0.55, EDGE + 26);
      g.x = clamp(g.x, x0 + m, x1 - m);
      g.y = clamp(g.y, y0 + m, y1 - m);
    }
  }
  return seq;
}
