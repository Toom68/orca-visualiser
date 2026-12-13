import { describe, expect, it } from 'vitest';
import type { AgentNode, AgentState } from '../shared/contract';
import { TAU } from './ease';
import {
  BREATH_HEAT_WINDOW_MS,
  BREATH_PERIOD_MAX_MS,
  BREATH_PERIOD_MIN_MS,
  DRIFT_IDLE_MS,
  DRIFT_PERIOD_MS,
  DRIFT_RAMP_MS,
  RIPPLE_MAX_PER_NODE,
  RIPPLE_MAX_TOTAL,
  activityHeat,
  breathSpec,
  driftGate,
  driftSpeed,
  rippleSlotOpen,
  rippleWorthy,
} from './motion';

const node = (state: AgentState, updatedAtMs: number | null, stall = false): Pick<AgentNode, 'state' | 'updatedAtMs' | 'stall'> => ({
  state,
  updatedAtMs,
  stall: stall ? { kind: 'stuck_starting', sinceMs: 0, detail: 'x' } : null,
});

const NOW = 1_000_000;

describe('activityHeat', () => {
  it('reads fresh output as hot, stale output as cold', () => {
    expect(activityHeat(node('working', NOW - 1000), NOW)).toBeGreaterThan(0.95);
    expect(activityHeat(node('working', NOW - BREATH_HEAT_WINDOW_MS / 2), NOW)).toBeCloseTo(0.5, 5);
    expect(activityHeat(node('working', NOW - BREATH_HEAT_WINDOW_MS * 2), NOW)).toBe(0);
  });

  it('breathes nothing for states that are not working, and never for a stalled node', () => {
    expect(activityHeat(node('waiting', NOW - 100), NOW)).toBe(0);
    expect(activityHeat(node('idle', NOW - 100), NOW)).toBe(0);
    expect(activityHeat(node('working', NOW - 100, true), NOW)).toBe(0);
  });

  it('treats a missing timestamp as middling, not absent or hot', () => {
    expect(activityHeat(node('working', null), NOW)).toBe(0.5);
  });
});

describe('breathSpec rhythm mapping', () => {
  it('runs faster when busier, bounded to 2–6s', () => {
    const hot = breathSpec(node('working', NOW - 1000), NOW, false)!;
    const cool = breathSpec(node('working', NOW - BREATH_HEAT_WINDOW_MS * 0.95), NOW, false)!;
    expect(hot.periodMs).toBeLessThan(cool.periodMs);
    expect(hot.periodMs).toBeGreaterThanOrEqual(BREATH_PERIOD_MIN_MS);
    expect(hot.periodMs).toBeLessThanOrEqual(BREATH_PERIOD_MAX_MS);
    expect(cool.periodMs).toBeGreaterThanOrEqual(BREATH_PERIOD_MIN_MS);
    expect(cool.periodMs).toBeLessThanOrEqual(BREATH_PERIOD_MAX_MS);
    expect(hot.amp).toBeGreaterThan(cool.amp);
    // The swell stays a swell: even hot breath is under ~12% brightness.
    expect(hot.amp).toBeLessThan(0.13);
  });

  it('keeps waiting near-still and faint, and gives stillness nothing', () => {
    const waiting = breathSpec(node('waiting', NOW - 500), NOW, false)!;
    expect(waiting.amp).toBeLessThan(0.05);
    expect(waiting.periodMs).toBeGreaterThanOrEqual(BREATH_PERIOD_MAX_MS);
    expect(breathSpec(node('idle', NOW), NOW, false)).toBeNull();
    expect(breathSpec(node('done', NOW), NOW, false)).toBeNull();
    expect(breathSpec(node('parked', NOW), NOW, false)).toBeNull();
    expect(breathSpec(node('failed', NOW), NOW, false)).toBeNull();
    expect(breathSpec(node('working', NOW - 100, true), NOW, false)).toBeNull();
  });

  it('reduces to minimal under prefers-reduced-motion', () => {
    const normal = breathSpec(node('working', NOW - 1000), NOW, false)!;
    const reduced = breathSpec(node('working', NOW - 1000), NOW, true)!;
    expect(reduced.amp).toBeLessThan(normal.amp * 0.3);
    expect(reduced.periodMs).toBe(normal.periodMs);
  });
});

