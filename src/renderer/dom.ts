export interface StageRefs {
  stage: HTMLElement;
  cluster: HTMLElement;
  controlsHost: HTMLElement;
  runTitle: HTMLElement;
  badge: HTMLElement;
  badgeText: HTMLElement;
  health: HTMLElement;
  arena: HTMLElement;
  wheelWrap: HTMLElement;
  canvas: HTMLCanvasElement;
  colLeft: HTMLElement;
  colRight: HTMLElement;
  wheelSub: HTMLElement;
  stats: Record<'running' | 'open' | 'done' | 'failed' | 'mpm' | 'ram' | 'spend', { value: HTMLElement; sub: HTMLElement; root: HTMLElement }>;
  /** The "needs you" counter — absent entirely while nothing asks. */
  attention: { root: HTMLElement; value: HTMLElement; sub: HTMLElement };
  ramBar: HTMLElement;
  verdict: HTMLElement;
  verdictWord: HTMLElement;
  verdictWho: HTMLElement;
  verdictSummary: HTMLElement;
  verdictAgo: HTMLElement;
  taskHead: HTMLElement;
  taskList: HTMLElement;
  chartPanel: HTMLElement;
  chartCanvas: HTMLCanvasElement;
  chartValue: HTMLElement;
  chartSub: HTMLElement;
  chartAgents: HTMLElement;
  chartAgentsNote: HTMLElement;
  shellPanel: HTMLElement;
  shellTitle: HTMLElement;
  shellStatus: HTMLElement;
  shellTail: HTMLElement;
  shellActions: HTMLElement;
  feedPanel: HTMLElement;
  feedList: HTMLElement;
  feedClip: HTMLElement;
  feedCount: HTMLElement;
  fps: HTMLElement;
  musicHost: HTMLElement;
  ramStrip: HTMLElement;
  splitBottom: HTMLElement;
  splitLeft: HTMLElement;
  splitRight: HTMLElement;
  splitChart: HTMLElement;
  splitFeed: HTMLElement;
  viewReset: HTMLButtonElement;
  minToggle: HTMLButtonElement;
  fsToggle: HTMLButtonElement;
}

const FIN_PATH = 'M3 20 C 9 18, 14 10, 17.6 2.6 C 18.8 10, 22.4 16, 29 20 Z';

const STAT_DEFS: { key: keyof StageRefs['stats']; label: string; tone: string; extra?: string }[] = [
  { key: 'running', label: 'Agents running', tone: 'working' },
  { key: 'open', label: 'Open tasks', tone: 'waiting' },
  { key: 'done', label: 'Completed', tone: 'done' },
  { key: 'failed', label: 'Failed', tone: 'failed' },
  { key: 'mpm', label: 'Messages per min', tone: 'send' },
  { key: 'ram', label: 'RAM used, GB', tone: 'ram' },
  { key: 'spend', label: 'Spend, est.', tone: 'spend', extra: ' hidden' },
];

