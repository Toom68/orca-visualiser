import type { AgentNode, VizState } from '../shared/contract';

export const NA = 'n/a';

const pad2 = (n: number): string => (n < 10 ? `0${n}` : `${n}`);

export const formatClock = (ms: number): string => {
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
};

export const formatGb = (bytes: number | null | undefined, digits = 1): string =>
  bytes === null || bytes === undefined || !Number.isFinite(bytes) ? NA : `${(bytes / 1024 ** 3).toFixed(digits)} GB`;

export const formatInt = (n: number | null | undefined): string =>
  n === null || n === undefined || !Number.isFinite(n) ? NA : `${Math.round(n)}`;

export const formatAgo = (ms: number | null | undefined, now: number): string => {
  if (ms === null || ms === undefined) return NA;
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} h ago` : `${Math.floor(h / 24)} d ago`;
};

export const formatDuration = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${pad2(s % 60)}s` : `${Math.floor(m / 60)}h ${pad2(m % 60)}m`;
};

export const formatLines = (n: number): string => (n >= 10000 ? `${(n / 1000).toFixed(0)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`);

export const truncate = (text: string, max: number): string => (text.length > max ? `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…` : text);

const KIND_NAME: Record<string, string> = { devin: 'Devin', claude: 'Claude', codex: 'Codex' };

export const kindName = (agent: string): string => KIND_NAME[agent] ?? (agent ? agent[0]!.toUpperCase() + agent.slice(1) : 'Agent');

/** Model label for a node, e.g. `SWE-2.1 Max`; falls back to the agent kind. */
export const modelLabel = (node: AgentNode): string => node.model?.trim() || kindName(node.agent);

/** Short task label from the node's task or title. Never invents text. */
export const taskLabel = (node: AgentNode): string | null => {
  const t = (node.currentTaskTitle ?? node.title ?? '').replace(/\s+/g, ' ').trim();
  return t ? t : null;
};

/** Two-letter monogram for a node, from its model or agent kind. */
export const monogram = (node: AgentNode): string => {
  const m = node.model?.trim();
  if (m) {
    const parts = m.split(/[\s-]+/).filter(Boolean);
    const first = parts[0]!;
    if (/^swe/i.test(first)) return 'SW';
    if (/^gpt/i.test(first)) return 'GP';
    if (/^claude$/i.test(first) && parts[1]) return (first[0]! + parts[1]![0]!).toUpperCase();
    return first.slice(0, 2).toUpperCase();
  }
  return kindName(node.agent).slice(0, 2).toUpperCase();
};

/** One-line label for feed and report lines. */
export const agentName = (state: VizState | null, id: string | null): string => {
  if (!id) return '';
  if (!state) return id.slice(-6);
  if (state.coordinator?.id === id) return 'coordinator';
  const n = state.agents.find((a) => a.id === id);
  if (!n) return id.length > 14 ? id.slice(-8) : id;
  const task = taskLabel(n);
  const model = modelLabel(n);
  return task ? `${model} · ${truncate(task, 28)}` : model;
};

export const modeBadge = (mode: VizState['mode'] | null): { text: string; kind: 'live' | 'demo' | 'stress' | 'none' } => {
  if (mode === 'live') return { text: 'LIVE', kind: 'live' };
  if (mode === 'demo') return { text: 'DEMO · replaying fixtures', kind: 'demo' };
  if (mode === 'stress') return { text: 'STRESS TEST · synthetic data', kind: 'stress' };
  return { text: 'CONNECTING', kind: 'none' };
};

export type TaskPhase = 'active' | 'pending' | 'done' | 'failed' | 'other';

export const taskPhase = (status: string): TaskPhase => {
  const s = status.toLowerCase();
  if (/(fail|error|reject|abort|cancel)/.test(s)) return 'failed';
  if (/(complete|done|succe|finish|merged)/.test(s)) return 'done';
  if (/(run|active|progress|dispatch|work|start|assigned)/.test(s)) return 'active';
  if (/(pend|ready|queue|open|todo|new|wait|blocked)/.test(s)) return 'pending';
  return 'other';
};
