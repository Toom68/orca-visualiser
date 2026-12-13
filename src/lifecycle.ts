import type { AgentNode, LifecycleRequest, LifecycleResult, VizState } from './shared/contract';

export type NotifyStatus = 'pending' | 'sent' | 'failed' | 'skipped';

export interface ParkedAgent {
  /** Snapshot of the node as last seen live; the ghost survives the agent leaving live views. */
  node: AgentNode;
  parkedAtMs: number;
  terminal: string;
  worktreePath: string | null;
  sessionId: string | null;
  dispatchIds: string[];
  runId: string | null;
  notify: NotifyStatus;
  notifyError: string | null;
  lastError: string | null;
}

export type LifecycleAction =
  | { kind: 'park'; agentId: string }
  | { kind: 'resume'; agentId: string }
  | { kind: 'dismiss'; agentId: string }
  | { kind: 'toggleGhosts' };

/**
 * The talk-back input's view: where a message will land, or the honest
 * reason it can't. Rendered for a selected node whenever the build ships a
 * talk-back surface (live app only — the embed never gets one).
 */
export interface TalkbackView {
  visible: boolean;
  /** Resolved orca address (dispatch:/run:), null when no channel exists. */
  target: string | null;
  /** Environment the send runs against: 'local' or a paired env id. */
  environment: string | null;
  /** Honest reason the input is disabled; null while sendable. */
  disabledReason: string | null;
  sending: boolean;
  lastResult: 'sent' | 'failed' | null;
  lastError: string | null;
}

const DISABLED_TALKBACK: TalkbackView = {
  visible: false,
  target: null,
  environment: null,
  disabledReason: null,
  sending: false,
  lastResult: null,
  lastError: null,
};

export interface LifecycleView {
  /** Lifecycle control only exists in live mode with a native bridge. */
  enabled: boolean;
  phase: 'none' | 'live' | 'parked';
  canPark: boolean;
  canResume: boolean;
  canDismiss: boolean;
  /** Honest reason an action is unavailable. */
  parkReason: string | null;
  resumeReason: string | null;
  busy: boolean;
  error: string | null;
  notify: NotifyStatus | null;
  notifyError: string | null;
  hiddenCount: number;
  showHidden: boolean;
  talkback: TalkbackView;
}

const DISABLED_VIEW: LifecycleView = {
  enabled: false,
  phase: 'none',
  canPark: false,
  canResume: false,
  canDismiss: false,
  parkReason: null,
  resumeReason: null,
  busy: false,
  error: null,
  notify: null,
  notifyError: null,
  hiddenCount: 0,
  showHidden: false,
  talkback: DISABLED_TALKBACK,
};

/** The canned quick-nudge: one gesture, instrument-voiced. */
export const NUDGE_SUBJECT = 'status check';
export const NUDGE_BODY = 'One-line status, please — what are you working on, and is anything blocked?';

export interface TalkbackAddress {
  target: string;
  environment: string;
}

/**
 * Where a typed message lands. The most specific address wins — the node's
 * own dispatch — and a run-scoped node (worker or the run's coordinator)
 * falls back to the run's mailbox, which is the coordinator's honest
 * channel. A satellite with no dispatch id has no channel at all: callers
 * show the input disabled rather than fake-sending.
 */
export function talkbackAddress(node: AgentNode, runId: string | null): TalkbackAddress | null {
  const environment = node.hostId && node.hostId !== 'local' ? node.hostId : 'local';
  const dispatch = node.dispatchIds[0];
  if (dispatch) return { target: `dispatch:${dispatch}`, environment };
  if (runId && node.role !== 'agent') return { target: `run:${runId}`, environment };
  return null;
}

/**
 * Per-run record of agents the user parked or dismissed. Memory only — dismiss
 * choices are deliberately not persisted across app runs.
 *
 * The ledger sits between the collector and the renderer: `apply()` overlays
 * ghosts onto each emitted VizState, so the wheel, RAM list, HUD counts and
 * selection all see the same honest picture (parked nodes are still there,
 * still selectable, just dead in the density language).
 */
export class LifecycleLedger {
  enabled = false;
  /** Set by the app: the embed build gets no talk-back surface at all. */
  talkback = false;
  showHidden = false;
  private parked = new Map<string, ParkedAgent>();
  private dismissed = new Set<string>();
  private busy = false;
  private lastError: { agentId: string; message: string } | null = null;
  private sends = new Map<string, { sending: boolean; result: 'sent' | 'failed' | null; error: string | null }>();