export function buildStage(root: HTMLElement): StageRefs {
  root.innerHTML = `
<div class="stage" data-layout="landscape" data-minimal="0">
  <div class="controls-cluster">
    <div class="cluster-row">
      <div class="brand">
        <svg class="brand-mark" viewBox="0 0 32 24" aria-hidden="true"><path d="${FIN_PATH}" /><path class="wave" d="M1 22.4 Q 8 20, 16 22.4 T 31 22.4" /></svg>
        <span class="brand-name">Orca Visualiser</span>
      </div>
      <div class="mode-badge" data-kind="none" role="status"><span class="mode-dot"></span><span class="mode-text">Connecting</span></div>
      <button class="machine-settings-button" type="button" title="Machine settings">machine</button>
      <div class="controls-host"></div>
      <div class="cluster-side">
        <button type="button" class="cluster-btn view-reset" title="Reset constellation view — pan, zoom, rotation and ring spins">reset view</button>
        <button type="button" class="cluster-btn min-toggle" title="Collapse the bottom row to a RAM strip">minimal</button>
        <button type="button" class="cluster-btn fs-toggle" title="Toggle fullscreen (F11)">fullscreen</button>
      </div>
    </div>
    <div class="health" aria-live="polite"></div>
  </div>
  <div class="run-title" aria-live="polite"></div>

  <div class="arena-frame"></div>
  <div class="wheel-wrap"><canvas class="wheel-canvas" role="img" aria-label="Agent constellation: the person node in the centre, agents grouped on project orbit rings"></canvas><div class="music-host"></div></div>
  <div class="split split-bottom" role="separator" aria-orientation="horizontal" aria-label="Resize bottom panels"></div>
  <div class="split split-panel" data-panel="chart" role="separator" aria-orientation="vertical" aria-label="Resize chart and feed panels"></div>
  <div class="split split-panel" data-panel="feed" role="separator" aria-orientation="vertical" aria-label="Resize feed and shell panels"></div>

  <section class="col-left" aria-label="Run counters">
    <div class="split split-rail" data-rail="left" role="separator" aria-orientation="vertical" aria-label="Resize stats rail"></div>
    <h2 class="cap">Machine wheel <span class="cap-sub" data-wheel-sub></span></h2>
    <dl class="stats">
      ${STAT_DEFS.map(
        (s) => `<div class="stat" data-stat="${s.key}" data-tone="${s.tone}"${s.extra ?? ''}><dt class="stat-l">${s.label}</dt><dd class="stat-v"><span class="num">n/a</span></dd><dd class="stat-sub"></dd></div>`,
      ).join('')}
      <div class="stat stat-attention" data-stat="attention" data-tone="attention" data-top="none" hidden><dt class="stat-l">Needs you</dt><dd class="stat-v"><span class="num">0</span></dd><dd class="stat-sub"></dd></div>
    </dl>
    <div class="ram-bar" aria-hidden="true"><i></i></div>
  </section>

  <section class="col-right" aria-label="Latest report and tasks">
    <div class="split split-rail" data-rail="right" role="separator" aria-orientation="vertical" aria-label="Resize report rail"></div>
    <div class="verdict" data-outcome="none">
      <div class="verdict-head"><h2 class="cap">Latest report</h2><span class="verdict-ago"></span></div>
      <div class="verdict-word">n/a</div>
      <div class="verdict-who"></div>
      <p class="verdict-summary">No report has arrived yet.</p>
    </div>
    <div class="tasks">
      <div class="tasks-head"><h2 class="cap">Tasks</h2><span class="tasks-count"></span></div>
      <ul class="task-list"></ul>
    </div>
  </section>

  <section class="panel chart" aria-label="RAM over time">
    <div class="panel-head">
      <h2 class="cap">RAM used</h2>
      <div class="chart-val"><span class="chart-v">n/a</span><span class="chart-sub"></span></div>
      <div class="legend" aria-hidden="true">
        <span class="lg lg-start">start</span><span class="lg lg-done">done</span><span class="lg lg-fail">fail</span><span class="lg lg-stall">stall</span>
      </div>
    </div>
    <div class="chart-body"><div class="chart-plot"><canvas class="chart-canvas" role="img" aria-label="RAM used over time as LED dot columns, with start, done, fail and stall markers"></canvas></div><div class="chart-agents"><ol class="ram-agents"></ol><div class="ram-agents-note"></div></div></div>
  </section>

  <section class="panel shell" aria-label="Selected agent shell">
    <div class="panel-head">
      <h2 class="cap cap-mono"><span class="prompt">$</span> <span class="shell-title">shell</span></h2>
      <span class="shell-status" data-kind="none">no selection</span>
    </div>
    <pre class="shell-tail" tabindex="0">click an agent on the wheel — or a row in the RAM list — to tail its terminal</pre>
    <div class="shell-actions" hidden>
      <button type="button" class="shell-act" data-lc="park">park</button>
      <button type="button" class="shell-act" data-lc="resume">resume</button>
      <button type="button" class="shell-act" data-lc="dismiss">dismiss</button>
      <span class="shell-act-note"></span>
      <button type="button" class="shell-act shell-ghosts" data-lc="toggleGhosts" hidden></button>
    </div>
    <div class="shell-talk" hidden>
      <span class="shell-talk-prompt" aria-hidden="true"></span>
      <input class="shell-talk-input" type="text" maxlength="1900" spellcheck="false" autocomplete="off" placeholder="message the agent…" />
      <button type="button" class="shell-act shell-nudge" data-tb="nudge">nudge</button>
      <span class="shell-talk-note"></span>
    </div>
  </section>

  <section class="panel feed" aria-label="Event feed">
    <div class="panel-head">
      <h2 class="cap cap-mono"><span class="prompt">$</span> tail -f orca.log</h2>
      <span class="feed-count">0 lines</span>
    </div>
    <div class="feed-clip"><ol class="feed-list" aria-live="off"></ol></div>
  </section>

  <div class="ram-strip" aria-label="RAM per host"></div>
  <div class="fps" hidden></div>
</div>`;

  const q = <T extends Element>(sel: string): T => {
    const el = root.querySelector<T>(sel);
    if (!el) throw new Error(`stage: missing ${sel}`);
    return el;
  };

  const stats = {} as StageRefs['stats'];
  for (const s of STAT_DEFS) {
    const el = q<HTMLElement>(`[data-stat="${s.key}"]`);
    stats[s.key] = { root: el, value: q<HTMLElement>(`[data-stat="${s.key}"] .num`), sub: q<HTMLElement>(`[data-stat="${s.key}"] .stat-sub`) };
  }

  return {
    stage: q('.stage'),
    cluster: q('.controls-cluster'),
    controlsHost: q('.controls-host'),
    runTitle: q('.run-title'),
    badge: q('.mode-badge'),
    badgeText: q('.mode-text'),
    health: q('.health'),
    arena: q('.arena-frame'),
    wheelWrap: q('.wheel-wrap'),
    canvas: q('.wheel-canvas'),
    colLeft: q('.col-left'),
    colRight: q('.col-right'),
    wheelSub: q('[data-wheel-sub]'),
    stats,
    attention: { root: q('[data-stat="attention"]'), value: q('[data-stat="attention"] .num'), sub: q('[data-stat="attention"] .stat-sub') },
    ramBar: q('.ram-bar i'),
    verdict: q('.verdict'),
    verdictWord: q('.verdict-word'),
    verdictWho: q('.verdict-who'),
    verdictSummary: q('.verdict-summary'),
    verdictAgo: q('.verdict-ago'),
    taskHead: q('.tasks-count'),
    taskList: q('.task-list'),
    chartPanel: q('.chart'),
    chartCanvas: q('.chart-canvas'),
    chartValue: q('.chart-v'),
    chartSub: q('.chart-sub'),
    chartAgents: q('.ram-agents'),
    chartAgentsNote: q('.ram-agents-note'),
    shellPanel: q('.shell'),
    shellTitle: q('.shell-title'),
    shellStatus: q('.shell-status'),
    shellTail: q('.shell-tail'),
    shellActions: q('.shell-actions'),
    feedPanel: q('.feed'),
    feedList: q('.feed-list'),
    feedClip: q('.feed-clip'),
    feedCount: q('.feed-count'),
    fps: q('.fps'),
    musicHost: q('.music-host'),
    ramStrip: q('.ram-strip'),
    splitBottom: q('.split-bottom'),
    splitLeft: q('[data-rail="left"]'),
    splitRight: q('[data-rail="right"]'),
    splitChart: q('[data-panel="chart"]'),
    splitFeed: q('[data-panel="feed"]'),
    viewReset: q('.view-reset'),
    minToggle: q('.min-toggle'),
    fsToggle: q('.fs-toggle'),
  };
}
