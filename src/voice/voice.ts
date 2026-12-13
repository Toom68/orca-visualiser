import type { AgentNode, HostState, VizEvent, VizState } from '../shared/contract';
import { kindName, modelLabel } from '../renderer/format';
import type { Bridge } from '../shared/contract';
import { detectVoiceEngine, type VoiceEngine } from './engine';

/**
 * The voice core. Decides what is announcement-worthy, composes terse copy,
 * dedups, rate limits and coalesces the queue — pure logic apart from the
 * injected speak sink, so every rule is unit-testable without a webview.
 */

export type AnnounceKind = 'done' | 'fail' | 'stall' | 'clear' | 'parked' | 'resumed' | 'focus' | 'host';

export interface Announcement {
  kind: AnnounceKind;
  agentId: string | null;
  /** Dedup identity — the same key inside the window is suppressed. */
  key: string;
  /** Pre-resolved display name for announcements with no agent (hosts). */
  detail: string | null;
}

export const VOICE_SETTLE_MS = 10_000;
export const VOICE_DEDUP_MS = 5 * 60_000;
export const VOICE_RATE_MS = 8_000;
export const VOICE_MAX_QUEUE = 3;
export const VOICE_DEFAULT_VOLUME = 0.8;

/** The announce-worthiness filter — the law on what may ever be spoken. */
export function announcementForEvent(ev: VizEvent): Announcement | null {
  switch (ev.tag) {
    case 'DONE':
      return { kind: 'done', agentId: ev.agentId, key: `done:${ev.agentId ?? ev.id}`, detail: null };
    case 'FAIL':
      return { kind: 'fail', agentId: ev.agentId, key: `fail:${ev.agentId ?? ev.id}`, detail: null };
    case 'STALL':
      return ev.type === 'stall_cleared'
        ? { kind: 'clear', agentId: ev.agentId, key: `clear:${ev.agentId ?? ev.id}`, detail: null }
        : { kind: 'stall', agentId: ev.agentId, key: `stall:${ev.agentId ?? ev.id}`, detail: null };
    case 'STATE': {
      // Only state changes that carry lifecycle meaning speak: the parked /
      // resumed / focus-failed events the app itself pushes. Attach, churn
      // and agent-removed STATE events stay silent.
      const text = ev.text.toLowerCase();
      const kind: AnnounceKind | null = text.includes('parked')
        ? 'parked'
        : text.includes('resumed')
          ? 'resumed'
          : text.includes('focus failed') || text.includes('cannot focus')
            ? 'focus'
            : null;
      return kind ? { kind, agentId: ev.agentId, key: `${kind}:${ev.agentId ?? ev.id}`, detail: null } : null;
    }
    default:
      return null;
  }
}

function nodeFor(state: VizState | null, id: string | null): AgentNode | null {
  if (!state || !id) return null;
  if (state.coordinator?.id === id) return state.coordinator;
  return state.agents.find((a) => a.id === id) ?? null;
}

/** Last path segment of the project's label — speech needs short names. */
function projectOf(node: AgentNode | null): string | null {
  const raw = node?.project ?? node?.repo ?? null;
  if (!raw) return null;
  const leaf = raw.split(/[\\/]/).filter(Boolean).pop() ?? raw;
  // Cap at three words / 24 chars: the whole utterance must stay terse.
  const clean = leaf.trim().split(/\s+/).slice(0, 3).join(' ');
  return clean ? (clean.length > 24 ? `${clean.slice(0, 23).trimEnd()}` : clean) : null;
}

/** "Worker" / "Coordinator" / "An agent" — the spoken subject for wheel nodes. */
function subjectWord(node: AgentNode | null): string {
  if (!node) return 'An agent';
  if (node.role === 'coordinator') return 'Coordinator';
  return 'Worker';
}

/** A short proper name for lifecycle ops, e.g. "Claude" or the model label. */
function shortName(node: AgentNode | null): string {
  if (!node) return 'Agent';
  const model = modelLabel(node);
  return model.length > 22 ? kindName(node.agent) : model;
}

/** Terse spoken copy for one announcement. ~8 words maximum, no exclamation. */
export function composeUtterance(ann: Announcement, state: VizState | null): string {
  const node = nodeFor(state, ann.agentId);
  const project = projectOf(node);
  const tail = project ? ` ${project}.` : '';
  switch (ann.kind) {
    case 'done':
      return `${subjectWord(node)} finished.${tail}`;
    case 'fail':
      return `${subjectWord(node)} failed.${tail}`;
    case 'stall':
      return `An agent is stuck${project ? ` in ${project}` : ''}.`;
    case 'clear':
      return `${subjectWord(node)} recovered.`;
    case 'parked':
      return `${shortName(node)} parked.`;
    case 'resumed':
      return `${shortName(node)} resumed.`;
    case 'focus':
      return 'Focus failed.';
    case 'host':
      return `${ann.detail ?? 'A host'} is unreachable.`;
  }
}

const NUM_WORDS = ['one', 'two', 'three', 'four', 'five', 'six'];
const numWord = (n: number): string => NUM_WORDS[n - 1] ?? String(n);

