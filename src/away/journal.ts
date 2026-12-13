import type { AgentNode, VizEvent, VizState } from '../shared/contract';
import { agentName } from '../renderer/format';

function findLast<T>(list: T[], pred: (item: T) => boolean): T | undefined {
  for (let i = list.length - 1; i >= 0; i--) {
    if (pred(list[i]!)) return list[i];
  }
  return undefined;
}

/**
 * The away journal: a memory-only ring buffer of digest-worthy facts — the
 * things you'd actually want to know coming back with coffee. Agents
 * finishing, failing, stalling; questions and escalations waiting on you;
 * hosts dropping and recovering; lifecycle actions you took; runs closing.
 * Mail chatter, tool noise and routine output never enter.
 *
 * Journal entries dedupe by key so "the review lane finished" counts once
 * even though the pipeline emits it as a task_done, a state change and a
 * worker_done report.
 */

export type DigestTone = 'neutral' | 'good' | 'warn' | 'bad';

export type EntryKind =
  | 'finished'
  | 'failed'
  | 'asked'
  | 'escalated'
  | 'stalled'
  | 'recovered'
  | 'host_down'
  | 'host_back'
  | 'started'
  | 'parked'
  | 'resumed'
  | 'run_closed';

export interface DigestEntry {
  /** Dedupe key — one fact per key at a time. */
  key: string;
  kind: EntryKind;
  atMs: number;
  /** Clickable door target when the entry names a wheel node. */
  agentId: string | null;
  /** Best-known display label; refreshed from snapshots while it can be. */
  label: string;
  noun: 'worker' | 'agent' | 'host' | 'run' | 'you';
  detail: string;
  /** Set when the thing the entry reports later resolved (stall cleared, host back). */
  resolvedMs: number | null;
  /** Originating event id — powers the seen-set rebuild after pruning. */
  srcId: string;
}

const CAP = 1000;

const STATE_TAIL = /(?:->|→)\s*([a-z_]+)\s*$/i;

/** The filter: which events are worth telling you about on return. */
export function classifyEvent(ev: VizEvent): EntryKind | null {
  if (ev.id.startsWith('lifecycle:park:')) return 'parked';
  if (ev.id.startsWith('lifecycle:resume:')) return 'resumed';
  switch (ev.type) {
    case 'report':
    case 'task_done':
      return 'finished';
    case 'task_failed':
      return 'failed';
    case 'stall_detected':
      return 'stalled';
    case 'stall_cleared':
      return 'recovered';
    case 'agent_started':
      return 'started';
    case 'state_changed': {
      if (ev.tag === 'DONE') return 'finished';
      if (ev.tag === 'FAIL') return 'failed';
      // The stress source tags every transition STATE; the tail carries the truth.
      const tail = STATE_TAIL.exec(ev.text)?.[1]?.toLowerCase();
      if (tail === 'done') return 'finished';
      if (tail === 'failed') return 'failed';
      return null;
    }
    case 'message_sent':
      // Chatter is excluded — but a question or escalation is a door left open for you.
      if (ev.messageType === 'question') return 'asked';
      if (ev.messageType === 'escalation') return 'escalated';
      return null;
    default:
      return null;
  }
}

export function isDigestWorthy(ev: VizEvent): boolean {
  return classifyEvent(ev) !== null;
}

function dedupeKey(ev: VizEvent, kind: EntryKind): string {
  switch (kind) {
    case 'finished':
      return `fin:${ev.agentId ?? ev.taskId ?? ev.id}`;
    case 'failed':
      return `fail:${ev.agentId ?? ev.taskId ?? ev.id}`;
    case 'stalled':
      return `stall:${ev.agentId ?? ev.id}`;
    case 'recovered':
      return `rec:${ev.agentId ?? ev.id}`;
    case 'started':
      return `start:${ev.agentId ?? ev.id}`;
    case 'asked':
    case 'escalated':
      return `${kind}:${ev.messageId ?? ev.id}`;
    default:
      return ev.id;
  }
}

function fallbackLabel(id: string): string {
  return id.length > 14 ? id.slice(-8) : id;
}

export class AwayJournal {
  private entries: DigestEntry[] = [];
  private seen = new Set<string>();
  private known = new Map<string, { label: string; noun: DigestEntry['noun'] }>();
  private prevHosts = new Map<string, string>();
  private prevRuns = new Map<string, string>();
  private haveState = false;

  get size(): number {
    return this.entries.length;
  }

  reset(): void {
    this.entries = [];
    this.seen.clear();
    this.known.clear();
    this.prevHosts.clear();
    this.prevRuns.clear();
    this.haveState = false;
  }

  /** Digest-worthy pipeline events (collector diffs + lifecycle pushes). */
  pushEvents(events: VizEvent[]): void {
    for (const ev of events) {
      if (this.seen.has(ev.id)) continue;
      const kind = classifyEvent(ev);
      if (!kind) continue;
      this.seen.add(ev.id);
      this.applyEvent(ev, kind);
    }
    if (this.seen.size > 2000) {
      this.seen = new Set(this.entries.map((e) => e.srcId));
    }
  }

