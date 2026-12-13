import {
  CONTRACT_VERSION,
  PERSON_NODE_ID,
  type AgentKind,
  type AgentNode,
  type AgentState,
  type BranchNode,
  type FeedTag,
  type Marker,
  type MessageEdge,
  type RamPoint,
  type Report,
  type RunInfo,
  type SourceName,
  type SourceStatus,
  type StreamMessage,
  type TaskInfo,
  type ToolCounts,
  type VizEvent,
  type VizSource,
  type VizState,
} from '../shared/contract';

export interface StressOptions {
  /** Worker count. Default 15. */
  agents?: number;
  /** Branch count. Default 24. */
  branches?: number;
  /** PRNG seed. */
  seed?: number;
  /** Target message rate. Default 3 per second. */
  messagesPerSecond?: number;
  /** Sources to report as unreachable, to exercise the health indicator. */
  failSources?: SourceName[];
  /** Force the paired remote host into its unreachable window for the whole run. */
  remoteDown?: boolean;
  /** Add a pool of idle terminals pooled across projects + unattributed ones. */
  dense?: boolean;
}

const GB = 1024 ** 3;
const STEP_MS = 250;
const SNAPSHOT_EVERY = 2;

const MODELS: { agent: AgentKind; model: string }[] = [
  { agent: 'devin', model: 'SWE-2.1 Max' },
  { agent: 'devin', model: 'SWE-2.1 Fast' },
  { agent: 'claude', model: 'Claude Sonnet 5.5 High' },
  { agent: 'claude', model: 'Claude Opus 5.5 High' },
  { agent: 'codex', model: 'GPT-5.5 Codex' },
  { agent: 'devin', model: 'SWE-2.1 Max' },
  { agent: 'claude', model: 'Claude Sonnet 5.5' },
];

const TASKS = [
  'Collector: parse orca inbox',
  'Bridge: tauri read_source',
  'Wheel renderer',
  'Feed animations',
  'RAM candles',
  'Record mode',
  'Stall detector tests',
  'Demo fixtures replay',
  'Updater signing',
  'Windows installer',
  'Mac notarisation',
  'Contract review',
  'Git stats worker',
  'Devin usage totals',
  'CSP audit',
  'Glass controls',
  'README screenshots',
  'Perf pass 60 fps',
  'Spend estimate model',
  'Branch churn arcs',
  'Reduced motion pass',
  'Window state restore',
  'Source health chips',
  'Portrait layout',
];

const BRANCH_PREFIX = ['feat', 'fix', 'perf', 'chore', 'docs', 'test'];
const BRANCH_TOPIC = [
  'collector-live',
  'tauri-bridge',
  'wheel-renderer',
  'hud-panels',
  'feed-tail',
  'ram-candles',
  'record-mode',
  'stall-ring',
  'demo-replay',
  'updater',
  'win-installer',
  'mac-notarize',
  'git-stats',
  'usage-totals',
  'csp-audit',
  'glass-controls',
  'readme-shots',
  'fps-budget',
  'spend-est',
  'branch-arcs',
  'reduced-motion',
  'window-state',
  'source-health',
  'portrait-layout',
  'icon-set',
  'release-notes',
];

const QUESTIONS = [
  'Should the ring order follow dispatch time?',
  'Contract has no cost field per branch, skip it?',
  'Two worktrees touch the same file, which wins?',
  'Is n/a the right label for a null stat?',
  'Can I bump the vite pin for this?',
];

const COMMIT_SUBJECTS = [
  'Cache glow sprites per colour',
  'Tween counters instead of jumping',
  'Add stall callout near the node',
  'Handle null linesAdded on tokens',
  'Pool spark particles',
  'Fix off-by-one in candle buckets',
  'Respect prefers-reduced-motion',
  'Debounce resize observer',
  'Cap feed DOM to visible rows',
  'Use tabular figures for stats',
];

const STALL_DETAILS: { kind: 'stuck_starting' | 'unverifiable_with_mail' | 'mail_undelivered'; make: (m: number) => string }[] = [
  { kind: 'mail_undelivered', make: (m) => `mail queued ${m} min, agent idle` },
  { kind: 'stuck_starting', make: (m) => `starting for ${m} min, no output` },
  { kind: 'unverifiable_with_mail', make: (m) => `unverifiable for ${m} min, ${1 + (m % 3)} unread` },
];

type Rng = () => number;

const mulberry32 = (seed: number): Rng => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const hashString = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
};

const RUNS: RunInfo[] = [
  { id: 'run_stress_a1', objective: 'Ship the Orca Visualiser: collector, bridge and renderer' },
  { id: 'run_stress_b2', objective: 'Harden the Windows installer and auto-update path' },
  { id: 'run_stress_c3', objective: 'Council review of the ram-borrower repository' },
];

/** The paired remote host the stress sim drops and rejoins periodically. */
const REMOTE_HOST_ID = 'env-downstairs';
const REMOTE_HOST_NAME = 'downstairs';
/** A paired host that never answers — its lane stays honestly empty. */
const DEAD_HOST_ID = 'env-attic';
const DEAD_HOST_NAME = 'attic';
const REMOTE_CYCLE_MS = 150_000;
const REMOTE_DOWN_MS = 38_000;

