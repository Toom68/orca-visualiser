import type { SourceName, SourceStatus, TaskInfo, VizState } from '../shared/contract';
import type { AttentionSummary } from '../attention/model';
import type { StageRefs } from './dom';
import { easeOutCubic } from './ease';
import { NA, agentName, formatAgo, formatGb, formatInt, modeBadge, taskPhase, truncate, type TaskPhase } from './format';
import { OUTCOME_WORD } from './palette';
import { dotMatrixTextSprite } from './dither';

const TWEEN_MS = 700;

class Tween {
  private from = 0;
  private to: number | null = null;
  private shown: number | null = null;
  private start = 0;
  private active = false;
  private text = '';

  private naShown = false;

  constructor(
    private el: HTMLElement,
    private fmt: (v: number) => string,
    private reduced: () => boolean,
    private dot: ((na: boolean) => string) | null = null,
  ) {}

  set(target: number | null, now: number): void {
    if (target === null || !Number.isFinite(target)) {
      this.to = null;
      this.shown = null;
      this.active = false;
      this.write(NA, true);
      return;
    }
    if (this.to === target && !this.active) return;
    if (this.shown === null || this.reduced()) {
      this.from = this.shown = this.to = target;
      this.active = false;
      this.write(this.fmt(target), false);
      return;
    }
    this.from = this.shown;
    this.to = target;
    this.start = now;
    this.active = true;
  }

  tick(now: number): void {
    if (!this.active || this.to === null) return;
    const k = Math.min(1, (now - this.start) / TWEEN_MS);
    this.shown = this.from + (this.to - this.from) * easeOutCubic(k);
    this.write(this.fmt(this.shown), false);
    if (k >= 1) {
      this.shown = this.to;
      this.active = false;
    }
  }

  private write(text: string, na: boolean): void {
    if (text !== this.text || na !== this.naShown) {
      this.text = text;
      this.naShown = na;
      if (this.dot) {
        const sprite = dotMatrixTextSprite(text, this.dot(na), 3);
        sprite.setAttribute('role', 'img');
        sprite.setAttribute('aria-label', text);
        this.el.replaceChildren(sprite);
      } else {
        this.el.textContent = text;
      }
    }
    this.el.classList.toggle('na', na);
  }
}

const SOURCE_GROUP: Record<SourceName, string> = {
  agents: 'orca',
  runs: 'orca',
  workers: 'orca',
  tasks: 'orca',
  inbox: 'orca',
  terminals: 'orca',
  remoteTerminals: 'orca',
  environments: 'orca',
  dispatches: 'orca',
  memory: 'orca',
  git: 'git',
  devin: 'devin',
};

export class Hud {
  private tweens: Tween[] = [];
  private tRunning: Tween;
  private tOpen: Tween;
  private tDone: Tween;
  private tFailed: Tween;
  private tMpm: Tween;
  private tRam: Tween;
  private tSpend: Tween;
  private tasksKey = '';
  private ramStripKey = '';
  private verdictKey = '';
  private healthKey = '';
  private lastState: VizState | null = null;
  private lastSnapshotAt = 0;
  private reportAt: number | null = null;

  constructor(
    private refs: StageRefs,
    private reduced: () => boolean,
  ) {
    const mk = (el: HTMLElement, fmt: (v: number) => string, ink: string): Tween => {
      const t = new Tween(el, fmt, reduced, (na) => (na ? '#808078' : ink));
      this.tweens.push(t);
      return t;
    };
    const int = (v: number): string => `${Math.round(v)}`;
    this.tRunning = mk(refs.stats.running.value, int, '#e6e4df');
    this.tOpen = mk(refs.stats.open.value, int, '#c9a227');
    this.tDone = mk(refs.stats.done.value, int, '#58a67e');
    this.tFailed = mk(refs.stats.failed.value, int, '#cf5b57');
    this.tMpm = mk(refs.stats.mpm.value, int, '#e6e4df');
    this.tRam = mk(refs.stats.ram.value, (v) => v.toFixed(1), '#e6e4df');
    this.tSpend = mk(refs.stats.spend.value, (v) => `$${v.toFixed(2)}`, '#e6e4df');
  }

  refreshDotType(): void {
    const label = this.refs.badgeText.dataset.label;
    if (label) this.refs.badgeText.replaceChildren(dotMatrixTextSprite(label, '#a3a29c', 1));
  }

  setMode(mode: VizState['mode'] | null): void {
    const b = modeBadge(mode);
    this.refs.badge.dataset.kind = b.kind;
    this.refs.badgeText.setAttribute('aria-label', b.text);
    if (this.refs.badgeText.dataset.label !== b.text) {
      this.refs.badgeText.dataset.label = b.text;
      this.refs.badgeText.replaceChildren(dotMatrixTextSprite(b.text, '#a3a29c', 1));
    }
  }