  /**
   * Learn names/roles from each snapshot and diff hosts + runs for the
   * transitions no event stream carries: unreachable, recovered, closed.
   */
  learnState(state: VizState, nowMs: number): void {
    const learn = (n: AgentNode): void => {
      this.known.set(n.id, { label: agentName(state, n.id), noun: n.role === 'worker' ? 'worker' : 'agent' });
    };
    for (const a of state.agents) learn(a);
    if (state.coordinator) learn(state.coordinator);
    for (const e of this.entries) {
      if (!e.agentId) continue;
      const k = this.known.get(e.agentId);
      if (k) {
        e.label = k.label;
        e.noun = k.noun;
      }
    }

    if (this.haveState) {
      for (const h of state.hosts) {
        if (h.local) continue;
        const prev = this.prevHosts.get(h.id);
        if (prev !== undefined && prev !== 'unreachable' && h.state === 'unreachable') {
          this.put({
            key: `hd:${h.id}`,
            kind: 'host_down',
            atMs: nowMs,
            agentId: null,
            label: h.name,
            noun: 'host',
            detail: '',
            srcId: `hd:${h.id}:${nowMs}`,
            resolvedMs: null,
          });
        } else if (prev === 'unreachable' && h.state !== 'unreachable') {
          const open = findLast(this.entries, (e) => e.key === `hd:${h.id}` && e.resolvedMs === null);
          if (open) open.resolvedMs = nowMs;
          else
            this.put({
              key: `hb:${h.id}:${nowMs}`,
              kind: 'host_back',
              atMs: nowMs,
              agentId: null,
              label: h.name,
              noun: 'host',
              detail: '',
              srcId: `hb:${h.id}:${nowMs}`,
              resolvedMs: null,
            });
        }
      }
      for (const [runId, objective] of this.prevRuns) {
        if (!state.runs.some((r) => r.id === runId)) {
          this.put({
            key: `run:${runId}`,
            kind: 'run_closed',
            atMs: nowMs,
            agentId: null,
            label: objective || runId,
            noun: 'run',
            detail: '',
            srcId: `run:${runId}:${nowMs}`,
            resolvedMs: null,
          });
        }
      }
    }
    this.prevHosts = new Map(state.hosts.map((h) => [h.id, h.state]));
    this.prevRuns = new Map(state.runs.map((r) => [r.id, r.objective]));
    this.haveState = true;
  }

  /**
   * Entries of the away window: happened inside it, or resolved inside it
   * (a stall that began before you left and cleared while away still counts —
   * the recovery is the news).
   */
  entriesSince(sinceMs: number): DigestEntry[] {
    return this.entries.filter((e) => e.atMs >= sinceMs || (e.resolvedMs !== null && e.resolvedMs >= sinceMs));
  }

  private applyEvent(ev: VizEvent, kind: EntryKind): void {
    const info = ev.agentId ? this.known.get(ev.agentId) : undefined;
    const label = info?.label ?? (ev.agentId ? fallbackLabel(ev.agentId) : '');
    const noun = info?.noun ?? 'agent';
    const key = dedupeKey(ev, kind);

    if (kind === 'recovered') {
      const open = findLast(this.entries, (e) => e.key === `stall:${ev.agentId}` && e.resolvedMs === null);
      if (open) {
        open.resolvedMs = ev.atMs;
        return;
      }
    }
    this.put({ key, kind, atMs: ev.atMs, agentId: ev.agentId, label, noun, detail: ev.text, srcId: ev.id, resolvedMs: null });
  }

  private put(entry: DigestEntry): void {
    const open = findLast(this.entries, (e) => e.key === entry.key && e.resolvedMs === null);
    if (open) {
      open.atMs = Math.max(open.atMs, entry.atMs);
      if (entry.label) open.label = entry.label;
      if (entry.detail) open.detail = entry.detail;
      return;
    }
    this.entries.push(entry);
    if (this.entries.length > CAP) this.entries.splice(0, this.entries.length - CAP);
  }
}

/* ------------------------------------------------------------- compose */

export interface DigestName {
  label: string;
  agentId: string | null;
}

export interface DigestLine {
  tone: DigestTone;
  phrase: string;
  names: DigestName[];
  /** Right-column text for lines that name no agent ("still waiting", "run closed —"). */
  detail: string;
}

const MAX_LINES = 8;
const MAX_NAMES = 3;

const pl = (n: number, word: string): string => (n === 1 ? word : `${word}s`);
const groupNoun = (list: DigestEntry[]): 'worker' | 'agent' => (list.every((e) => e.noun === 'worker') ? 'worker' : 'agent');
const namesOf = (list: DigestEntry[], max = MAX_NAMES): DigestName[] =>
  list.slice(0, max).map((e) => ({ label: e.label || (e.agentId ? fallbackLabel(e.agentId) : ''), agentId: e.agentId }));

