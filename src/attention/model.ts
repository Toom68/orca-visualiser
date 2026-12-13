import type { AgentNode, AgentState, VizState } from '../shared/contract';

/**
 * The attention model: what the instrument knows needs the user's eyes,
 * ordered by how loudly it should ask.
 *
 *   stalled  — node.stall is live; truth, cleared only when the stall clears
 *   failed   — state failed and not yet acknowledged
 *   mail     — unhandledMail > 0 at an unacknowledged count, or the node is
 *              `waiting` — normalize only emits waiting for a human question
 *              (waitingOnHuman / agentWait / blocked), so waiting IS the ask
 *   finished — transitioned working → done|idle since the last acknowledgment;
 *              a terminal that was never observed working never earns this
 *
 * Everything is memory-only and computed per snapshot, never per frame.
 */
export type AttentionKind = 'stalled' | 'failed' | 'mail' | 'finished';

/** Lower rank asks louder: a stall outranks a failure, which outranks mail. */
export const ATTENTION_RANK: Record<AttentionKind, number> = {
  stalled: 0,
  failed: 1,
  mail: 2,
  finished: 3,
};

export interface AttentionSignal {
  kind: AttentionKind;
  sinceMs: number;
}

export interface AttentionEntry extends AttentionSignal {
  id: string;
}

export interface NodeAttentionRecord {
  /** State seen on the previous snapshot; null for a node never seen before. */
  prevState: AgentState | null;
  /** Observed in `working` since the last finished attention fired — a done/idle
   *  transition only counts as finished while this latch is set. */
  worked: boolean;
  /** First ms unhandledMail was seen above zero; null while the box is empty. */
  mailSinceMs: number | null;
  /** unhandledMail count the user acknowledged; null while unacknowledged. */
  mailAckedCount: number | null;
  /** First ms the node sat in `waiting`; null outside a waiting stretch. */
  waitingSinceMs: number | null;
  waitingAcked: boolean;
  /** When the finished transition fired; null while no unspent finish is held. */
  finishedSinceMs: number | null;
  finishedAcked: boolean;
  /** When the failed state was first seen; null outside a failed state. */
  failedSinceMs: number | null;
  failedAcked: boolean;
}

export function emptyAttentionRecord(): NodeAttentionRecord {
  return {
    prevState: null,
    worked: false,
    mailSinceMs: null,
    mailAckedCount: null,
    waitingSinceMs: null,
    waitingAcked: false,
    finishedSinceMs: null,
    finishedAcked: false,
    failedSinceMs: null,
    failedAcked: false,
  };
}

const isRestState = (state: AgentState): boolean => state === 'done' || state === 'idle';

/**
 * Advance one node's record by one snapshot and return what it is asking for
 * now, if anything. Pure: the record goes in, the next record and the signal
 * come out.
 */
export function evaluateAttention(
  previous: NodeAttentionRecord | null | undefined,
  node: Pick<AgentNode, 'state' | 'stall' | 'unhandledMail'>,
  nowMs: number,
): { record: NodeAttentionRecord; signal: AttentionSignal | null } {
  const rec: NodeAttentionRecord = { ...(previous ?? emptyAttentionRecord()) };

  // The finished latch: the transition is the signal, not the state. A node
  // only "finished" if it was observed working first — an idle terminal that
  // never ran anything is quiet, not news.
  if (node.state === 'working') rec.worked = true;
  // A failure spends the work latch: settling to idle after a failure is the
  // aftermath of news already told, not a fresh finish.
  if (node.state === 'failed') rec.worked = false;
  const resting = isRestState(node.state);
  const wasResting = rec.prevState !== null && isRestState(rec.prevState);
  if (resting) {
    if (!wasResting && rec.worked) {
      rec.finishedSinceMs = nowMs;
      rec.finishedAcked = false;
      rec.worked = false;
    }
  } else {
    // Working, waiting or failed again — the last finish is spent history.
    rec.finishedSinceMs = null;
    rec.finishedAcked = false;
  }

  // Mail: count-addressed acknowledgment. The user acknowledged exactly the
  // mail count they saw; any change — more queued or some handled — is a new
  // thing worth looking at. An empty box fully re-arms the latch.
  if (node.unhandledMail === 0) {
    rec.mailSinceMs = null;
    rec.mailAckedCount = null;
  } else {
    if (rec.mailSinceMs === null) rec.mailSinceMs = nowMs;
    if (rec.mailAckedCount !== null && rec.mailAckedCount !== node.unhandledMail) rec.mailAckedCount = null;
  }
  // Question waiting: `waiting` is only emitted for human-blocked states, so
  // a waiting stretch is itself an ask. It re-arms each time the node leaves
  // and re-enters waiting — a new question is new news.
  if (node.state === 'waiting') {
    if (rec.waitingSinceMs === null) rec.waitingSinceMs = nowMs;
  } else {
    rec.waitingSinceMs = null;
    rec.waitingAcked = false;
  }

  // Failure re-arms as soon as the node leaves failed, so a second failure
  // asks again.
  if (node.state === 'failed') {
    if (rec.failedSinceMs === null) rec.failedSinceMs = nowMs;
  } else {
    rec.failedSinceMs = null;
    rec.failedAcked = false;
  }

  rec.prevState = node.state;

  // Priority evaluation, loudest first.
  let signal: AttentionSignal | null = null;
  if (node.stall) {
    signal = { kind: 'stalled', sinceMs: node.stall.sinceMs };
  } else if (node.state === 'failed' && !rec.failedAcked) {
    signal = { kind: 'failed', sinceMs: rec.failedSinceMs ?? nowMs };
  } else if (
    (node.unhandledMail > 0 && rec.mailAckedCount === null) ||
    (node.state === 'waiting' && !rec.waitingAcked)
  ) {
    const stamps = [node.unhandledMail > 0 ? rec.mailSinceMs : null, node.state === 'waiting' ? rec.waitingSinceMs : null].filter(
      (s): s is number => s !== null,
    );
    signal = { kind: 'mail', sinceMs: stamps.length ? Math.min(...stamps) : nowMs };
  } else if (rec.finishedSinceMs !== null && !rec.finishedAcked) {
    signal = { kind: 'finished', sinceMs: rec.finishedSinceMs };
  }
  return { record: rec, signal };
}