  setState(state: VizState, now: number): void {
    this.lastState = state;
    this.lastSnapshotAt = now;
    const { stats } = state;
    const r = this.refs;

    this.tRunning.set(stats.agentsRunning, now);
    r.stats.running.sub.textContent = `${formatInt(stats.agentsRunningInRun)} in run · ${formatInt(stats.agentsTotal)} known on machine`;
    this.tOpen.set(stats.openTasks, now);
    r.stats.open.sub.textContent = state.tasks.length ? `${state.tasks.length} tasks in run` : '';
    this.tDone.set(stats.completedTasks, now);
    r.stats.done.sub.textContent = '';
    r.stats.failed.root.dataset.zero = stats.failedTasks === 0 ? '1' : '0';
    this.tFailed.set(stats.failedTasks, now);
    this.tMpm.set(stats.messagesPerMinute, now);

    const ram = stats.ram;
    this.tRam.set(ram ? ram.totalBytes && ram.usedPercent !== null ? (ram.totalBytes - ram.freeBytes) / 1024 ** 3 : null : null, now);
    r.stats.ram.sub.textContent = ram ? `${formatGb(ram.freeBytes)} free of ${formatGb(ram.totalBytes, 0)}` : '';
    r.ramBar.style.transform = ram ? `scaleX(${Math.max(0, Math.min(1, ram.usedPercent / 100)).toFixed(3)})` : 'scaleX(0)';
    r.ramBar.parentElement!.dataset.na = ram ? '0' : '1';

    // Estimated spend moved from the old top bar into the rail: a seventh stat
    // that only exists when the Devin source reports a figure.
    if (stats.spend) {
      r.stats.spend.root.hidden = false;
      this.tSpend.set(stats.spend.usd, now);
      r.stats.spend.root.title = stats.spend.basis;
      r.stats.spend.sub.textContent = '';
    } else {
      r.stats.spend.root.hidden = true;
      this.tSpend.set(null, now);
    }
    this.renderRamStrip(state);

    const parked = state.agents.filter((a) => a.state === 'parked').length;
    const outside = Math.max(0, stats.agentsTotal - stats.agentsTotalInRun);
    r.wheelSub.textContent = state.run
      ? `${formatInt(stats.agentsTotalInRun)} in run, ${state.branches.length} branches${outside ? `, ${formatInt(outside)} outside run` : ''}${parked ? `, ${parked} parked` : ''}`
      : stats.agentsTotal
        ? `${formatInt(stats.agentsTotal)} on machine`
        : 'no run';

    r.runTitle.textContent = state.run?.objective ?? 'Waiting for an Orca run';
    this.renderVerdict(state, now);
    this.renderTasks(state);
    this.renderHealth(state.sources, now);
  }