  entry(agentId: string): ParkedAgent | undefined {
    return this.parked.get(agentId);
  }

  isBusy(): boolean {
    return this.busy;
  }

  setBusy(busy: boolean): void {
    this.busy = busy;
  }

  setError(agentId: string, message: string | null): void {
    this.lastError = message ? { agentId, message } : null;
    const entry = this.parked.get(agentId);
    if (entry) entry.lastError = message;
  }

  markParked(node: AgentNode, runId: string | null, atMs: number): ParkedAgent {
    const entry: ParkedAgent = {
      node: { ...node, state: 'parked', memoryBytes: 0, cpuPercent: 0, stall: null },
      parkedAtMs: atMs,
      terminal: node.terminal ?? '',
      worktreePath: node.worktreePath ?? null,
      sessionId: node.devinSessionId ?? null,
      dispatchIds: node.dispatchIds ? [...node.dispatchIds] : [],
      runId,
      notify: 'skipped',
      notifyError: null,
      lastError: null,
    };
    this.parked.set(node.id, entry);
    this.dismissed.delete(node.id);
    this.lastError = null;
    return entry;
  }

  setNotify(agentId: string, notify: NotifyStatus, error: string | null = null): void {
    const entry = this.parked.get(agentId);
    if (!entry) return;
    entry.notify = notify;
    entry.notifyError = error;
  }

  /** Called when the resume command succeeded; the ghost leaves the ring. */
  clearParked(agentId: string): void {
    this.parked.delete(agentId);
    this.dismissed.delete(agentId);
  }

  dismiss(agentId: string): void {
    if (this.parked.has(agentId)) this.dismissed.add(agentId);
  }

  setShowHidden(show: boolean): void {
    this.showHidden = show;
  }

  setSend(agentId: string, patch: { sending?: boolean; result?: 'sent' | 'failed' | null; error?: string | null }): void {
    const cur = this.sends.get(agentId) ?? { sending: false, result: null, error: null };
    this.sends.set(agentId, { ...cur, ...patch });
  }

  sendState(agentId: string): { sending: boolean; result: 'sent' | 'failed' | null; error: string | null } | undefined {
    return this.sends.get(agentId);
  }

  parkedCount(): number {
    return this.parked.size;
  }

  hiddenCount(): number {
    let n = 0;
    for (const id of this.dismissed) if (this.parked.has(id)) n++;
    return n;
  }

  /**
   * Overlay parked/dismissed bookkeeping onto a freshly collected state.
   * Parked agents stay on the ring as x-marked ghosts — zero RAM, sparse
   * density, no stall alarm — even once Orca stops listing them live.
   * Dismissed ghosts are filtered out until `showHidden` is set.
   */
  apply(state: VizState): VizState {
    if (this.parked.size === 0) return state;
    const agents: AgentNode[] = [];
    const seen = new Set<string>();
    for (const node of state.agents) {
      seen.add(node.id);
      const entry = this.parked.get(node.id);
      if (entry && this.dismissed.has(node.id) && !this.showHidden) continue;
      if (entry) {
        entry.node = { ...node, state: 'parked', memoryBytes: 0, cpuPercent: 0, stall: null };
        agents.push(entry.node);
      } else {
        agents.push(node);
      }
    }
    for (const entry of this.parked.values()) {
      if (seen.has(entry.node.id)) continue;
      if (this.dismissed.has(entry.node.id) && !this.showHidden) continue;
      agents.push(entry.node);
    }

    let running = 0;
    let total = 0;
    let runningInRun = 0;
    let totalInRun = 0;
    for (const a of agents) {
      if (a.role === 'coordinator') continue;
      total++;
      const live = a.state === 'working' || a.state === 'waiting' || a.state === 'idle';
      if (live) running++;
      if (a.role === 'worker') {
        totalInRun++;
        if (live) runningInRun++;
      }
    }
    return {
      ...state,
      agents,
      stats: { ...state.stats, agentsRunning: running, agentsTotal: total, agentsRunningInRun: runningInRun, agentsTotalInRun: totalInRun },
    };
  }