const KIND_FRAGMENT: Record<AnnounceKind, string> = {
  done: 'finished',
  fail: 'failed',
  stall: 'stuck',
  clear: 'recovered',
  parked: 'parked',
  resumed: 'resumed',
  focus: 'focus failed',
  host: 'unreachable',
};

/**
 * Coalescing: several pending announcements become one utterance. Same kind
 * merges on a count ("Two workers finished."); mixed kinds join counts.
 * Beyond the queue cap the whole backlog becomes one digest sentence.
 */
export function mergeUtterance(items: Announcement[], state: VizState | null): string {
  if (items.length === 0) return '';
  if (items.length === 1) return composeUtterance(items[0]!, state);
  if (items.length > VOICE_MAX_QUEUE) {
    const counts = new Map<AnnounceKind, number>();
    for (const item of items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
    const parts = [...counts.entries()].map(([kind, n]) => `${numWord(n)} ${KIND_FRAGMENT[kind]}`);
    const joined = parts.join(', ').replace(/^./, (c) => c.toUpperCase());
    return `Several updates. ${joined}.`;
  }
  const kinds = new Set(items.map((i) => i.kind));
  if (kinds.size === 1) {
    const kind = items[0]!.kind;
    const noun = kind === 'done' || kind === 'fail' ? 'workers' : kind === 'host' ? 'hosts' : 'agents';
    const verb = kind === 'host' ? 'are unreachable' : KIND_FRAGMENT[kind];
    return `${numWord(items.length)} ${noun} ${verb}.`.replace(/^./, (c) => c.toUpperCase());
  }
  const counts = new Map<AnnounceKind, number>();
  for (const item of items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
  const parts = [...counts.entries()].map(([kind, n]) => `${numWord(n)} ${KIND_FRAGMENT[kind]}`);
  return `${parts.join(', ')}.`.replace(/^./, (c) => c.toUpperCase());
}

export interface VoiceUiState {
  /** The user's switch — what the glyph shows. */
  enabled: boolean;
  volume: number;
  /** A backend actually exists (webspeech voices or the native bridge). */
  available: boolean;
  engine: 'webspeech' | 'bridge' | 'none';
}

export interface VoiceDeps {
  embed: boolean;
  bridge: Bridge | null;
  /** Reads the already-probed machine status so settings load without a re-poll. */
  machineSettings?: () => { voiceEnabled?: boolean | null; voiceVolume?: number | null } | null;
  now?: () => number;
  /** Test seam: skips engine detection entirely. */
  engine?: VoiceEngine;
  /** Test seam: inject the resolved enabled/volume instead of loading. */
  settings?: { enabled: boolean; volume: number };
  settleMs?: number;
  dedupMs?: number;
  rateMs?: number;
  onChange?: (ui: VoiceUiState) => void;
  onAnnounce?: (agentId: string | null) => void;
  schedule?: (fn: () => void, ms: number) => number;
  unschedule?: (id: number) => void;
}

export interface Voice {
  pushEvents(events: VizEvent[]): void;
  setState(state: VizState): void;
  setEnabled(enabled: boolean): void;
  setVolume(volume: number): void;
  uiState(): VoiceUiState;
  /** Test seam: run the drain immediately instead of waiting on the timer. */
  drain(): void;
  destroy(): void;
}

const VOICE_LS = 'ov:voice';
const noopEngine: VoiceEngine = { kind: 'none', speak: () => {}, cancel: () => {} };

export function createVoice(deps: VoiceDeps): Voice {
  const now = deps.now ?? (() => Date.now());
  const schedule = deps.schedule ?? ((fn, ms) => window.setTimeout(fn, ms));
  const unschedule = deps.unschedule ?? ((id) => window.clearTimeout(id));
  const startedAt = now();
  const settleUntil = startedAt + (deps.settleMs ?? VOICE_SETTLE_MS);
  const dedupMs = deps.dedupMs ?? VOICE_DEDUP_MS;
  const rateMs = deps.rateMs ?? VOICE_RATE_MS;

  let enabled = !deps.embed;
  let volume = VOICE_DEFAULT_VOLUME;
  let engine: VoiceEngine = noopEngine;
  let ready = false;
  let latest: VizState | null = null;
  let lastSpokeAt = Number.NEGATIVE_INFINITY;
  let timer: number | null = null;
  let destroyed = false;
  const spoken = new Map<string, number>();
  const queuedKeys = new Set<string>();
  const hostStates = new Map<string, HostState>();
  const queue: Announcement[] = [];

  const ls = {
    read(): { enabled?: boolean; volume?: number } {
      try {
        const raw = JSON.parse(localStorage.getItem(VOICE_LS) ?? '{}') as { enabled?: unknown; volume?: unknown };
        return {
          enabled: typeof raw.enabled === 'boolean' ? raw.enabled : undefined,
          volume: typeof raw.volume === 'number' && Number.isFinite(raw.volume) ? raw.volume : undefined,
        };
      } catch {
        return {};
      }
    },
    write() {
      try {
        localStorage.setItem(VOICE_LS, JSON.stringify({ enabled, volume }));
      } catch {
        /* storage unavailable */
      }
    },
  };

  const ui = (): VoiceUiState => ({ enabled, volume, available: engine.kind !== 'none', engine: engine.kind });
  const emit = (): void => deps.onChange?.(ui());

  const persist = (): void => {
    ls.write();
    const bridge = deps.bridge;
    if (!bridge?.saveMachineSettings) return;
    void bridge
      .machineSettings()
      .then((cur) => bridge.saveMachineSettings({ ...cur, voiceEnabled: enabled, voiceVolume: volume }))
      .catch(() => {});
  };

  let detecting: Promise<VoiceEngine> | null = null;
  /** Resolve a backend once, lazily — a muted-at-boot voice still finds one
   * the first time the user switches it on. */
  const ensureEngine = (): Promise<VoiceEngine> => {
    if (deps.engine) {
      engine = deps.engine;
      emit();
      return Promise.resolve(engine);
    }
    detecting ??= detectVoiceEngine(deps.bridge)
      .then((found) => {
        if (!destroyed) {
          engine = found;
          emit();
          pump();
        }
        return found;
      })
      .catch(() => noopEngine);
    return detecting;
  };

  const init = async (): Promise<void> => {
    if (deps.embed) {
      enabled = false;
      ready = true;
      emit();
      return;
    }
    if (deps.settings) {
      enabled = deps.settings.enabled;
      volume = deps.settings.volume;
    } else {
      const cached = ls.read();
      enabled = cached.enabled ?? true;
      volume = cached.volume ?? VOICE_DEFAULT_VOLUME;
      const snapshot = deps.machineSettings?.();
      const settings = snapshot ?? (deps.bridge ? await deps.bridge.machineSettings().catch(() => null) : null);
      if (settings) {
        if (typeof settings.voiceEnabled === 'boolean') enabled = settings.voiceEnabled;
        if (typeof settings.voiceVolume === 'number' && Number.isFinite(settings.voiceVolume)) volume = Math.min(1, Math.max(0, settings.voiceVolume));
      }
    }
    if (destroyed) return;
    ready = true;
    emit();
    if (enabled) void ensureEngine();
    pump();
  };

  const enqueue = (ann: Announcement, nowMs: number): void => {
    const last = spoken.get(ann.key);
    if (last !== undefined && nowMs - last < dedupMs) return;
    if (queuedKeys.has(ann.key)) return;
    queuedKeys.add(ann.key);
    queue.push(ann);
  };

  const drain = (): void => {
    timer = null;
    if (destroyed || !ready) return;
    if (!enabled || engine.kind === 'none') {
      queue.length = 0;
      queuedKeys.clear();
      return;
    }
    const items = queue.splice(0);
    if (items.length === 0) return;
    const nowMs = now();
    lastSpokeAt = nowMs;
    for (const item of items) {
      queuedKeys.delete(item.key);
      spoken.set(item.key, nowMs);
      deps.onAnnounce?.(item.agentId);
    }
    engine.speak(mergeUtterance(items, latest), volume);
  };

  const pump = (): void => {
    if (timer !== null || queue.length === 0 || destroyed) return;
    const nowMs = now();
    const readyAt = Math.max(nowMs + Math.max(0, rateMs - (nowMs - lastSpokeAt)), settleUntil);
    timer = schedule(drain, Math.max(0, readyAt - nowMs));
  };

  void init();

  return {
    pushEvents(events) {
      if (deps.embed) return;
      const nowMs = now();
      for (const ev of events) {
        // Nothing speaks before the machine settles; replayed/backfilled
        // events carry their own atMs and never reach the queue.
        if (ev.atMs < settleUntil) continue;
        const ann = announcementForEvent(ev);
        if (ann) enqueue(ann, nowMs);
      }
      pump();
    },
    setState(state) {
      latest = state;
      if (deps.embed) return;
      const nowMs = now();
      for (const host of state.hosts) {
        const prev = hostStates.get(host.id);
        hostStates.set(host.id, host.state);
        if (host.local || host.id === 'local') continue;
        if (prev && prev !== 'unreachable' && host.state === 'unreachable' && nowMs >= settleUntil) {
          enqueue({ kind: 'host', agentId: null, key: `host:${host.id}`, detail: host.name || 'A host' }, nowMs);
        }
      }
      pump();
    },
    setEnabled(next) {
      if (deps.embed) return;
      enabled = next;
      if (next && engine.kind === 'none') void ensureEngine();
      if (!next) {
        queue.length = 0;
        queuedKeys.clear();
        if (timer !== null) {
          unschedule(timer);
          timer = null;
        }
        engine.cancel();
      }
      persist();
      emit();
    },
    setVolume(next) {
      volume = Math.min(1, Math.max(0, next));
      persist();
      emit();
    },
    uiState: ui,
    drain,
    destroy() {
      destroyed = true;
      if (timer !== null) unschedule(timer);
      queue.length = 0;
      queuedKeys.clear();
      engine.cancel();
    },
  };
}