describe('rippleWorthy + caps', () => {
  it('ripples on births, outcomes and alarms — not on message/tool traffic', () => {
    for (const t of ['agent_started', 'agent_stopped', 'task_started', 'task_done', 'task_failed', 'report', 'stall_detected'] as const) {
      expect(rippleWorthy(t, null)).toBe(true);
    }
    for (const t of ['message_sent', 'person_message', 'tool_call', 'commit', 'stall_cleared'] as const) {
      expect(rippleWorthy(t, 'working')).toBe(false);
    }
  });

  it('ripples state changes only when the landing state changes what the node means', () => {
    expect(rippleWorthy('state_changed', 'working')).toBe(true);
    expect(rippleWorthy('state_changed', 'done')).toBe(true);
    expect(rippleWorthy('state_changed', 'failed')).toBe(true);
    expect(rippleWorthy('state_changed', 'idle')).toBe(false);
    expect(rippleWorthy('state_changed', 'waiting')).toBe(false);
    expect(rippleWorthy('state_changed', 'parked')).toBe(false);
    expect(rippleWorthy('state_changed', null)).toBe(false);
  });

  it('enforces both caps: two per node, twelve in the sky', () => {
    expect(rippleSlotOpen(0, 0)).toBe(true);
    expect(rippleSlotOpen(RIPPLE_MAX_PER_NODE - 1, 5)).toBe(true);
    expect(rippleSlotOpen(RIPPLE_MAX_PER_NODE, 5)).toBe(false);
    expect(rippleSlotOpen(0, RIPPLE_MAX_TOTAL)).toBe(false);
    expect(rippleSlotOpen(0, RIPPLE_MAX_TOTAL - 1)).toBe(true);
    expect(RIPPLE_MAX_PER_NODE).toBe(2);
    expect(RIPPLE_MAX_TOTAL).toBe(12);
  });
});

describe('ambient drift yield', () => {
  it('stays gated shut until the camera has been silent for a minute', () => {
    expect(driftGate(0, 0)).toBe(0);
    expect(driftGate(DRIFT_IDLE_MS - 1, 0)).toBe(0);
    expect(driftGate(DRIFT_IDLE_MS, 0)).toBe(0);
    expect(driftGate(DRIFT_IDLE_MS + DRIFT_RAMP_MS / 2, 0)).toBeCloseTo(0.5, 5);
    expect(driftGate(DRIFT_IDLE_MS + DRIFT_RAMP_MS, 0)).toBe(1);
    expect(driftGate(DRIFT_IDLE_MS * 3, 0)).toBe(1);
  });

  it('yields instantly on input — the gate drops to zero mid-frame', () => {
    const t = DRIFT_IDLE_MS + DRIFT_RAMP_MS + 40_000;
    expect(driftGate(t, 0)).toBe(1);
    expect(driftGate(t, t)).toBe(0);
  });

  it('turns the sky over a full turn in 5–10 minutes at map zoom', () => {
    const speed = driftSpeed(1);
    const periodSec = TAU / speed;
    expect(periodSec).toBeGreaterThanOrEqual(300);
    expect(periodSec).toBeLessThanOrEqual(600);
    expect(periodSec).toBeCloseTo(DRIFT_PERIOD_MS / 1000, 5);
  });

  it('fades out when zoomed deep — a sky behaviour, not a fight', () => {
    expect(driftSpeed(0.65)).toBeCloseTo(driftSpeed(1), 10);
    expect(driftSpeed(1.7)).toBeCloseTo(driftSpeed(1) * 0.5, 5);
    expect(driftSpeed(2.4)).toBe(0);
    expect(driftSpeed(2.8)).toBe(0);
  });
});