/** Compact duration for inline copy: "20 min", "1 h 5 min". */
export function shortDuration(ms: number): string {
  if (ms < 60_000) return '<1 min';
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

/** Dot-matrix header units: "47 MIN", "1 H 12 MIN", "2 D". */
export function awayDuration(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${Math.max(1, min)} MIN`;
  const h = Math.floor(min / 60);
  if (h < 24) {
    const rest = min % 60;
    return rest ? `${h} H ${rest} MIN` : `${h} H`;
  }
  const d = Math.floor(h / 24);
  const rest = h % 24;
  return rest ? `${d} D ${rest} H` : `${d} D`;
}

const stripPrefix = (text: string): string => text.replace(/^(report|task done|task failed):\s*/i, '');

/**
 * Fewest words carrying the meaning: grouped honest counts, ordered with
 * anything still waiting on you first and quiet bookkeeping last.
 */
export function composeDigest(entries: DigestEntry[], nowMs: number): DigestLine[] {
  const by = (kind: EntryKind): DigestEntry[] => entries.filter((e) => e.kind === kind);
  const lines: DigestLine[] = [];

  const escalated = by('escalated');
  if (escalated.length) {
    lines.push({
      tone: 'warn',
      phrase: `${escalated.length} escalated`,
      names: namesOf(escalated),
      detail: 'needs an answer',
    });
  }

  const asked = by('asked');
  if (asked.length) {
    lines.push({
      tone: 'warn',
      phrase: `${asked.length} ${asked.length === 1 ? 'asked a question' : 'asked questions'}`,
      names: namesOf(asked),
      detail: asked[0] ? stripPrefix(asked[0].detail) : '',
    });
  }

  const stalledOpen = by('stalled').filter((e) => e.resolvedMs === null);
  if (stalledOpen.length) {
    lines.push({
      tone: 'warn',
      phrase: `${stalledOpen.length} ${pl(stalledOpen.length, groupNoun(stalledOpen))} stalled`,
      names: namesOf(stalledOpen),
      detail: 'still waiting',
    });
  }

  const failed = by('failed');
  if (failed.length) {
    lines.push({
      tone: 'bad',
      phrase: `${failed.length} ${pl(failed.length, groupNoun(failed))} failed`,
      names: namesOf(failed),
      detail: failed.length > MAX_NAMES ? `+${failed.length - MAX_NAMES} more` : '',
    });
  }

  for (const e of by('host_down')) {
    if (e.resolvedMs === null) {
      lines.push({ tone: 'bad', phrase: `${e.label} unreachable ${shortDuration(nowMs - e.atMs)}`, names: [], detail: 'still down' });
    } else {
      lines.push({ tone: 'good', phrase: `${e.label} unreachable ${shortDuration(e.resolvedMs - e.atMs)}`, names: [], detail: 'recovered' });
    }
  }

  const finished = by('finished');
  if (finished.length) {
    lines.push({
      tone: 'good',
      phrase: `${finished.length} ${pl(finished.length, groupNoun(finished))} finished`,
      names: namesOf(finished),
      detail: finished.length > MAX_NAMES ? `+${finished.length - MAX_NAMES} more` : '',
    });
  }

  const stalledResolved = by('stalled').filter((e) => e.resolvedMs !== null);
  if (stalledResolved.length) {
    lines.push({
      tone: 'good',
      phrase: `${stalledResolved.length} ${pl(stalledResolved.length, groupNoun(stalledResolved))} stalled`,
      names: namesOf(stalledResolved),
      detail: 'recovered',
    });
  }

  const recovered = by('recovered');
  if (recovered.length) {
    lines.push({
      tone: 'good',
      phrase: `${recovered.length} ${pl(recovered.length, groupNoun(recovered))} recovered from a stall`,
      names: namesOf(recovered),
      detail: '',
    });
  }

  for (const e of by('host_back')) {
    lines.push({ tone: 'good', phrase: `${e.label} back in reach`, names: [], detail: '' });
  }

  const started = by('started');
  if (started.length) {
    lines.push({
      tone: 'neutral',
      phrase: `${started.length} ${pl(started.length, groupNoun(started))} started`,
      names: namesOf(started),
      detail: started.length > MAX_NAMES ? `+${started.length - MAX_NAMES} more` : '',
    });
  }

  for (const [kind, verb] of [
    ['parked', 'parked'],
    ['resumed', 'resumed'],
  ] as const) {
    const list = by(kind);
    if (!list.length) continue;
    lines.push({
      tone: 'neutral',
      phrase: list.length === 1 ? `you ${verb}` : `you ${verb} ${list.length} agents`,
      names: namesOf(list),
      detail: '',
    });
  }

  for (const e of by('run_closed')) {
    lines.push({ tone: 'neutral', phrase: 'run closed', names: [], detail: e.label });
  }

  const overflow = lines.length - MAX_LINES;
  return overflow > 0 ? [...lines.slice(0, MAX_LINES), { tone: 'neutral' as const, phrase: `…and ${overflow} more`, names: [], detail: '' }] : lines;
}