  /** Minimal-mode strip: one labeled segmented bar per host, key-rendered. */
  private renderRamStrip(state: VizState): void {
    const hosts = state.hosts ?? [];
    const key = hosts
      .map((h) => `${h.id}:${h.name}:${h.state}:${h.ram ? `${h.ram.usedPercent}:${h.ram.freeBytes}:${h.ram.totalBytes}` : 'n/a'}`)
      .join('|');
    if (key === this.ramStripKey) return;
    this.ramStripKey = key;
    const cells = 28;
    const frag = document.createDocumentFragment();
    for (const host of hosts.slice(0, 6)) {
      const row = document.createElement('div');
      row.className = 'rs';
      row.dataset.state = host.state;
      const name = document.createElement('span');
      name.className = 'rs-name';
      name.textContent = host.name;
      const bar = document.createElement('div');
      bar.className = 'rs-bar';
      const pct = host.ram?.usedPercent ?? null;
      const lit = pct === null ? 0 : Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)));
      for (let i = 0; i < cells; i++) {
        const cell = document.createElement('i');
        if (i < lit) cell.className = 'lit';
        bar.append(cell);
      }
      const used = host.ram ? host.ram.totalBytes - host.ram.freeBytes : null;
      const val = document.createElement('span');
      val.className = 'rs-val';
      val.textContent =
        used !== null
          ? `${formatGb(used)} / ${formatGb(host.ram!.totalBytes, 0)}`
          : host.state === 'unreachable'
            ? 'unreachable'
            : 'n/a';
      row.title = `${host.name} — ${val.textContent}`;
      row.append(name, bar, val);
      frag.append(row);
    }
    this.refs.ramStrip.replaceChildren(frag);
  }

  private renderVerdict(state: VizState, now: number): void {
    const r = this.refs;
    const rep = state.latestReport;
    const who = rep ? agentName(state, rep.agentId) : '';
    const key = rep ? `${rep.messageId}|${rep.outcome}|${rep.summary}|${who}` : 'none';
    this.reportAt = rep?.atMs ?? null;
    if (key !== this.verdictKey) {
      this.verdictKey = key;
      if (!rep) {
        r.verdict.dataset.outcome = 'none';
        r.verdictWord.textContent = NA;
        r.verdictWho.textContent = '';
        r.verdictSummary.textContent = 'No report has arrived yet.';
      } else {
        r.verdict.dataset.outcome = rep.outcome;
        r.verdictWord.textContent = OUTCOME_WORD[rep.outcome];
        r.verdictWho.textContent = who ? `from ${who}` : 'sender unknown';
        r.verdictSummary.textContent = rep.summary || rep.subject || NA;
        r.verdict.classList.remove('flip');
        void r.verdict.offsetWidth;
        r.verdict.classList.add('flip');
      }
    }
    r.verdictAgo.textContent = rep ? formatAgo(rep.atMs, Date.now()) : '';
    void now;
  }

  private renderTasks(state: VizState): void {
    const order: Record<TaskPhase, number> = { active: 0, pending: 1, failed: 2, other: 3, done: 4 };
    const tasks = state.tasks
      .map((t, i) => ({ t, i, phase: taskPhase(t.status) }))
      .sort((a, b) => order[a.phase] - order[b.phase] || a.i - b.i)
      .slice(0, 40);
    const key = tasks.map((x) => `${x.t.id}|${x.t.status}|${x.t.title}|${x.t.agentId ?? ''}`).join('\n') + `#${state.agents.length}`;
    const open = state.tasks.filter((t) => ['active', 'pending'].includes(taskPhase(t.status))).length;
    this.refs.taskHead.textContent = state.tasks.length ? `${open} open of ${state.tasks.length}` : '';
    if (key === this.tasksKey) return;
    this.tasksKey = key;
    const list = this.refs.taskList;
    const frag = document.createDocumentFragment();
    if (!tasks.length) {
      const li = document.createElement('li');
      li.className = 'task task-empty';
      li.textContent = 'No tasks yet.';
      frag.append(li);
    }
    for (const { t, phase } of tasks) frag.append(this.taskRow(t, phase, state));
    list.replaceChildren(frag);
  }

  private taskRow(t: TaskInfo, phase: TaskPhase, state: VizState): HTMLElement {
    const li = document.createElement('li');
    li.className = 'task';
    li.dataset.phase = phase;
    const ic = document.createElement('span');
    ic.className = 'task-ic';
    ic.setAttribute('aria-hidden', 'true');
    const title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = t.title || t.id;
    const status = document.createElement('span');
    status.className = 'task-status';
    status.textContent = t.status;
    li.title = `${t.title}\n${t.status}${t.agentId ? `, ${agentName(state, t.agentId)}` : ''}`;
    li.append(ic, title, status);
    return li;
  }

  /**
   * The "needs you" counter: number of nodes carrying any attention, hidden
   * projects included. Absent entirely at zero — calm is silent. `null`
   * disables the readout (the embed build has no director).
   */
  setAttention(summary: AttentionSummary | null): void {
    const a = this.refs.attention;
    if (!summary || summary.count === 0) {
      a.root.hidden = true;
      return;
    }
    a.root.hidden = false;
    a.value.textContent = `${summary.count}`;
    a.root.dataset.top = summary.top ?? 'none';
    const bits: string[] = [];
    if (summary.parts.stalled) bits.push(`${summary.parts.stalled} stalled`);
    if (summary.parts.failed) bits.push(`${summary.parts.failed} failed`);
    if (summary.parts.mail) bits.push(`${summary.parts.mail} mail`);
    if (summary.parts.finished) bits.push(`${summary.parts.finished} finished`);
    a.sub.textContent = bits.join(', ');
  }

  private renderHealth(sources: VizState['sources'], now: number): void {
    const bad = new Map<string, { err: string | null; since: number | null }>();
    for (const name of Object.keys(sources) as SourceName[]) {
      const s: SourceStatus = sources[name];
      if (!s.ok) {
        const g = SOURCE_GROUP[name];
        if (!bad.has(g)) bad.set(g, { err: s.lastError, since: s.lastOkMs });
      }
    }
    const key = [...bad].map(([g, v]) => `${g}:${v.err ?? ''}`).join('|');
    if (key === this.healthKey) return;
    this.healthKey = key;
    const frag = document.createDocumentFragment();
    for (const [g, v] of bad) {
      const chip = document.createElement('span');
      chip.className = 'chip';
      const msg = v.err ? truncate(v.err, 28) : 'unreachable';
      chip.textContent = `${g}: ${msg}`;
      chip.title = `${g} source failing${v.since ? `, last ok ${formatAgo(v.since, Date.now())}` : ', never answered'}`;
      frag.append(chip);
    }
    this.refs.health.replaceChildren(frag);
    void now;
  }

  /** Called every animation frame. */
  frame(now: number): void {
    for (const t of this.tweens) t.tick(now);
    const stale = this.lastSnapshotAt ? (now - this.lastSnapshotAt) / 1000 : 0;
    const el = this.refs.stage;
    const isStale = this.lastState !== null && stale > 8;
    if ((el.dataset.stale === '1') !== isStale) el.dataset.stale = isStale ? '1' : '0';
  }

  refreshAgo(): void {
    if (this.reportAt !== null) this.refs.verdictAgo.textContent = formatAgo(this.reportAt, Date.now());
  }

  isStale(): boolean {
    return this.refs.stage.dataset.stale === '1';
  }
}