  /**
   * What the talk-back input shows for the selected node. Computed even when
   * lifecycle is disabled: the input renders in every mode that has the
   * surface, honestly disabled with the reason it can't send.
   */
  private talkbackViewFor(state: VizState | null, agentId: string | null): TalkbackView {
    if (!this.talkback || !state || !agentId) return DISABLED_TALKBACK;
    const node = state.agents.find((a) => a.id === agentId) ?? (state.coordinator?.id === agentId ? state.coordinator : null);
    if (!node) return DISABLED_TALKBACK;
    const send = this.sends.get(agentId);
    const base = {
      visible: true,
      sending: send?.sending ?? false,
      lastResult: send?.result ?? null,
      lastError: send?.error ?? null,
    };
    if (!this.enabled) {
      const reason = state.mode === 'live' ? 'no Orca bridge — talk-back needs the desktop app' : `${state.mode} data — no live channels`;
      return { ...base, target: null, environment: null, disabledReason: reason };
    }
    const address = talkbackAddress(node, state.run?.id ?? null);
    if (!address) {
      return {
        ...base,
        target: null,
        environment: null,
        disabledReason: "no orchestration channel — this terminal isn't a managed agent",
      };
    }
    return { ...base, target: address.target, environment: address.environment, disabledReason: null };
  }

  /** What the shell panel shows for the currently selected node. */
  viewFor(state: VizState | null, agentId: string | null): LifecycleView {
    const talkback = this.talkbackViewFor(state, agentId);
    if (!this.enabled) return { ...DISABLED_VIEW, talkback };
    const node = agentId && state ? state.agents.find((a) => a.id === agentId) ?? null : null;
    const entry = agentId ? this.parked.get(agentId) : undefined;
    const hidden = this.hiddenCount();
    const base = {
      ...DISABLED_VIEW,
      enabled: true,
      busy: this.busy,
      hiddenCount: hidden,
      showHidden: this.showHidden,
      talkback,
    };
    if (entry) {
      const resumable = Boolean(entry.sessionId && entry.worktreePath);
      return {
        ...base,
        phase: 'parked',
        canResume: resumable,
        resumeReason: resumable ? null : 'no resumable session on record',
        canDismiss: !this.dismissed.has(agentId!),
        error: entry.lastError ?? (this.lastError?.agentId === agentId ? this.lastError.message : null),
        notify: entry.notify,
        notifyError: entry.notifyError,
      };
    }
    if (!node) return base;
    const canPark = Boolean(node.terminal);
    return {
      ...base,
      phase: 'live',
      canPark,
      parkReason: canPark ? null : 'no terminal handle to park',
      error: this.lastError?.agentId === agentId ? this.lastError.message : null,
    };
  }
}

export type LifecycleBridge = (req: LifecycleRequest) => Promise<LifecycleResult>;

export interface ParkPrompt {
  title: string;
  body: string;
  actionLabel: string;
}

/**
 * What the park confirm step says. Honest about the two things that matter:
 * whether the agent looks mid-work (the turn is interrupted) and whether the
 * session is resumable from here.
 */
export function parkPrompt(node: AgentNode, label: string): ParkPrompt {
  const midWork = node.state === 'working';
  const resumable = Boolean(node.devinSessionId && node.worktreePath);
  return {
    title: `park ${label}?`,
    body: `${midWork ? 'It appears mid-work — parking interrupts the in-flight turn. ' : ''}Parking closes the agent's terminal. ${resumable ? 'Its Devin session stays resumable from this panel.' : 'Its session may not be resumable.'} Nothing is typed to the agent.`,
    actionLabel: 'park',
  };
}

export interface ParkDeps {
  ledger: LifecycleLedger;
  lifecycle: LifecycleBridge;
  node: AgentNode;
  runId: string | null;
  label: string;
  /** The deliberate confirm step; resolves false on cancel/Escape. */
  confirm: (prompt: ParkPrompt) => Promise<boolean>;
  now?: () => number;
  /** Fired whenever the ledger changes so the UI can re-render. */
  onChange?: () => void;
}

export type LifecycleOutcome = 'cancelled' | 'parked' | 'resumed' | 'failed' | 'skipped';

/**
 * The park flow: confirm → close the terminal → ghost the node → notify the
 * owning run's orchestrator with a non-waking status mail. One lifecycle op at
 * a time; a second request while one is in flight is skipped.
 */