interface Worker {
  node: AgentNode;
  phaseUntil: number;
  nextState: AgentState;
  branchIds: string[];
  taskId: string;
  stallUntil: number;
  shell: string[];
  shellDropped: number;
  shellDirty: boolean;
}

const emptyTools = (): ToolCounts => ({ edit: 0, exec: 0, search: 0, other: 0 });

export function createStressSource(opts: StressOptions = {}): VizSource {
  const workerCount = Math.max(0, Math.min(40, Math.round(opts.agents ?? 15)));
  const branchCount = Math.max(0, Math.min(80, Math.round(opts.branches ?? 24)));
  const baseSeed = opts.seed ?? 20260711;
  const msgRate = opts.messagesPerSecond ?? 3;
  const failSources = new Set<SourceName>(opts.failSources ?? []);
  const forceRemoteDown = opts.remoteDown === true;
  const dense = opts.dense === true;

  let emit: ((msg: StreamMessage) => void) | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let pinned: string | null = null;
  let rng: Rng = mulberry32(baseSeed);

  let seq = 0;
  let step = 0;
  let run: RunInfo = RUNS[0]!;
  let coordinator: AgentNode;
  let workers: Worker[] = [];
  let satellites: AgentNode[] = [];
  let branches: BranchNode[] = [];
  let tasks: TaskInfo[] = [];
  let messages: MessageEdge[] = [];
  let ramSeries: RamPoint[] = [];
  let remoteSeries: RamPoint[] = [];
  let remoteLastOkAt = 0;
  let remoteLastRamAt = 0;
  let markers: Marker[] = [];
  let latestReport: Report | null = null;
  let recentSends: number[] = [];
  let completed = 0;
  let failed = 0;
  let pendingEvents: VizEvent[] = [];
  let nextStallAt = 0;
  let ramPhase = 0;
  let lastRamAt = 0;
  let selectedId: string | null = null;
  let shellTick = 0;

  const shellLog = (w: Worker, line: string): void => {
    w.shell.push(line);
    if (w.shell.length > 400) {
      const drop = w.shell.length - 400;
      w.shell.splice(0, drop);
      w.shellDropped += drop;
    }
    w.shellDirty = true;
  };

  const emitShell = (now: number, force = false): void => {
    if (!emit || !selectedId) return;
    shellTick += 1;
    const w = workers.find((worker) => worker.node.id === selectedId);
    if (!w) {
      const sat = satellites.find((s) => s.id === selectedId);
      const coord = selectedId === coordinator.id;
      if (sat || coord || force) {
        emit({
          kind: 'shell',
          shell: { agentId: selectedId, terminal: null, status: 'none', lines: [], truncated: false, atMs: now, detail: 'this agent has no terminal' },
        });
      }
      return;
    }
    if (!force && !w.shellDirty && shellTick % 8 !== 0) return;
    w.shellDirty = false;
    const settled = w.node.state === 'done' || w.node.state === 'failed';
    emit({
      kind: 'shell',
      shell: {
        agentId: selectedId,
        terminal: w.node.terminal,
        status: settled ? 'exited' : 'running',
        lines: w.shell.slice(-260),
        truncated: w.shellDropped > 0,
        atMs: now,
        detail: settled ? 'terminal exited' : null,
      },
    });
  };

  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rng() * arr.length)]!;
  const between = (lo: number, hi: number): number => lo + rng() * (hi - lo);
  const poisson = (lambda: number): number => {
    const l = Math.exp(-lambda);
    let k = 0;
    let p = 1;
    do {
      k++;
      p *= rng();
    } while (p > l && k < 12);
    return k - 1;
  };

  const baseNode = (id: string, role: AgentNode['role'], agent: AgentKind, model: string | null, now: number): AgentNode => ({
    id,
    role,
    agent,
    model,
    title: null,
    state: 'idle',
    rawState: null,
    liveness: 'live',
    host: 'local',
    hostId: 'local',
    repo: 'orca-visualiser',
    project: 'orca-visualiser',
    workspace: null,
    worktreeId: null,
    worktreePath: null,
    branch: null,
    terminal: `term_${id}`,
    paneKey: null,
    devinSessionId: null,
    dispatchIds: [],
    taskIds: [],
    currentTaskTitle: null,
    lastMessage: null,
    updatedAtMs: now,
    startedAtMs: now,
    memoryBytes: null,
    cpuPercent: null,
    tools: null,
    tokens: null,
    spendUsd: null,
    unhandledMail: 0,
    stall: null,
  });

  const pushEvent = (partial: Omit<VizEvent, 'id' | 'seq'>): void => {
    seq += 1;
    pendingEvents.push({ id: `stress-${seq}`, seq, ...partial });
  };

  const pushMarker = (m: Marker): void => {
    markers.push(m);
    if (markers.length > 60) markers = markers.slice(-60);
  };

  const sendMessage = (type: string, tag: FeedTag, from: AgentNode, to: AgentNode, subject: string, now: number): void => {
    const id = `msg_${seq + 1}`;
    messages.push({
      id,
      type,
      fromId: from.id,
      toId: to.id,
      fromRaw: from.terminal ?? from.id,
      toRaw: to.terminal ?? to.id,
      subject,
      preview: subject,
      handled: true,
      priority: null,
      atMs: now,
    });
    if (messages.length > 30) messages = messages.slice(-30);
    recentSends.push(now);
    pushEvent({ atMs: now, type: 'message_sent', tag, agentId: from.id, targetId: to.id, text: subject, messageId: id });
    const owner = workers.find((worker) => worker.node.id === from.id);
    if (owner) shellLog(owner, `→ ${type} ${to.id}: ${subject}`);
  };

  const assignTask = (w: Worker, now: number): void => {
    const inUse = new Set(tasks.filter((t) => t.status === 'running' || t.status === 'pending').map((t) => t.title));
    const free = TASKS.filter((t) => !inUse.has(t));
    const title = pick(free.length ? free : TASKS);
    w.node.currentTaskTitle = title;
    w.node.title = title;
    w.node.taskIds = [w.taskId];
    w.node.startedAtMs = now;
    const existing = tasks.find((t) => t.id === w.taskId);
    if (existing) {
      existing.title = title;
      existing.status = 'running';
    }
    shellLog(w, `$ task assigned: ${title}`);
  };

  const setState = (w: Worker, state: AgentState, now: number, announce = true): void => {
    if (w.node.state === state) return;
    const prev = w.node.state;
    w.node.state = state;
    w.node.rawState = state;
    w.node.updatedAtMs = now;
    if (announce) {
      pushEvent({ atMs: now, type: 'state_changed', tag: 'STATE', agentId: w.node.id, targetId: null, text: `${prev} → ${state}` });
      shellLog(w, `── ${prev} → ${state}`);
    }
  };

  const scheduleWork = (w: Worker, now: number): void => {
    const roll = rng();
    w.phaseUntil = now + between(14000, 48000);
    w.nextState = roll < 0.12 ? 'failed' : roll < 0.3 ? 'waiting' : 'done';
  };

  const reset = (seedSalt: number): void => {
    rng = mulberry32(baseSeed ^ seedSalt);
    seq = 0;
    step = 0;
    const now = Date.now();
    coordinator = baseNode('coord', 'coordinator', 'claude', 'Claude Opus 5.5 High', now);
    coordinator.state = 'working';
    coordinator.title = run.objective;
    coordinator.currentTaskTitle = run.objective;
    workers = [];
    tasks = [];
    messages = [];
    markers = [];
    latestReport = null;
    recentSends = [];
    completed = 0;
    failed = 0;
    pendingEvents = [];
    nextStallAt = now + 12000;

    for (let i = 0; i < workerCount; i++) {
      const m = MODELS[i % MODELS.length]!;
      const id = `w${String(i + 1).padStart(2, '0')}`;
      const node = baseNode(id, 'worker', m.agent, m.model, now - Math.floor(between(20000, 300000)));
      node.tools = emptyTools();
      node.tokens = { input: Math.floor(between(2e4, 4e5)), output: Math.floor(between(2e3, 6e4)), cacheRead: Math.floor(between(1e5, 2e6)), cacheWrite: Math.floor(between(1e4, 2e5)) };
      node.memoryBytes = Math.floor(between(0.3, 1.1) * GB);
      node.cpuPercent = between(1, 40);
      const taskId = `task_${String(i + 1).padStart(3, '0')}`;
      const w: Worker = {
        node,
        phaseUntil: 0,
        nextState: 'done',
        branchIds: [],
        taskId,
        stallUntil: 0,
        shell: [`$ orca agent start --dispatch ctx_${id}`, `model ${m.model}`, 'Reading the brief…'],
        shellDropped: 0,
        shellDirty: true,
      };
      tasks.push({ id: taskId, title: '', status: 'pending', dispatchId: `ctx_${id}`, agentId: id });
      node.dispatchIds = [`ctx_${id}`];
      assignTask(w, now);
      const start = rng();
      if (start < 0.78) {
        node.state = 'working';
        scheduleWork(w, now - Math.floor(between(0, 10000)));
        w.phaseUntil = now + between(3000, 40000);
      } else if (start < 0.88) {
        node.state = 'idle';
        w.phaseUntil = now + between(2000, 12000);
        w.nextState = 'working';
      } else {
        node.state = 'waiting';
        w.phaseUntil = now + between(2000, 9000);
        w.nextState = 'working';
      }
      node.rawState = node.state;
      workers.push(w);
    }

    satellites = [];
    const SATELLITE_SPECS: { title: string; agent: AgentKind; model: string | null; state: AgentState; project: string; branch: string }[] = [
      { title: 'Polish github profile', agent: 'devin', model: 'SWE-2.1 Fast', state: 'working', project: 'project-portfolio', branch: 'main' },
      { title: 'Council review', agent: 'claude', model: 'Claude Sonnet 5.5', state: 'idle', project: 'ram-borrower', branch: 'review' },
      { title: 'Roblox data check', agent: 'devin', model: 'SWE-2.1 Fast', state: 'working', project: 'profitroblox', branch: 'anchovy' },
      { title: 'Portfolio captions', agent: 'codex', model: null, state: 'working', project: 'project-portfolio', branch: 'main' },
      { title: 'Anchovy scrape', agent: 'devin', model: 'SWE-2.1 Fast', state: 'idle', project: 'profitroblox', branch: 'main' },
      // A deliberately long model name exercises label truncation and the
      // leader that keeps a wide plate owned; shares ram-borrower so the
      // project bracket has two members on the local host.
      { title: 'Accessibility audit pass', agent: 'claude', model: 'Claude Sonnet 5.5 High Extended', state: 'working', project: 'ram-borrower', branch: 'a11y' },
    ];
    for (const [i, spec] of SATELLITE_SPECS.entries()) {
      const s = baseNode(`t:term_sat${i + 1}`, 'agent', spec.agent, spec.model, now);
      s.title = spec.title;
      s.state = spec.state;
      s.repo = spec.project;
      s.project = spec.project;
      s.workspace = spec.branch;
      s.worktreePath = `C:/Users/ben/orca/workspaces/${spec.project}/${spec.branch}`;
      s.worktreeId = `sat_${i}::${s.worktreePath}`;
      s.branch = `refs/heads/${spec.branch}`;
      s.terminal = `term_sat${i + 1}`;
      s.paneKey = `sat-tab-${i + 1}:sat-leaf-${i + 1}`;
      satellites.push(s);
    }

    // A second, paired host: its satellites carry their host's identity and
    // real (simulated) remote memory numbers — spend/git stay n/a.
    const REMOTE_SATELLITES: { title: string; agent: AgentKind; model: string | null; state: AgentState; project: string; branch: string; hostId?: string; hostName?: string }[] = [
      { title: 'Attic index', agent: 'claude', model: 'Claude Sonnet 5.5', state: 'working', project: 'attic-mirror', branch: 'main' },
      { title: 'Backup sweep', agent: 'devin', model: 'SWE-2.1 Fast', state: 'idle', project: 'nightly-backup', branch: 'main' },
      { title: 'Sensor replay', agent: 'codex', model: null, state: 'working', project: 'sensor-lab', branch: 'edge' },
      // Last-known agent on the never-answering host: the wheel must show an
      // unreachable neighbourhood honestly — dimmed, marked, still grouped.
      { title: 'Attic reindex', agent: 'devin', model: 'SWE-2.1 Fast', state: 'idle', project: 'attic-reindex', branch: 'main', hostId: DEAD_HOST_ID, hostName: DEAD_HOST_NAME },
    ];
    for (const [i, spec] of REMOTE_SATELLITES.entries()) {
      const s = baseNode(`t:term_rsat${i + 1}`, 'agent', spec.agent, spec.model, now);
      s.title = spec.title;
      s.state = spec.state;
      s.repo = spec.project;
      s.project = spec.project;
      s.workspace = spec.branch;
      s.worktreePath = `D:/agents/${spec.project}/${spec.branch}`;
      s.worktreeId = `rsat_${i}::${s.worktreePath}`;
      s.branch = `refs/heads/${spec.branch}`;
      s.terminal = `term_rsat${i + 1}`;
      s.paneKey = `rsat-tab-${i + 1}:rsat-leaf-${i + 1}`;
      s.host = spec.hostName ?? REMOTE_HOST_NAME;
      s.hostId = spec.hostId ?? REMOTE_HOST_ID;
      s.memoryBytes = Math.floor(between(0.4, 1.4) * GB);
      s.cpuPercent = between(2, 35);
      satellites.push(s);
    }

    // ?dense=1 — the user's actual reality: many idle terminals left open
    // across several projects, plus ones whose project never resolved. The
    // density ladder and the unattributed ring exist for exactly this mass.
    if (dense) {
      const DENSE: { project: string | null; count: number; state: AgentState }[] = [
        { project: 'orca-visualiser', count: 4, state: 'idle' },
        { project: 'ram-borrower', count: 3, state: 'idle' },
        { project: 'project-portfolio', count: 3, state: 'done' },
        { project: 'sensor-lab', count: 2, state: 'idle' },
        { project: null, count: 2, state: 'idle' },
        { project: null, count: 1, state: 'parked' },
      ];
      let n = 0;
      for (const spec of DENSE) {
        for (let i = 0; i < spec.count; i++) {
          n++;
          const m = MODELS[n % MODELS.length]!;
          const s = baseNode(`t:term_dense${n}`, 'agent', m.agent, m.model, now - Math.floor(between(400000, 3200000)));
          s.title = 'Idle terminal';
          s.state = spec.state;
          s.rawState = spec.state;
          s.repo = spec.project;
          s.project = spec.project;
          s.terminal = `term_dense${n}`;
          s.paneKey = `dense-tab-${n}:dense-leaf-${n}`;
          s.memoryBytes = Math.floor(between(0.15, 0.5) * GB);
          s.cpuPercent = 0;
          satellites.push(s);
        }
      }
    }

    branches = [];
    for (let i = 0; i < branchCount; i++) {
      const owner = workers.length ? workers[i % workers.length]! : null;
      const name = `${BRANCH_PREFIX[i % BRANCH_PREFIX.length]}/${BRANCH_TOPIC[i % BRANCH_TOPIC.length]}${i >= BRANCH_TOPIC.length ? `-${i}` : ''}`;
      const unknown = i % 7 === 3;
      const b: BranchNode = {
        id: `b${String(i + 1).padStart(2, '0')}`,
        name,
        repo: 'orca-visualiser',
        worktreePath: null,
        agentIds: owner ? [owner.node.id] : [],
        linesAdded: unknown ? null : Math.floor(between(8, 900)),
        linesRemoved: unknown ? null : Math.floor(between(0, 260)),
        filesChanged: unknown ? null : Math.floor(between(1, 24)),
        commits: unknown ? null : Math.floor(between(1, 9)),
        lastCommit: null,
      };
      owner?.branchIds.push(b.id);
      if (owner) owner.node.branch = name;
      branches.push(b);
    }

    ramSeries = [];
    ramPhase = rng() * 10;
    const total = 32 * GB;
    let used = 15 * GB;
    for (let t = now - 15 * 60 * 1000; t < now; t += 1000) {
      used += (ramTarget(t, 9) - used) * 0.1 + (rng() - 0.5) * 0.2 * GB;
      used = Math.min(total * 0.92, Math.max(total * 0.3, used));
      ramSeries.push({ atMs: t, usedBytes: used, totalBytes: total, orcaBytes: used * 0.28 + Math.sin(t / 30000) * 0.2 * GB });
    }
    lastRamAt = now;

    remoteSeries = [];
    const remoteTotal = 16 * GB;
    let remoteUsed = 7 * GB;
    for (let t = now - 15 * 60 * 1000; t < now; t += 3000) {
      remoteUsed += ((8 + Math.sin(t / 52000 + ramPhase) * 2.4) * GB - remoteUsed) * 0.12 + (rng() - 0.5) * 0.3 * GB;
      remoteUsed = Math.min(remoteTotal * 0.9, Math.max(remoteTotal * 0.25, remoteUsed));
      remoteSeries.push({ atMs: t, usedBytes: remoteUsed, totalBytes: remoteTotal, orcaBytes: remoteUsed * 0.2 });
    }
    remoteLastRamAt = now;
    remoteLastOkAt = remoteLive(now) ? now : now - REMOTE_DOWN_MS;

    pushEvent({ atMs: now, type: 'agent_started', tag: 'START', agentId: coordinator.id, targetId: null, text: `run ${run.id} started` });
    startStall(now);
    for (const w of workers.slice(0, 6)) {
      pushEvent({ atMs: now, type: 'agent_started', tag: 'START', agentId: w.node.id, targetId: null, text: `started ${w.node.currentTaskTitle ?? ''}`.trim() });
      pushMarker({ atMs: now - Math.floor(between(1000, 600000)), kind: 'start', agentId: w.node.id, label: w.node.currentTaskTitle ?? 'start' });
    }
    markers.sort((a, b) => a.atMs - b.atMs);
  };

  const ramTarget = (t: number, working: number): number =>
    (12 + working * 0.55 + Math.sin(t / 38000 + ramPhase) * 2.1 + Math.sin(t / 9500 + ramPhase * 2) * 0.8 + Math.sin(t / 2300) * 0.25) * GB;

  const startStall = (now: number): void => {
    if (!workers.length) return;
    const candidates = workers.filter((w) => !w.node.stall && (w.node.state === 'working' || w.node.state === 'idle'));
    const w = candidates.length ? pick(candidates) : pick(workers);
    const def = pick(STALL_DETAILS);
    w.stallUntil = now + 32000;
    w.node.stall = { kind: def.kind, sinceMs: 0, detail: def.make(3) };
    w.node.unhandledMail = 1 + Math.floor(rng() * 4);
    pushEvent({ atMs: now, type: 'stall_detected', tag: 'STALL', agentId: w.node.id, targetId: null, text: w.node.stall.detail });
    pushMarker({ atMs: now, kind: 'stall', agentId: w.node.id, label: w.node.stall.detail });
  };

  const stepSim = (now: number): void => {
    const dt = STEP_MS / 1000;

    for (const w of workers) {
      const n = w.node;
      if (n.stall && now >= w.stallUntil) {
        n.stall = null;
        n.unhandledMail = 0;
        pushEvent({ atMs: now, type: 'stall_cleared', tag: 'STATE', agentId: n.id, targetId: null, text: 'stall cleared' });
      } else if (n.stall) {
        const mins = 3 + Math.floor((now - (w.stallUntil - 32000)) / 9000);
        const def = STALL_DETAILS.find((d) => d.kind === n.stall!.kind)!;
        n.stall = { kind: n.stall.kind, sinceMs: now - (w.stallUntil - 32000), detail: def.make(mins) };
      }

      if (n.state === 'working') {
        const toolRate = 0.2 * dt;
        if (rng() < toolRate && n.tools) {
          const kind = pick(['edit', 'edit', 'exec', 'search', 'other'] as const);
          n.tools[kind] += 1;
          // Live mode reads lastOutputAt here — tool output IS the work, so the
          // sim's freshness signal moves with it (the breath reads this clock).
          n.updatedAtMs = now;
          if (n.tokens) {
            n.tokens.input += Math.floor(between(500, 6000));
            n.tokens.output += Math.floor(between(50, 900));
          }
          const toolTarget = pick(['src/renderer/wheel.ts', 'src/collector/index.ts', 'npm test', 'rg "stall"', 'src/styles.css', 'cargo check']);
          pushEvent({ atMs: now, type: 'tool_call', tag: 'TOOL', agentId: n.id, targetId: null, text: `${kind} · ${toolTarget}`, toolKind: kind });
          shellLog(w, `→ ${kind} ${toolTarget}`);
        }
        if (rng() < 0.025 * dt * 4 && branches.length) {
          const bid = w.branchIds.length ? pick(w.branchIds) : pick(branches).id;
          const b = branches.find((x) => x.id === bid);
          if (b) {
            const add = Math.floor(between(4, 120));
            const rem = Math.floor(between(0, 40));
            if (b.linesAdded !== null) b.linesAdded += add;
            if (b.linesRemoved !== null) b.linesRemoved += rem;
            b.commits = b.commits === null ? null : b.commits + 1;
            const subject = pick(COMMIT_SUBJECTS);
            b.lastCommit = { hash: Math.floor(rng() * 0xffffff).toString(16).padStart(6, '0'), subject, atMs: now };
            pushEvent({ atMs: now, type: 'commit', tag: 'COMMIT', agentId: n.id, targetId: null, text: `${b.lastCommit.hash} ${subject}`, branchId: b.id });
            shellLog(w, `$ git commit -m "${subject}"`);
            shellLog(w, ` ${b.lastCommit.hash} ${b.name} +${add} -${rem}`);
          }
        }
        n.memoryBytes = Math.max(0.2 * GB, (n.memoryBytes ?? 0.5 * GB) + (rng() - 0.48) * 0.02 * GB);
        n.cpuPercent = Math.max(0, Math.min(100, (n.cpuPercent ?? 10) + (rng() - 0.5) * 12));
      } else {
        n.cpuPercent = Math.max(0, (n.cpuPercent ?? 3) * 0.9);
      }

      if (now >= w.phaseUntil) {
        const task = tasks.find((t) => t.id === w.taskId);
        if (n.state === 'working') {
          const next = w.nextState;
          if (next === 'waiting') {
            setState(w, 'waiting', now);
            sendMessage('question', 'ASK', n, coordinator, pick(QUESTIONS), now);
            w.nextState = 'working';
            w.phaseUntil = now + between(3000, 9000);
          } else if (next === 'failed') {
            setState(w, 'failed', now);
            failed += 1;
            if (task) task.status = 'failed';
            const subject = `${n.currentTaskTitle ?? 'task'} failed: tests red`;
            sendMessage('escalation', 'FAIL', n, coordinator, subject, now);
            pushEvent({ atMs: now, type: 'task_failed', tag: 'FAIL', agentId: n.id, targetId: null, text: subject, taskId: w.taskId });
            latestReport = { messageId: `msg_${seq}`, agentId: n.id, outcome: 'failed', subject, summary: 'Tests are red after the last rebase; two snapshots differ.', atMs: now };
            pushMarker({ atMs: now, kind: 'fail', agentId: n.id, label: subject });
            w.nextState = 'idle';
            w.phaseUntil = now + between(8000, 16000);
          } else {
            setState(w, 'done', now);
            completed += 1;
            if (task) task.status = 'completed';
            const subject = `${n.currentTaskTitle ?? 'task'} pushed`;
            sendMessage('worker_done', 'DONE', n, coordinator, subject, now);
            pushEvent({ atMs: now, type: 'task_done', tag: 'DONE', agentId: n.id, targetId: null, text: subject, taskId: w.taskId });
            latestReport = { messageId: `msg_${seq}`, agentId: n.id, outcome: 'succeeded', subject, summary: `${pick(['Built', 'Fixed', 'Wired', 'Polished'])} ${(n.currentTaskTitle ?? 'the task').toLowerCase()}; typecheck, tests and build pass.`, atMs: now };
            pushEvent({ atMs: now + 900, type: 'person_message', tag: 'REPLY', agentId: coordinator.id, targetId: PERSON_NODE_ID, text: 'completion reported to you' });
            pushMarker({ atMs: now, kind: 'done', agentId: n.id, label: subject });
            w.nextState = 'idle';
            w.phaseUntil = now + between(6000, 14000);
          }
        } else if (n.state === 'waiting') {
          sendMessage('reply', 'REPLY', coordinator, n, 'Yes, go with that and note it in the PR.', now);
          setState(w, 'working', now);
          scheduleWork(w, now);
        } else if (n.state === 'done' || n.state === 'failed') {
          setState(w, 'idle', now);
          w.nextState = 'working';
          w.phaseUntil = now + between(1500, 5000);
        } else if (n.state === 'idle') {
          assignTask(w, now);
          if (task) task.status = 'running';
          sendMessage('brief', 'SEND', coordinator, n, `brief: ${n.currentTaskTitle ?? 'next task'}`, now);
          pushEvent({ atMs: now, type: 'agent_started', tag: 'START', agentId: n.id, targetId: null, text: `started ${n.currentTaskTitle ?? ''}`.trim() });
          pushEvent({ atMs: now, type: 'task_started', tag: 'START', agentId: n.id, targetId: null, text: n.currentTaskTitle ?? 'task', taskId: w.taskId });
          pushMarker({ atMs: now, kind: 'start', agentId: n.id, label: n.currentTaskTitle ?? 'start' });
          setState(w, 'working', now, false);
          scheduleWork(w, now);
        }
      }
    }

    // Chatter between coordinator and workers.
    const sends = poisson(msgRate * dt);
    for (let i = 0; i < sends && workers.length; i++) {
      const w = pick(workers);
      const r = rng();
      if (r < 0.18 && workers.length > 1) {
        const other = pick(workers);
        if (other !== w) sendMessage('handoff', 'SEND', w.node, other.node, `handoff: ${pick(['contract types', 'fixture paths', 'branch name'])}`, now);
      } else if (r < 0.55) {
        sendMessage('status', 'SEND', w.node, coordinator, `status: ${pick(['40% done', 'typecheck green', 'blocked on review', 'tests running'])}`, now);
      } else if (r < 0.8) {
        sendMessage('question', 'ASK', w.node, coordinator, pick(QUESTIONS), now);
      } else {
        sendMessage('reply', 'REPLY', coordinator, w.node, pick(['Go ahead.', 'Use the contract as is.', 'Skip it, out of scope.', 'Approved.']), now);
      }
    }

    // Occasional synthetic operator prompts make the person endpoint visible. They
    // are explicit stress traffic, not a reconstruction of real user history.
    if (rng() < dt / 7) {
      pushEvent({ atMs: now, type: 'person_message', tag: 'SEND', agentId: PERSON_NODE_ID, targetId: coordinator.id, text: 'prompt sent' });
      pushEvent({ atMs: now + 1100, type: 'person_message', tag: 'REPLY', agentId: coordinator.id, targetId: PERSON_NODE_ID, text: 'reply completed' });
    }

    // Stalls: always keep at least one alive.
    const stalled = workers.filter((w) => w.node.stall);
    if (workers.length && (stalled.length === 0 || (stalled.length === 1 && now >= nextStallAt))) {
      startStall(now);
      nextStallAt = now + between(15000, 30000);
    }

    recentSends = recentSends.filter((t) => now - t < 60000);
  };

  const sampleRam = (now: number): void => {
    while (lastRamAt + 1000 <= now) {
      lastRamAt += 1000;
      const last = ramSeries[ramSeries.length - 1]!;
      const working = workers.filter((w) => w.node.state === 'working').length;
      let used = last.usedBytes + (ramTarget(lastRamAt, working) - last.usedBytes) * 0.1 + (rng() - 0.5) * 0.2 * GB;
      used = Math.min(last.totalBytes * 0.92, Math.max(last.totalBytes * 0.3, used));
      ramSeries.push({ atMs: lastRamAt, usedBytes: used, totalBytes: last.totalBytes, orcaBytes: used * 0.28 + Math.sin(lastRamAt / 30000) * 0.2 * GB });
    }
    if (ramSeries.length > 2400) ramSeries = ramSeries.slice(-2400);
  };

  /** True while the paired remote host answers; drops for a window each cycle. */
  const remoteLive = (now: number): boolean => !forceRemoteDown && (now % REMOTE_CYCLE_MS) < REMOTE_CYCLE_MS - REMOTE_DOWN_MS;

  const sampleRemoteRam = (now: number): void => {
    if (!remoteLive(now)) return;
    remoteLastOkAt = now;
    while (remoteLastRamAt + 3000 <= now) {
      remoteLastRamAt += 3000;
      const last = remoteSeries[remoteSeries.length - 1]!;
      let used = last.usedBytes + ((8 + Math.sin(remoteLastRamAt / 52000 + ramPhase) * 2.4) * GB - last.usedBytes) * 0.12 + (rng() - 0.5) * 0.3 * GB;
      used = Math.min(last.totalBytes * 0.9, Math.max(last.totalBytes * 0.25, used));
      remoteSeries.push({ atMs: remoteLastRamAt, usedBytes: used, totalBytes: last.totalBytes, orcaBytes: used * 0.2 });
    }
    if (remoteSeries.length > 600) remoteSeries = remoteSeries.slice(-600);
  };

  const sourcesStatus = (now: number): Record<SourceName, SourceStatus> => {
    const names: SourceName[] = ['agents', 'runs', 'workers', 'tasks', 'inbox', 'memory', 'git', 'devin'];
    const out = {} as Record<SourceName, SourceStatus>;
    for (const name of names) {
      const bad = failSources.has(name);
      out[name] = bad
        ? { ok: false, lastOkMs: null, lastError: 'unreachable', latencyMs: null }
        : { ok: true, lastOkMs: now, lastError: null, latencyMs: 12 + Math.floor(rng() * 40) };
    }
    return out;
  };

  const snapshot = (now: number): VizState => {
    const all = [coordinator, ...workers.map((w) => w.node)];
    const running = all.filter((n) => n.state === 'working').length;
    const spendUsd = workers.reduce((sum, w) => sum + ((w.node.tokens?.input ?? 0) * 3e-6 + (w.node.tokens?.output ?? 0) * 15e-6), 0);
    const last = ramSeries[ramSeries.length - 1]!;
    const taskList = tasks.map((t) => ({ ...t }));
    return {
      version: CONTRACT_VERSION,
      mode: 'stress',
      generatedAtMs: now,
      run,
      runs: RUNS,
      pinnedRunId: null,
      coordinator: { ...coordinator },
      agents: [...workers.map((w) => ({ ...w.node, tools: w.node.tools ? { ...w.node.tools } : null, tokens: w.node.tokens ? { ...w.node.tokens } : null, stall: w.node.stall ? { ...w.node.stall } : null })), ...satellites.map((s) => ({ ...s }))],
      branches: branches.map((b) => ({ ...b })),
      tasks: taskList,
      messages: [...messages],
      personActivity: [],
      latestReport: latestReport ? { ...latestReport } : null,
      stats: {
        agentsRunningInRun: workers.filter((w) => w.node.state === 'working').length,
        agentsTotalInRun: workers.length,
        agentsRunning: running,
        agentsTotal: all.length,
        openTasks: taskList.filter((t) => t.status === 'pending' || t.status === 'running').length,
        completedTasks: completed,
        failedTasks: failed,
        messagesPerMinute: recentSends.length,
        ram: { totalBytes: last.totalBytes, freeBytes: last.totalBytes - last.usedBytes, usedPercent: (last.usedBytes / last.totalBytes) * 100, orcaBytes: last.orcaBytes },
        spend: { usd: Math.round(spendUsd * 100) / 100, estimated: true, basis: 'synthetic token counts at list price; covers this machine only — remote sessions are not readable' },
      },
      ramSeries: ramSeries.slice(-1200),
      hosts: (() => {
        const remoteRam = remoteSeries[remoteSeries.length - 1];
        const remoteLiveNow = remoteLive(now);
        return [
          {
            id: 'local',
            name: 'this machine',
            local: true,
            state: 'live' as const,
            lastOkMs: now,
            detail: null,
            ram: { totalBytes: last.totalBytes, freeBytes: last.totalBytes - last.usedBytes, usedPercent: (last.usedBytes / last.totalBytes) * 100, orcaBytes: last.orcaBytes },
            series: ramSeries.slice(-1200),
          },
          {
            id: REMOTE_HOST_ID,
            name: REMOTE_HOST_NAME,
            local: false,
            state: remoteLiveNow ? ('live' as const) : ('stale' as const),
            lastOkMs: remoteLastOkAt,
            detail: remoteLiveNow ? null : 'host unreachable',
            ram: remoteRam ? { totalBytes: remoteRam.totalBytes, freeBytes: remoteRam.totalBytes - remoteRam.usedBytes, usedPercent: (remoteRam.usedBytes / remoteRam.totalBytes) * 100, orcaBytes: remoteRam.orcaBytes } : null,
            series: remoteSeries.slice(-240),
          },
          {
            id: DEAD_HOST_ID,
            name: DEAD_HOST_NAME,
            local: false,
            state: 'unreachable' as const,
            lastOkMs: null,
            detail: 'host unreachable',
            ram: null,
            series: [],
          },
        ];
      })(),
      markers: [...markers],
      machine: null,
      sources: sourcesStatus(now),
    };
  };

  const tick = (): void => {
    if (!emit) return;
    const now = Date.now();
    step += 1;
    sampleRam(now);
    sampleRemoteRam(now);
    stepSim(now);
    emitShell(now);
    if (pendingEvents.length) {
      const events = pendingEvents;
      pendingEvents = [];
      emit({ kind: 'events', events });
    }
    if (step % SNAPSHOT_EVERY === 0) emit({ kind: 'snapshot', state: snapshot(now) });
  };

  const begin = (): void => {
    run = RUNS.find((r) => r.id === pinned) ?? RUNS[0]!;
    reset(hashString(run.id));
  };

  return {
    mode: 'stress',
    start(onMessage) {
      this.stop();
      emit = onMessage;
      begin();
      const now = Date.now();
      emit({ kind: 'hello', version: CONTRACT_VERSION, mode: 'stress', atMs: now });
      sampleRam(now);
      const events = pendingEvents;
      pendingEvents = [];
      emit({ kind: 'snapshot', state: snapshot(now) });
      if (events.length) emit({ kind: 'events', events });
      timer = setInterval(tick, STEP_MS);
    },
    stop() {
      if (timer !== null) clearInterval(timer);
      timer = null;
      emit = null;
    },
    setPinnedRun(runId) {
      pinned = runId;
      if (!emit) return;
      const cb = emit;
      begin();
      const now = Date.now();
      cb({ kind: 'snapshot', state: snapshot(now) });
    },
    setSelectedAgent(agentId) {
      selectedId = agentId;
      if (agentId) emitShell(Date.now(), true);
    },
  };
}