/** The loudest signal wins — what a collapsed chip or a group stands for. */
export function rollupAttention(signals: Iterable<AttentionSignal>): AttentionSignal | null {
  let best: AttentionSignal | null = null;
  for (const signal of signals) {
    if (!best || ATTENTION_RANK[signal.kind] < ATTENTION_RANK[best.kind]) best = signal;
  }
  return best;
}

/** What the "needs you" counter reports: the total, the loudest kind, the mix. */
export interface AttentionSummary {
  count: number;
  top: AttentionKind | null;
  parts: Record<AttentionKind, number>;
}

export function summarizeAttention(signals: Iterable<AttentionSignal>): AttentionSummary {
  const parts: Record<AttentionKind, number> = { stalled: 0, failed: 0, mail: 0, finished: 0 };
  let top: AttentionKind | null = null;
  let count = 0;
  for (const signal of signals) {
    parts[signal.kind] += 1;
    count += 1;
    if (top === null || ATTENTION_RANK[signal.kind] < ATTENTION_RANK[top]) top = signal.kind;
  }
  return { count, top, parts };
}

/**
 * Per-node attention across snapshots. The renderer feeds every VizState in;
 * selection calls acknowledge(); everything else is pure bookkeeping.
 */
export class AttentionTracker {
  private readonly records = new Map<string, NodeAttentionRecord>();
  /** Live signals keyed by node id; replaced on every update. */
  readonly signals = new Map<string, AttentionSignal>();

  private nodesById = new Map<string, Pick<AgentNode, 'state' | 'stall' | 'unhandledMail'>>();

  /** Recompute every signal from the latest snapshot. */
  update(state: Pick<VizState, 'agents' | 'coordinator'>, nowMs: number): Map<string, AttentionSignal> {
    const seen = new Set<string>();
    this.signals.clear();
    this.nodesById.clear();
    const all = state.coordinator ? [state.coordinator, ...state.agents] : state.agents;
    for (const node of all) {
      seen.add(node.id);
      this.nodesById.set(node.id, node);
      const { record, signal } = evaluateAttention(this.records.get(node.id), node, nowMs);
      this.records.set(node.id, record);
      if (signal) this.signals.set(node.id, signal);
    }
    for (const id of [...this.records.keys()]) {
      if (!seen.has(id)) this.records.delete(id);
    }
    return this.signals;
  }

  /**
   * Selecting a node acknowledges it: failed, mail and finished clear.
   * A stall is never acknowledged — it clears when the stall itself clears.
   */
  acknowledge(id: string): void {
    const rec = this.records.get(id);
    const node = this.nodesById.get(id);
    if (!rec || !node) {
      this.signals.delete(id);
      return;
    }
    if (node.state === 'failed') rec.failedAcked = true;
    if (node.unhandledMail > 0) rec.mailAckedCount = node.unhandledMail;
    if (node.state === 'waiting') rec.waitingAcked = true;
    if (rec.finishedSinceMs !== null) rec.finishedAcked = true;
    const current = this.signals.get(id);
    if (current && current.kind !== 'stalled') {
      // Re-evaluate: acknowledgment may expose a lower-priority signal.
      const { record, signal } = evaluateAttention(rec, node, 0);
      this.records.set(id, record);
      if (signal) this.signals.set(id, signal);
      else this.signals.delete(id);
    }
  }

  /** Priority itinerary for the director: loudest first, oldest wins ties. */
  ordered(): AttentionEntry[] {
    return [...this.signals.entries()]
      .map(([id, signal]) => ({ id, ...signal }))
      .sort((a, b) => ATTENTION_RANK[a.kind] - ATTENTION_RANK[b.kind] || a.sinceMs - b.sinceMs || a.id.localeCompare(b.id));
  }

  /** Count of nodes currently asking — hidden projects included; truth, not view. */
  get count(): number {
    return this.signals.size;
  }

  reset(): void {
    this.records.clear();
    this.signals.clear();
    this.nodesById.clear();
  }
}