export async function parkAgent(deps: ParkDeps): Promise<LifecycleOutcome> {
  const { ledger, lifecycle, node } = deps;
  if (ledger.isBusy() || !node.terminal) return 'skipped';
  if (!(await deps.confirm(parkPrompt(node, deps.label)))) return 'cancelled';
  ledger.setBusy(true);
  deps.onChange?.();
  try {
    const res = await lifecycle({ op: 'park', terminal: node.terminal });
    if (!res.ok) {
      ledger.setError(node.id, res.error ?? 'park failed');
      return 'failed';
    }
    const entry = ledger.markParked(node, deps.runId, (deps.now ?? Date.now)());
    if (entry.runId) {
      ledger.setNotify(node.id, 'pending');
      deps.onChange?.();
      const dispatchId = entry.dispatchIds[0];
      lifecycle({ op: 'notifyParked', runId: entry.runId, agent: deps.label, ...(dispatchId ? { dispatchId } : {}) })
        .then((r) => ledger.setNotify(node.id, r.ok ? 'sent' : 'failed', r.error ?? null))
        .catch((error) => ledger.setNotify(node.id, 'failed', error instanceof Error ? error.message : String(error)))
        .finally(() => deps.onChange?.());
    }
    return 'parked';
  } catch (error) {
    ledger.setError(node.id, error instanceof Error ? error.message : String(error));
    return 'failed';
  } finally {
    ledger.setBusy(false);
    deps.onChange?.();
  }
}

export interface ResumeDeps {
  ledger: LifecycleLedger;
  lifecycle: LifecycleBridge;
  agentId: string;
  onChange?: () => void;
}

/**
 * Resume a parked ghost: a fresh terminal opens in its worktree running
 * `devin --resume <session>`. On success the ghost leaves the ledger — the
 * resumed agent rejoins the ring as a live node on its own.
 */
export async function resumeAgent(deps: ResumeDeps): Promise<LifecycleOutcome> {
  const { ledger, lifecycle, agentId } = deps;
  const entry = ledger.entry(agentId);
  if (ledger.isBusy() || !entry || !entry.sessionId || !entry.worktreePath) return 'skipped';
  ledger.setBusy(true);
  deps.onChange?.();
  try {
    const res = await lifecycle({ op: 'resume', worktreePath: entry.worktreePath, sessionId: entry.sessionId });
    if (!res.ok) {
      ledger.setError(agentId, res.error ?? 'resume failed');
      return 'failed';
    }
    ledger.clearParked(agentId);
    return 'resumed';
  } catch (error) {
    ledger.setError(agentId, error instanceof Error ? error.message : String(error));
    return 'failed';
  } finally {
    ledger.setBusy(false);
    deps.onChange?.();
  }
}

export type TalkbackOutcome = 'sent' | 'failed' | 'skipped';

export interface TalkbackDeps {
  ledger: LifecycleLedger;
  lifecycle: LifecycleBridge;
  node: AgentNode;
  runId: string | null;
  subject: string;
  body: string;
  onChange?: () => void;
}

/**
 * Talk-back: mail the selected agent through the orchestration channel.
 * Unlike park this takes no confirm — the write is a message, not a state
 * change — but it shares the discipline: address resolved from real node
 * data, no send while one is in flight, empty text never sends.
 */
export async function sendTalkback(deps: TalkbackDeps): Promise<TalkbackOutcome> {
  const { ledger, lifecycle, node } = deps;
  const address = talkbackAddress(node, deps.runId);
  const subject = deps.subject.trim();
  const body = deps.body.trim();
  if (!address || !subject || !body || ledger.sendState(node.id)?.sending) return 'skipped';
  ledger.setSend(node.id, { sending: true, result: null, error: null });
  deps.onChange?.();
  try {
    const res = await lifecycle({
      op: 'message',
      target: address.target,
      subject,
      body,
      ...(address.environment !== 'local' ? { environment: address.environment } : {}),
    });
    ledger.setSend(node.id, { sending: false, result: res.ok ? 'sent' : 'failed', error: res.ok ? null : res.error });
    return res.ok ? 'sent' : 'failed';
  } catch (error) {
    ledger.setSend(node.id, {
      sending: false,
      result: 'failed',
      error: error instanceof Error ? error.message : String(error),
    });
    return 'failed';
  } finally {
    deps.onChange?.();
  }
}
