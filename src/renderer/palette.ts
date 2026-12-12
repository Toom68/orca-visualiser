import type { AgentState, FeedTag, MarkerKind, ReportOutcome, ToolCounts } from '../shared/contract';

export type RGB = readonly [number, number, number];

export const hexToRgb = (hex: string): RGB => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export const rgba = (c: RGB, a: number): string => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

export const PAPER_HEX = '#e6e4df';
export const DIM_HEX = '#a3a29c';
export const FAINT_HEX = '#808078';
export const IDLE_HEX = '#6e6e6a';

export const STATE_HEX: Record<AgentState, string> = {
  working: '#e6e4df',
  idle: '#6e6e6a',
  waiting: '#c9a227',
  done: '#58a67e',
  failed: '#cf5b57',
  unknown: '#6e6e6a',
  parked: '#5b5b56',
};

export const STATE_LABEL: Record<AgentState, string> = {
  working: 'working',
  idle: 'idle',
  waiting: 'waiting',
  done: 'done',
  failed: 'failed',
  unknown: 'unknown',
  parked: 'parked',
};

export const STALL_HEX = '#ff5c1f';
export const ADDED_HEX = '#58a67e';
export const REMOVED_HEX = '#cf5b57';
export const HUB_HEX = PAPER_HEX;

export const TAG_HEX: Record<FeedTag, string> = {
  START: DIM_HEX,
  SEND: DIM_HEX,
  ASK: DIM_HEX,
  REPLY: DIM_HEX,
  DONE: STATE_HEX.done,
  FAIL: STATE_HEX.failed,
  STALL: STALL_HEX,
  COMMIT: DIM_HEX,
  STATE: DIM_HEX,
  TOOL: DIM_HEX,
};

export const MARKER_HEX: Record<MarkerKind, string> = {
  start: PAPER_HEX,
  done: STATE_HEX.done,
  fail: STATE_HEX.failed,
  stall: STALL_HEX,
};

export const TOOL_HEX: Record<keyof ToolCounts, string> = {
  edit: PAPER_HEX,
  exec: DIM_HEX,
  search: DIM_HEX,
  other: FAINT_HEX,
};

export const OUTCOME_HEX: Record<ReportOutcome, string> = {
  succeeded: STATE_HEX.done,
  failed: STATE_HEX.failed,
  rejected: STATE_HEX.waiting,
  unknown: STATE_HEX.idle,
};

export const OUTCOME_WORD: Record<ReportOutcome, string> = {
  succeeded: 'Done',
  failed: 'Failed',
  rejected: 'Rejected',
  unknown: 'Unknown',
};

export const STATE_ORDER: readonly AgentState[] = ['working', 'idle', 'waiting', 'done', 'failed', 'unknown', 'parked'];

export const STATE_RGB: Record<AgentState, RGB> = {
  working: hexToRgb(STATE_HEX.working),
  idle: hexToRgb(STATE_HEX.idle),
  waiting: hexToRgb(STATE_HEX.waiting),
  done: hexToRgb(STATE_HEX.done),
  failed: hexToRgb(STATE_HEX.failed),
  unknown: hexToRgb(STATE_HEX.unknown),
  parked: hexToRgb(STATE_HEX.parked),
};
