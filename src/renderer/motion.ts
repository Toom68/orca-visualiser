import type { AgentNode, AgentState, EventType } from '../shared/contract';
import { clamp, lerp, TAU } from './ease';

/**
 * The aliveness layer: motion that means something. Three systems share this
 * module so the taste calls live in one place — activity breath (a node's
 * print swells with the rhythm of the work inside it), event ripples (a
 * hairline shockwave where something noteworthy happened), and ambient drift
 * (the whole sky wanders while the operator is away). All are pure functions
 * of node data and time so the wheel can unit-test the mappings without a
 * canvas.
 */

/* ---------------------------------------------------------- activity breath */

/** Breath period bounds: busier agents breathe slightly faster, never frantic. */
export const BREATH_PERIOD_MIN_MS = 2000;
export const BREATH_PERIOD_MAX_MS = 6000;
/** Output this recent or fresher counts as fully hot; older decays to cold. */
export const BREATH_HEAT_WINDOW_MS = 60_000;

export interface BreathSpec {
  /** Fractional brightness swell (±); density swell derives from it. */
  amp: number;
  periodMs: number;
}

type BreathNode = Pick<AgentNode, 'state' | 'updatedAtMs' | 'stall'>;

/**
 * How alive the node's work is right now, 0–1. Driven by the same honest
 * signal the collector reports — `updatedAtMs`, the last observed output —
 * so the rhythm is real, not decorative. `stats.messagesPerMinute` exists
 * but is machine-wide; a node's breath needs a per-node clock.
 */
export function activityHeat(node: BreathNode, nowMs: number): number {
  if (node.state !== 'working' || node.stall) return 0;
  if (node.updatedAtMs === null || node.updatedAtMs === undefined) return 0.5;
  return clamp(1 - Math.max(0, nowMs - node.updatedAtMs) / BREATH_HEAT_WINDOW_MS, 0, 1);
}

/**
 * The node's breath, or null when stillness is the honest reading:
 * idle/done/parked/failed breathe nothing, and a stalled node belongs to the
 * alarm — the loudest thing on screen never shares its node with a lullaby.
 * Working swells with heat (amp ~2–12%, period 6s→2s); waiting is near-still
 * and faint (a slow 8s murmur — it is alive but parked on input). Reduced
 * motion keeps a token breath at quarter amplitude.
 */
export function breathSpec(node: BreathNode, nowMs: number, reduced: boolean): BreathSpec | null {
  if (node.stall) return null;
  if (node.state === 'working') {
    const heat = activityHeat(node, nowMs);
    const amp = 0.02 + 0.1 * heat;
    return { amp: reduced ? amp * 0.25 : amp, periodMs: lerp(BREATH_PERIOD_MAX_MS, BREATH_PERIOD_MIN_MS, heat) };
  }
  if (node.state === 'waiting') {
    return { amp: reduced ? 0.006 : 0.022, periodMs: 8000 };
  }
  return null;
}

/* ------------------------------------------------------------ event ripples */

export const RIPPLE_DURATION_MS = 700;
/** How far past the node's edge the wave travels before dying. */
export const RIPPLE_SPREAD_PX = 44;
export const RIPPLE_MAX_PER_NODE = 2;
export const RIPPLE_MAX_TOTAL = 12;

/**
 * Events that always earn a ripple — births, deaths and outcomes. Messages,
 * tool calls and commits never qualify: they already own channels (pulses,
 * sparks, arc flashes) and firing here too would drown causation in traffic.
 * `stall_detected` qualifies even though the alarm has its own ring — the
 * ripple marks WHERE it happened; the orange keeps WHAT.
 */
const RIPPLE_EVENTS: ReadonlySet<EventType> = new Set([
  'agent_started',
  'agent_stopped',
  'task_started',
  'task_done',
  'task_failed',
  'report',
  'stall_detected',
]);

/**
 * State transitions ripple only when the node lands somewhere that changes
 * what it means — starting work, finishing, failing. Settling to idle or
 * waiting is the ordinary churn of a busy machine and stays quiet, else a
 * loaded constellation becomes a pond in a rainstorm.
 */
const RIPPLE_STATES: ReadonlySet<AgentState> = new Set(['working', 'done', 'failed']);

export function rippleWorthy(type: EventType, toState: AgentState | null): boolean {
  if (RIPPLE_EVENTS.has(type)) return true;
  return type === 'state_changed' && toState !== null && RIPPLE_STATES.has(toState);
}

/** The caps: no node may hold more than two live rings, the sky twelve. */
export function rippleSlotOpen(activeForNode: number, activeTotal: number): boolean {
  return activeForNode < RIPPLE_MAX_PER_NODE && activeTotal < RIPPLE_MAX_TOTAL;
}

/* ------------------------------------------------------------- ambient drift */

/** Camera silence before the sky starts moving. */
export const DRIFT_IDLE_MS = 60_000;
/** Ease-in once idle — the drift fades up rather than switching on. */
export const DRIFT_RAMP_MS = 12_000;
/** One full turn of the constellation: a ~7-minute orbital wander. */
export const DRIFT_PERIOD_MS = 7 * 60_000;

/** 0 while the operator has touched the camera inside the idle window. */
export function driftGate(nowMs: number, lastInputMs: number): number {
  return clamp((nowMs - lastInputMs - DRIFT_IDLE_MS) / DRIFT_RAMP_MS, 0, 1);
}

/**
 * Angular speed in rad/s at the current zoom. Deep zoom fades the drift to
 * zero by ~2.4x — it is a sky behaviour for reading the map, not a force
 * that fights someone inspecting a node.
 */
export function driftSpeed(zoomC: number): number {
  const zoomFade = clamp(1 - Math.max(0, zoomC - 1) / 1.4, 0, 1);
  return (TAU / (DRIFT_PERIOD_MS / 1000)) * zoomFade;
}
