import type { AgentNode, AgentState } from '../shared/contract';
import { clamp } from './ease';

/**
 * Density management: activity is visual mass, idleness is not. These are the
 * pure functions behind the semantic zoom ladder — the wheel reads them every
 * frame, so the ladder crossfades instead of snapping:
 *
 *   far  (zoom < ~0.62)  project rings + counts only — no member glyphs
 *   mid  (zoom ~0.8–1.3) active members render; idle collapse into a count chip
 *   deep (zoom > ~1.6)   collapsed members expand back onto the orbit
 *
 * Clicking a ring's chip pins it expanded regardless of zoom.
 */

const smooth01 = (edge0: number, edge1: number, x: number): number => {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
};

/** States that carry no live signal: they pool into the per-ring count chip. */
export const COLLAPSIBLE: ReadonlySet<AgentState> = new Set(['idle', 'done', 'parked']);

/**
 * Whether a node pools into its ring's idle chip when the zoom ladder calls
 * for collapse. Stalled nodes never collapse — the alarm outranks density.
 */
export const isCollapsible = (node: Pick<AgentNode, 'state' | 'stall'>): boolean =>
  COLLAPSIBLE.has(node.state) && !node.stall;

/** Member presence at map scale: 0 below ~0.62 zoom, 1 at ~0.98 and deeper. */
export const memberGate = (zoom: number): number => smooth01(0.62, 0.98, zoom);

/** Node labels exist only where they can be read: mid zoom and deeper. */
export const labelGate = (zoom: number): number => smooth01(0.8, 1.15, zoom);

/** Deep-zoom idle expansion: 0 at ~1.5, fully expanded by ~2.4. */
export const idleExpand = (zoom: number): number => smooth01(1.5, 2.4, zoom);

/** Glyph scale is sub-linear so discs and marks stay legible at deep zoom. */
export const glyphScale = (zoom: number): number => Math.pow(Math.max(0.05, zoom), 0.55);
