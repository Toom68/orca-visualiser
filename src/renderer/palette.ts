import type { AgentState, FeedTag, MarkerKind, ReportOutcome, ToolCounts } from '../shared/contract';

export type RGB = readonly [number, number, number];

export const hexToRgb = (hex: string): RGB => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

export const rgba = (c: RGB, a: number): string => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

export const STATE_HEX: Record<AgentState, string> = {
  working: '#34d6ff',
  idle: '#7f93ad',
  waiting: '#ffd23f',
  done: '#4ee38a',
  failed: '#ff4d6d',
  unknown: '#6b7788',
};

export const STATE_LABEL: Record<AgentState, string> = {
  working: 'working',
  idle: 'idle',
  waiting: 'waiting',
  done: 'done',
  failed: 'failed',
  unknown: 'unknown',
};

export const STALL_HEX = '#ff7a1a';
export const ADDED_HEX = '#4ee38a';
export const REMOVED_HEX = '#ff4d6d';
export const HUB_HEX = '#e8f6ff';

export const TAG_HEX: Record<FeedTag, string> = {
  START: '#34d6ff',
  SEND: '#7aa7ff',
  ASK: '#ffd23f',
  REPLY: '#38e0c0',
  DONE: '#4ee38a',
  FAIL: '#ff4d6d',
  STALL: '#ff7a1a',
  COMMIT: '#d68cff',
  STATE: '#8aa0b8',
  TOOL: '#6f7f95',
};

export const MARKER_HEX: Record<MarkerKind, string> = {
  start: '#34d6ff',
  done: '#4ee38a',
  fail: '#ff4d6d',
  stall: '#ff7a1a',
};

export const TOOL_HEX: Record<keyof ToolCounts, string> = {
  edit: '#4ee38a',
  exec: '#ffb347',
  search: '#7aa7ff',
  other: '#b8c4d4',
};

export const OUTCOME_HEX: Record<ReportOutcome, string> = {
  succeeded: '#4ee38a',
  failed: '#ff4d6d',
  rejected: '#ff7a1a',
  unknown: '#8aa0b8',
};

export const OUTCOME_WORD: Record<ReportOutcome, string> = {
  succeeded: 'DONE',
  failed: 'FAILED',
  rejected: 'REJECTED',
  unknown: 'UNKNOWN',
};

export const STATE_ORDER: readonly AgentState[] = ['working', 'idle', 'waiting', 'done', 'failed', 'unknown'];

export const STATE_RGB: Record<AgentState, RGB> = {
  working: hexToRgb(STATE_HEX.working),
  idle: hexToRgb(STATE_HEX.idle),
  waiting: hexToRgb(STATE_HEX.waiting),
  done: hexToRgb(STATE_HEX.done),
  failed: hexToRgb(STATE_HEX.failed),
  unknown: hexToRgb(STATE_HEX.unknown),
};
