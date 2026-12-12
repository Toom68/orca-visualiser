import { PERSON_NODE_ID, type AgentNode, type AgentState, type BranchNode, type HostInfo, type VizEvent, type VizState } from '../shared/contract';
import { DotBatch } from './dither';
import { TAU, angleDelta, clamp, damp, easeInOutCubic, easeOutBack, easeOutCubic, lerp } from './ease';
import { mono, ui } from './fonts';
import { ADDED_HEX, DIM_HEX, FAINT_HEX, PAPER_HEX, REMOVED_HEX, STALL_HEX, STATE_HEX, TOOL_HEX } from './palette';
import { formatLines, modelLabel, monogram, taskLabel, truncate } from './format';
import { orchestratorHubModel, hubNodeRadius } from './hub';
import { densityForState, visibilityForState } from './state-visuals';
import { SpriteCache, type TextSprite } from './sprites';
import { Camera, hitTestNode } from './camera';

export interface WheelOptions {
  reducedMotion: boolean;
}

interface Label {
  a: TextSprite | null;
  b: TextSprite | null;
  c: TextSprite | null;
  d: TextSprite | null;
  epoch: number;
}

interface NodeView {
  id: string;
  kind: 'worker' | 'agent';
  data: AgentNode;
  angle: number;
  radius: number;
  appear: number;
  delay: number;
  leaving: boolean;
  gone: boolean;
  from: AgentState;
  to: AgentState;
  mix: number;
  flash: number;
  stall: number;
  density: number;
  phase: number;
  x: number;
  y: number;
  r: number;
  alpha: number;
  labelVis: number;
  labelPrio: number;
  label: Label;
  mono: TextSprite | null;
  monoEpoch: number;
  linkOffset: number;
  lx: number;
  ly: number;
}

interface BranchView {
  id: string;
  data: BranchNode;
  angle: number;
  width: number;
  added: number;
  removed: number;
  appear: number;
  delay: number;
  leaving: boolean;
  gone: boolean;
  flash: number;
  x: number;
  y: number;
  screenAngle: number;
  labelVis: number;
  label: Label;
  lx: number;
  ly: number;
  want: number;
}

interface Pulse {
  active: boolean;
  t0: number;
  dur: number;
  fromId: string;
  toId: string;
  toBranch: boolean;
  color: string;
  curved: boolean;
  burst: boolean;
  person: boolean;
}

interface Spark {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  color: string;
  size: number;
}

interface LabelItem {
  node: NodeView | null;
  branch: BranchView | null;
}

/** Project name above a satellite neighbourhood; fades like node labels do. */
interface GroupLabelView {
  key: string;
  sprite: TextSprite | null;
  epoch: number;
  vis: number;
  want: number;
  lx: number;
  ly: number;
}

const MAX_PULSES = 64;
const MAX_SPARKS = 220;
const MAX_RECTS = 400;

const HUB_FILL = '#141517';
const NODE_FILL = '#141517';
const LABEL_MAIN = PAPER_HEX;
const LABEL_DIM = DIM_HEX;
const MESSAGE_HEX = PAPER_HEX;
const PLATE = 'rgba(14,15,16,0.85)';
const PLATE_STALL = 'rgba(255,92,31,0.16)';
const LINE = 'rgba(255,255,255,0.07)';
const LINE_STRONG = 'rgba(255,255,255,0.14)';
const FIN_PATH = 'M3 20 C 9 18, 14 10, 17.6 2.6 C 18.8 10, 22.4 16, 29 20 Z';


const STATE_PATTERNS: Partial<Record<AgentState, readonly string[]>> = {
  done: [
    '....#',
    '...##',
    '#.##.',
    '###..',
    '.#...',
  ],
  failed: [
    '#...#',
    '.#.#.',
    '..#..',
    '.#.#.',
    '#...#',
  ],
  waiting: [
    '..#..',
    '.###.',
    '#####',
    '.###.',
    '..#..',
  ],
  idle: [
    '.###.',
    '#...#',
    '#...#',
    '#...#',
    '.###.',
  ],
  unknown: [
    '.###.',
    '#...#',
    '..##.',
    '..#..',
    '..#..',
  ],
  parked: [
    '#...#',
    '.#.#.',
    '..#..',
    '.#.#.',
    '#...#',
  ],
};

const stateRank = (n: AgentNode): number => (n.stall ? 0 : n.state === 'failed' ? 1 : n.state === 'working' ? 2 : n.state === 'waiting' ? 3 : n.state === 'idle' ? 4 : n.state === 'parked' ? 6 : 5);

export class Wheel {
  private ctx: CanvasRenderingContext2D;
  private sprites: SpriteCache;
  private reduced: boolean;

  private cssW = 0;
  private cssH = 0;
  private bs = 1;
  private insetL = 0;
  private insetR = 0;
  private cx = 0;
  private cy = 0;
  private R = 200;
  private bg: HTMLCanvasElement | null = null;
  private epoch = 1;

  private rotW = 0;
  private rotB = 0;
  private rotS = 0;
  private time = 0;

  private state: VizState | null = null;
  private hubAppear = 0;
  private hubFlash = 0;
  private hubState: AgentState = 'unknown';
  private hubDensity = densityForState('unknown');
  private hubLabel: Label = { a: null, b: null, c: null, d: null, epoch: 0 };
  private hubKey = '';

  private workers = new Map<string, NodeView>();
  private satellites = new Map<string, NodeView>();
  private groupLabels = new Map<string, GroupLabelView>();
  private hostById = new Map<string, HostInfo>();
  private branches = new Map<string, BranchView>();
  private workerOrder: NodeView[] = [];
  private satelliteOrder: NodeView[] = [];
  private branchOrder: BranchView[] = [];
  private labelOrder: LabelItem[] = [];
  private firstState = true;

  private pulses: Pulse[] = [];
  private sparks: Spark[] = [];
  private rects = new Float32Array(MAX_RECTS * 4);
  private rectCount = 0;
  private scratch = { x: 0, y: 0 };
  private scratch2 = { x: 0, y: 0 };

  private hubR = 60;
  private rw = 130;
  private rs = 180;
  private nodeR = 20;
  private stats = { workers: 0, agents: 0, branches: 0 };
  private personX = 0;
  private personY = 0;
  private personR = 8;
  private personLabel: TextSprite | null = null;
  private personLabelEpoch = 0;

  /* ------------------------------------------------------ camera + select */
  private camera = new Camera();
  private zoomApplied = -1;
  private selectedId: string | null = null;
  private pDown = false;
  private pMoved = false;
  private pId = -1;
  private pX0 = 0;
  private pY0 = 0;
  private pLastT = 0;

  /** Fires on click-select (id) or click on empty space (null). */
  onSelect: ((id: string | null) => void) | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    sprites: SpriteCache,
    opts: WheelOptions,
  ) {
    this.ctx = canvas.getContext('2d', { alpha: true })!;
    this.sprites = sprites;
    this.reduced = opts.reducedMotion;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    for (let i = 0; i < MAX_PULSES; i++) {
      this.pulses.push({ active: false, t0: 0, dur: 1000, fromId: '', toId: '', toBranch: false, color: '#fff', curved: false, burst: false, person: false });
    }
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({ active: false, x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, color: '#fff', size: 8 });
    }
  }

  setReducedMotion(v: boolean): void {
    this.reduced = v;
  }

  getStats(): { workers: number; agents: number; branches: number } {
    return this.stats;
  }

  invalidateText(): void {
    this.epoch++;
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
  }

  get selected(): string | null {
    return this.selectedId;
  }

  /** Selection ring, shared by workers, satellites and the hub. */
  private strokeSelection(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number): void {
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = PAPER_HEX;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(x, y, r + 3.5, 0, TAU);
    ctx.stroke();
    ctx.globalAlpha = alpha * 0.9;
    ctx.fillStyle = PAPER_HEX;
    ctx.fillRect(x - 1, y - r - 8, 2, 3);
  }

  private pointerPos(e: PointerEvent): { x: number; y: number; angle: number } {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    return { x, y, angle: Math.atan2(y - this.cy, x - this.cx) };
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    const p = this.pointerPos(e);
    this.pDown = true;
    this.pMoved = false;
    this.pId = e.pointerId;
    this.pX0 = p.x;
    this.pY0 = p.y;
    this.pLastT = performance.now();
    this.camera.grab(p.angle);
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* jsdom */
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.pDown || e.pointerId !== this.pId) return;
    const p = this.pointerPos(e);
    if (!this.pMoved && Math.hypot(p.x - this.pX0, p.y - this.pY0) > 4) this.pMoved = true;
    const now = performance.now();
    const dt = (now - this.pLastT) / 1000;
    this.pLastT = now;
    this.camera.dragTo(p.angle, dt);
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.pDown || e.pointerId !== this.pId) return;
    this.pDown = false;
    const p = this.pointerPos(e);
    if (!this.pMoved) {
      const hit = this.hitTest(p.x, p.y);
      this.onSelect?.(hit);
    }
    this.camera.release(!this.reduced);
  };

  private onPointerCancel = (e: PointerEvent): void => {
    if (e.pointerId !== this.pId) return;
    this.pDown = false;
    this.camera.release(false);
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.camera.zoomBy(e.deltaY / 120);
  };

  private hitTest(x: number, y: number): string | null {
    const coord = this.state?.coordinator ?? null;
    const items: { id: string; x: number; y: number; r: number }[] = [];
    if (coord) items.push({ id: coord.id, x: this.cx, y: this.cy, r: this.hubR });
    for (const v of this.workers.values()) if (v.alpha > 0.3) items.push(v);
    for (const v of this.satellites.values()) if (v.alpha > 0.3) items.push(v);
    const hit = hitTestNode(items, x, y);
    return hit ? hit.id : null;
  }

  reset(): void {
    this.workers.clear();
    this.satellites.clear();
    this.groupLabels.clear();
    this.hostById.clear();
    this.branches.clear();
    this.workerOrder = [];
    this.satelliteOrder = [];
    this.branchOrder = [];
    this.labelOrder = [];
    this.state = null;
    this.firstState = true;
    this.hubAppear = 0;
    this.hubFlash = 0;
    this.hubState = 'unknown';
    this.hubDensity = densityForState('unknown');
    this.hubKey = '';
    this.selectedId = null;
    this.camera.reset();
    this.zoomApplied = -1;
    for (const p of this.pulses) p.active = false;
    for (const s of this.sparks) s.active = false;
  }

  resize(cssW: number, cssH: number, backingW: number, backingH: number, insetL: number, insetR: number): void {
    this.cssW = cssW;
    this.cssH = cssH;
    this.insetL = insetL;
    this.insetR = insetR;
    this.canvas.width = Math.max(1, Math.round(backingW));
    this.canvas.height = Math.max(1, Math.round(backingH));
    this.bs = this.canvas.width / Math.max(1, cssW);
    this.sprites.setScale(this.bs);
    this.layout();
    this.epoch++;
    this.buildBackground();
  }

  private layout(): void {
    const free = Math.max(120, this.cssW - this.insetL - this.insetR);
    const hLimit = this.cssH / 2 - 30;
    const wLimit = free / (2 * 1.62);
    this.R = Math.max(70, Math.max(hLimit * 0.62, Math.min(hLimit, wLimit))) * this.camera.zoom;
    this.cx = this.insetL + free / 2;
    this.cy = this.cssH / 2 + 2;
    if (this.cx - this.R - 60 < 0 || this.cx + this.R + 60 > this.cssW) this.cx = this.cssW / 2;
    this.hubR = this.R * 0.3;
    this.rw = this.R * 0.6;
    this.rs = this.R * 0.8;
    this.recomputeNodeSize();
    this.layoutPerson();
  }

  private layoutPerson(): void {
    const free = Math.max(120, this.cssW - this.insetL - this.insetR);
    const rightEdge = this.insetL + free;
    const offset = Math.min(this.R * 1.34, Math.max(this.R * 1.08, free / 2 - 34));
    let x = this.cx + offset;
    let y = this.cy + this.R * 0.03;
    const crowded = x - (this.cx + this.R * 1.18) < 18 || x + 28 > rightEdge;
    if (crowded) {
      x = rightEdge - 32;
      y = this.cy - this.R * 0.86;
    }
    this.personR = clamp(this.R * 0.038, 6, 10);
    this.personX = clamp(x, this.insetL + 24, Math.max(this.insetL + 24, rightEdge - 24));
    this.personY = clamp(y, 32, this.cssH - 32);
  }

  private recomputeNodeSize(): void {
    const n = Math.max(1, this.workerOrder.length);
    const spacing = (TAU * this.rw) / n;
    this.nodeR = clamp(Math.min(this.R * 0.105, spacing * 0.38), 7, 44);
  }

  private buildBackground(): void {
    const c = document.createElement('canvas');
    c.width = this.canvas.width;
    c.height = this.canvas.height;
    const g = c.getContext('2d')!;
    g.scale(this.bs, this.bs);
    const { cx, cy, R } = this;
    g.fillStyle = '#0e0f10';
    g.fillRect(0, 0, this.cssW, this.cssH);

    const rings = new DotBatch(this.bs);
    for (const [f, spacing, size] of [
      [this.rw / R, 5.4, 1.55],
      [this.rs / R, 5.8, 1.35],
      [1.0, 5.2, 1.7],
      [1.17, 6.2, 1.25],
    ] as const) {
      rings.arc(cx, cy, R * f, 0, TAU, { spacing, size, closed: true });
    }
    rings.arc(cx, cy, R + 7, 0, TAU, { spacing: 5.6, size: 1.55, closed: true });
    g.fillStyle = PAPER_HEX;
    g.globalAlpha = 0.13;
    rings.fill(g);

    const ticks = new DotBatch(this.bs);
    const count = 96;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU;
      const long = i % 8 === 0;
      const r0 = R * 1.13;
      const r1 = R * (long ? 1.18 : 1.155);
      ticks.line(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0, cx + Math.cos(a) * r1, cy + Math.sin(a) * r1, {
        spacing: 3,
        size: long ? 1.35 : 1.05,
      });
    }
    g.globalAlpha = 0.09;
    ticks.fill(g);
    g.globalAlpha = 1;
    this.bg = c;
  }

  /* ----------------------------------------------------------------- data */

  setState(state: VizState): void {
    this.state = state;
    const first = this.firstState;
    this.firstState = false;
    this.hostById = new Map((state.hosts ?? []).map((host) => [host.id, host]));

    const workers = state.agents.filter((a) => a.role === 'worker');
    const agents = state.agents.filter((a) => a.role === 'agent');
    this.syncNodes(this.workers, this.workerOrder, workers, 'worker', first);
    this.syncNodes(this.satellites, this.satelliteOrder, agents, 'agent', first);
    this.workerOrder = this.workerOrder.filter((v) => !v.leaving);
    this.satelliteOrder = this.satelliteOrder.filter((v) => !v.leaving);
    // Satellites cluster by host, then project: stable-sort the ring so
    // same-host agents occupy adjacent slots and the group arcs read as
    // per-host neighbourhoods with project arcs nested inside them.
    this.satelliteOrder.sort(
      (a, b) =>
        this.satelliteHostSortKey(a).localeCompare(this.satelliteHostSortKey(b)) ||
        this.satelliteProjectKey(a).localeCompare(this.satelliteProjectKey(b)) ||
        a.id.localeCompare(b.id),
    );
    this.syncBranches(state.branches, first);
    this.recomputeNodeSize();

    this.stats.workers = workers.length;
    this.stats.agents = agents.length;
    this.stats.branches = state.branches.length;

    const hubState: AgentState = orchestratorHubModel(state.run, state.coordinator).state;
    if (hubState !== this.hubState) this.hubFlash = 1;
    this.hubState = hubState;
    const key = `${state.run?.id ?? ''}|${state.run?.objective ?? ''}|${state.coordinator?.id ?? ''}|${state.coordinator?.agent ?? ''}|${state.coordinator?.model ?? ''}|${state.coordinator?.title ?? ''}|${state.coordinator?.currentTaskTitle ?? ''}|${state.coordinator?.devinSessionId ?? ''}`;
    if (key !== this.hubKey) {
      this.hubKey = key;
      this.hubLabel.epoch = 0;
    }
    this.rebuildLabelOrder();
  }

  private syncNodes(map: Map<string, NodeView>, order: NodeView[], list: AgentNode[], kind: 'worker' | 'agent', first: boolean): void {
    const seen = new Set<string>();
    let fresh = 0;
    for (const data of list) {
      seen.add(data.id);
      let v = map.get(data.id);
      if (!v) {
        v = {
          id: data.id,
          kind,
          data,
          angle: 0,
          radius: 0,
          appear: 0,
          delay: first ? order.length * 0.07 : fresh * 0.1,
          leaving: false,
          gone: false,
          from: data.state,
          to: data.state,
          mix: 1,
          flash: 0,
          stall: 0,
          density: densityForState(data.state),
          phase: Math.random() * TAU,
          x: this.cx,
          y: this.cy,
          r: 0,
          alpha: 0,
          labelVis: 0,
          labelPrio: 0,
          label: { a: null, b: null, c: null, d: null, epoch: 0 },
          mono: null,
          monoEpoch: 0,
          linkOffset: Math.random() * 20,
          lx: 0,
          ly: 0,
        };
        fresh++;
        v.radius = this.hubR * 0.4;
        map.set(data.id, v);
        order.push(v);
        v.angle = this.slotAngleFor(kind, order.length - 1, order.length);
      } else {
        if (v.leaving) {
          v.leaving = false;
          if (!order.includes(v)) order.push(v);
        }
        if (v.to !== data.state) {
          v.from = v.to;
          v.to = data.state;
          v.mix = 0;
          v.flash = Math.max(v.flash, 0.9);
        }
        const labelChanged = v.data.model !== data.model || v.data.title !== data.title || v.data.currentTaskTitle !== data.currentTaskTitle || v.data.stall?.detail !== data.stall?.detail || v.data.project !== data.project;
        v.data = data;
        if (labelChanged) v.label.epoch = 0;
        if (v.monoEpoch && v.data.model !== data.model) v.monoEpoch = 0;
      }
    }
    for (const [id, v] of map) {
      if (!seen.has(id) && !v.leaving) {
        v.leaving = true;
        const idx = order.indexOf(v);
        if (idx >= 0) order.splice(idx, 1);
      }
    }
  }

  private syncBranches(list: BranchNode[], first: boolean): void {
    const seen = new Set<string>();
    let fresh = 0;
    for (const data of list) {
      seen.add(data.id);
      let v = this.branches.get(data.id);
      if (!v) {
        v = {
          id: data.id,
          data,
          angle: 0,
          width: 0.03,
          added: data.linesAdded ?? 0,
          removed: data.linesRemoved ?? 0,
          appear: 0,
          delay: first ? this.branchOrder.length * 0.025 : fresh * 0.08,
          leaving: false,
          gone: false,
          flash: 0,
          x: 0,
          y: 0,
          screenAngle: 0,
          labelVis: 0,
          label: { a: null, b: null, c: null, d: null, epoch: 0 },
          lx: 0,
          ly: 0,
          want: 0,
        };
        fresh++;
        this.branches.set(data.id, v);
        this.branchOrder.push(v);
        v.angle = -Math.PI / 2 + ((this.branchOrder.length - 1) / this.branchOrder.length) * TAU;
      } else {
        if (v.leaving) {
          v.leaving = false;
          if (!this.branchOrder.includes(v)) this.branchOrder.push(v);
        }
        if (v.data.name !== data.name || v.data.linesAdded !== data.linesAdded || v.data.linesRemoved !== data.linesRemoved) v.label.epoch = 0;
        v.data = data;
      }
    }
    for (const [id, v] of this.branches) {
      if (!seen.has(id) && !v.leaving) {
        v.leaving = true;
        const idx = this.branchOrder.indexOf(v);
        if (idx >= 0) this.branchOrder.splice(idx, 1);
      }
    }
  }

  private satelliteProjectKey(v: NodeView): string {
    return (v.data.project ?? v.data.repo ?? 'other').toLowerCase();
  }

  private satelliteProjectLabel(v: NodeView): string {
    return v.data.project ?? v.data.repo ?? 'other';
  }

  /** Contiguous same-project runs along the satellite ring, in ring order. */
  private satelliteGroups(): { key: string; label: string; a0: number; a1: number; count: number }[] {
    const groups: { key: string; label: string; a0: number; a1: number; count: number }[] = [];
    for (const v of this.satelliteOrder) {
      if (v.leaving || v.appear <= 0.05) {
        continue;
      }
      const key = this.satelliteProjectKey(v);
      const angle = v.angle + this.rotS;
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.a1 = Math.max(last.a1, angle);
        last.count++;
        continue;
      }
      groups.push({ key, label: this.satelliteProjectLabel(v), a0: angle, a1: angle, count: 1 });
    }
    return groups;
  }

  /* ------------------------------------------------------------ host info */

  private satelliteHostSortKey(v: NodeView): string {
    // Local sorts first; remotes order by display name so neighbourhoods are
    // deterministic between snapshots.
    return this.hostKeyFor(v.data.hostId) === 'local' ? '' : this.hostNameFor(this.hostKeyFor(v.data.hostId), v.data.host);
  }

  private hostKeyFor(hostId: string | null | undefined): string {
    return hostId && hostId !== 'local' ? hostId : 'local';
  }

  private hostNameFor(hostId: string, fallback: string | null | undefined): string {
    if (hostId === 'local') return this.hostById.get('local')?.name ?? 'this machine';
    return this.hostById.get(hostId)?.name ?? fallback ?? hostId;
  }

  private hostStateFor(hostId: string | null | undefined): HostInfo['state'] {
    const key = this.hostKeyFor(hostId);
    if (key === 'local') return 'live';
    return this.hostById.get(key)?.state ?? 'unreachable';
  }

  /** Last-known data on a non-live host reads dimmer — still shown, never faked. */
  private hostDim(hostId: string | null | undefined): number {
    switch (this.hostStateFor(hostId)) {
      case 'live':
        return 1;
      case 'stale':
        return 0.55;
      default:
        return 0.3;
    }
  }

  /** Contiguous same-host runs along the satellite ring, in ring order. */
  private hostGroups(): { key: string; label: string; state: HostInfo['state']; a0: number; a1: number; count: number }[] {
    const groups: { key: string; label: string; state: HostInfo['state']; a0: number; a1: number; count: number }[] = [];
    for (const v of this.satelliteOrder) {
      if (v.leaving || v.appear <= 0.05) {
        continue;
      }
      const key = this.hostKeyFor(v.data.hostId);
      const angle = v.angle + this.rotS;
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.a1 = Math.max(last.a1, angle);
        last.count++;
        continue;
      }
      groups.push({ key, label: this.hostNameFor(key, v.data.host), state: this.hostStateFor(key), a0: angle, a1: angle, count: 1 });
    }
    return groups;
  }

  private rebuildLabelOrder(): void {
    const items: LabelItem[] = [];
    const stalled: NodeView[] = [];
    const rest: NodeView[] = [];
    for (const v of this.workerOrder) (v.data.stall ? stalled : rest).push(v);
    rest.sort((a, b) => stateRank(a.data) - stateRank(b.data));
    for (const v of stalled) items.push({ node: v, branch: null });
    for (const v of rest) items.push({ node: v, branch: null });
    const bs = [...this.branchOrder].sort((a, b) => b.data.name.length * 0 + (b.added + b.removed) - (a.added + a.removed));
    for (const b of bs) items.push({ node: null, branch: b });
    for (const v of this.satelliteOrder) items.push({ node: v, branch: null });
    this.labelOrder = items;
  }

  private slotAngleFor(kind: 'worker' | 'agent', index: number, count: number): number {
    const base = kind === 'worker' ? -Math.PI / 2 : -Math.PI / 2 + Math.PI / Math.max(3, count);
    return base + (index / Math.max(1, count)) * TAU;
  }

  /* --------------------------------------------------------------- events */

  pushEvents(events: VizEvent[], now: number): void {
    const batch = events.length > 40 ? events.slice(-40) : events;
    let i = 0;
    for (const ev of batch) {
      const delay = Math.min(i, 12) * 55;
      i++;
      switch (ev.type) {
        case 'message_sent':
        case 'person_message':
          if (ev.agentId && ev.targetId) this.spawnPulse(ev.agentId, ev.targetId, MESSAGE_HEX, now + delay, false);
          break;
        case 'tool_call':
          if (ev.agentId) this.spawnSparks(ev.agentId, ev.toolKind ?? 'other');
          break;
        case 'commit':
          this.onCommit(ev, now + delay);
          break;
        case 'agent_started':
        case 'task_started':
        case 'stall_detected':
        case 'task_done':
        case 'task_failed':
        case 'report':
        case 'state_changed': {
          const v = ev.agentId ? this.workers.get(ev.agentId) ?? this.satellites.get(ev.agentId) : undefined;
          if (v) v.flash = Math.max(v.flash, ev.type === 'stall_detected' ? 1 : 0.8);
          else if (ev.agentId && this.state?.coordinator?.id === ev.agentId) this.hubFlash = 1;
          break;
        }
        default:
          break;
      }
    }
  }

  private onCommit(ev: VizEvent, at: number): void {
    let b = ev.branchId ? this.branches.get(ev.branchId) : undefined;
    if (!b && ev.agentId) {
      for (const v of this.branchOrder) {
        if (v.data.agentIds.includes(ev.agentId)) {
          b = v;
          break;
        }
      }
    }
    if (!b) {
      if (ev.agentId) this.spawnSparks(ev.agentId, 'edit');
      return;
    }
    b.flash = 1;
    if (ev.agentId && this.workers.has(ev.agentId) && !this.reduced) this.spawnPulse(ev.agentId, b.id, MESSAGE_HEX, at, true);
  }

  private spawnPulse(fromId: string, toId: string, color: string, at: number, toBranch: boolean): void {
    const coordId = this.state?.coordinator?.id ?? null;
    const endpoint = (id: string): boolean => id === PERSON_NODE_ID || id === coordId || this.workers.has(id) || this.satellites.has(id);
    const hasFrom = endpoint(fromId);
    const hasTo = toBranch ? this.branches.has(toId) : endpoint(toId);
    if (!hasFrom || !hasTo) return;
    const person = fromId === PERSON_NODE_ID || toId === PERSON_NODE_ID;

    // Dense event bursts are represented faithfully as a train, but multiple
    // near-simultaneous packets on one edge collapse into one cluster. This is
    // the only lossy step and it is deliberately per-edge, short-windowed, and
    // independent of event kind.
    const coalesceMs = person ? 1400 : 550;
    for (const active of this.pulses) {
      if (!active.active || active.toBranch !== toBranch) continue;
      const same = active.fromId === fromId && active.toId === toId;
      const reverse = active.fromId === toId && active.toId === fromId;
      if ((same || reverse) && Math.abs(active.t0 - at) < coalesceMs) return;
    }

    let slot: Pulse | null = null;
    for (const p of this.pulses) {
      if (!p.active) {
        slot = p;
        break;
      }
    }
    if (!slot) return;
    slot.active = true;
    slot.t0 = at;
    slot.dur = this.reduced ? 700 : person ? 1250 : toBranch ? 900 : 1050;
    slot.fromId = fromId;
    slot.toId = toId;
    slot.toBranch = toBranch;
    slot.color = color;
    slot.curved = !person && !toBranch && fromId !== coordId && toId !== coordId;
    slot.burst = false;
    slot.person = person;
  }

  private spawnSparks(id: string, kind: keyof typeof TOOL_HEX): void {
    const v = this.workers.get(id);
    if (!v) return;
    v.flash = Math.max(v.flash, 0.35);
    if (this.reduced) return;
    const color = TOOL_HEX[kind];
    const n = kind === 'edit' ? 4 : 5;
    const out = Math.atan2(v.y - this.cy, v.x - this.cx);
    for (let i = 0; i < n; i++) {
      const s = this.sparks.find((p) => !p.active);
      if (!s) return;
      const a = out + (Math.random() - 0.5) * 1.7;
      const sp = 38 + Math.random() * 70;
      s.active = true;
      s.x = v.x + Math.cos(a) * v.r;
      s.y = v.y + Math.sin(a) * v.r;
      s.vx = Math.cos(a) * sp;
      s.vy = Math.sin(a) * sp;
      s.life = 0;
      s.max = 0.55 + Math.random() * 0.5;
      s.color = color;
      s.size = 7 + Math.random() * 7;
    }
  }

  /* ---------------------------------------------------------------- frame */

  frame(timeMs: number, dtMs: number): void {
    const dt = Math.min(0.05, dtMs / 1000);
    this.time = timeMs;
    const ctx = this.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    if (this.bg) ctx.drawImage(this.bg, 0, 0);
    ctx.setTransform(this.bs, 0, 0, this.bs, 0, 0);

    this.update(dt, timeMs);
    this.drawBranchArcs(ctx);
    this.drawLinks(ctx);
    this.drawSatellites(ctx);
    this.drawNodes(ctx);
    this.drawPerson(ctx);
    this.drawHub(ctx, timeMs);
    this.placeLabels();
    this.drawPulses(ctx, timeMs);
    this.drawSparks(ctx, dt);
    this.drawLabels(ctx, dt);
    this.drawStallRings(ctx, timeMs);
  }

  private update(dt: number, t: number): void {
    const nW = this.workerOrder.length;
    const nS = this.satelliteOrder.length;
    this.camera.update(dt, this.reduced);
    this.rotW = this.rotS = this.rotB = this.camera.rot;
    if (this.camera.zoomIndex !== this.zoomApplied) {
      this.zoomApplied = this.camera.zoomIndex;
      this.layout();
      this.buildBackground();
    }
    this.hubAppear = Math.min(1, this.hubAppear + dt * 1.6);
    this.hubFlash = Math.max(0, this.hubFlash - dt * 1.5);
    const hubTargetDensity = densityForState(this.hubState);
    this.hubDensity = this.reduced ? hubTargetDensity : damp(this.hubDensity, hubTargetDensity, 4.5, dt);
    const settle = (v: NodeView, index: number, count: number, ringR: number): void => {
      if (v.delay > 0) {
        v.delay -= dt;
        return;
      }
      if (v.leaving) {
        v.appear = Math.max(0, v.appear - dt * 2.2);
        v.radius = damp(v.radius, this.hubR * 0.6, 3, dt);
        if (v.appear <= 0) v.gone = true;
      } else {
        v.appear = Math.min(1, v.appear + dt * 1.5);
        const target = this.slotAngleFor(v.kind, index, count);
        v.angle += angleDelta(v.angle, target) * (1 - Math.exp(-4.2 * dt));
        v.radius = damp(v.radius, ringR, 3.4, dt);
      }
      if (this.reduced) {
        v.mix = 1;
        v.density = densityForState(v.to);
      } else {
        if (v.mix < 1) v.mix = Math.min(1, v.mix + dt * 4.4);
        v.density = damp(v.density, densityForState(v.to), 4.5, dt);
      }
      v.flash = Math.max(0, v.flash - dt * 1.7);
      v.stall = damp(v.stall, v.data.stall ? 1 : 0, 6, dt);
    };

    for (let i = 0; i < nW; i++) settle(this.workerOrder[i]!, i, nW, this.rw);
    for (let i = 0; i < nS; i++) settle(this.satelliteOrder[i]!, i, nS, this.rs);
    for (const [id, v] of this.workers) {
      if (v.leaving) settle(v, 0, 1, this.rw);
      if (v.gone) this.workers.delete(id);
    }
    for (const [id, v] of this.satellites) {
      if (v.leaving) settle(v, 0, 1, this.rs);
      if (v.gone) this.satellites.delete(id);
    }

    const maxChurn = Math.max(1, ...this.branchOrder.map((b) => (b.data.linesAdded ?? 0) + (b.data.linesRemoved ?? 0)));
    const nB = this.branchOrder.length;
    const slot = nB > 0 ? TAU / nB : TAU;
    for (let i = 0; i < nB; i++) {
      const b = this.branchOrder[i]!;
      if (b.delay > 0) {
        b.delay -= dt;
        continue;
      }
      const target = -Math.PI / 2 + (i / nB) * TAU;
      b.angle += angleDelta(b.angle, target) * (1 - Math.exp(-4 * dt));
      const churn = (b.data.linesAdded ?? 0) + (b.data.linesRemoved ?? 0);
      const wTarget = Math.min(slot * 0.74, 0.035 + 0.2 * Math.sqrt(churn / maxChurn));
      b.width = damp(b.width, wTarget, 3, dt);
      b.added = damp(b.added, b.data.linesAdded ?? 0, 3, dt);
      b.removed = damp(b.removed, b.data.linesRemoved ?? 0, 3, dt);
      b.appear = Math.min(1, b.appear + dt * 1.6);
      b.flash = Math.max(0, b.flash - dt * 1.1);
    }
    for (const [id, b] of this.branches) {
      if (b.leaving) {
        b.appear = Math.max(0, b.appear - dt * 2.4);
        b.flash = Math.max(0, b.flash - dt * 1.1);
        if (b.appear <= 0) {
          this.branches.delete(id);
        }
      }
    }
    void t;
  }

  private place(v: NodeView, ringRot: number): void {
    const a = v.angle + ringRot;
    v.x = this.cx + Math.cos(a) * v.radius;
    v.y = this.cy + Math.sin(a) * v.radius;
    const base = v.kind === 'worker' ? this.nodeR : Math.max(5, this.R * 0.026);
    v.r = base * easeOutBack(clamp(v.appear, 0, 1)) * (v.kind === 'worker' ? 1 : 1);
    if (!Number.isFinite(v.r) || v.r < 0) v.r = 0;
    v.alpha = easeOutCubic(clamp(v.appear, 0, 1));
  }

  /* -------------------------------------------------------------- drawing */

  private drawBranchArcs(ctx: CanvasRenderingContext2D): void {
    const { cx, cy, R } = this;
    const paperBatches = new Map<number, DotBatch>();
    const tickBatches = new Map<string, DotBatch>();
    const batchFor = (alpha: number): DotBatch => {
      const key = Math.max(1, Math.round(alpha * 50));
      let batch = paperBatches.get(key);
      if (!batch) {
        batch = new DotBatch(this.bs);
        paperBatches.set(key, batch);
      }
      return batch;
    };
    const tickFor = (color: string, alpha: number): DotBatch => {
      const key = `${color}|${Math.max(1, Math.round(alpha * 50))}`;
      let batch = tickBatches.get(key);
      if (!batch) {
        batch = new DotBatch(this.bs);
        tickBatches.set(key, batch);
      }
      return batch;
    };

    for (const b of this.branches.values()) {
      const a = b.angle + this.rotB;
      b.screenAngle = a;
      b.x = cx + Math.cos(a) * R;
      b.y = cy + Math.sin(a) * R;
      if (b.appear <= 0.01) continue;
      const w = b.width * b.appear;
      const known = b.data.linesAdded !== null || b.data.linesRemoved !== null;
      const add = Math.max(0, b.added);
      const rem = Math.max(0, b.removed);
      const total = add + rem;
      const fa = known && total > 0 ? add / total : 1;
      const a0 = a - w / 2;
      const a1 = a + w / 2;
      const split = a0 + (a1 - a0) * fa;
      batchFor(b.appear * (known ? 0.32 : 0.18)).arc(cx, cy, R, a0, a1, { spacing: 5.2, size: known ? 1.65 : 1.3 });

      if (known && total > 0) {
        const tickCount = (n: number, span: number): number => {
          const byMagnitude = clamp(Math.ceil(Math.log10(n + 1) * 2), 1, 5);
          const byRoom = Math.max(1, Math.floor(span / 0.026));
          return Math.min(byMagnitude, byRoom);
        };
        const addTicks = (n: number, color: string, from: number, to: number): void => {
          const span = to - from;
          if (n <= 0 || span <= 0.012) return;
          const count = tickCount(n, span);
          const batch = tickFor(color, b.appear * 0.62);
          for (let i = 0; i < count; i++) {
            const k = count === 1 ? 0.5 : i / (count - 1);
            const aa = from + span * (0.14 + 0.72 * k);
            for (const rr of [R - 2.8, R + 2.8]) batch.dot(cx + Math.cos(aa) * rr, cy + Math.sin(aa) * rr, 1.45);
          }
        };
        addTicks(add, ADDED_HEX, a0, split);
        addTicks(rem, REMOVED_HEX, split, a1);
      }

      if (b.flash > 0.02) batchFor(b.appear * b.flash * 0.72).arc(cx, cy, R, a0, a1, { spacing: 3.4, size: 2.0 });
    }

    ctx.fillStyle = PAPER_HEX;
    for (const [alphaKey, batch] of paperBatches) {
      ctx.globalAlpha = alphaKey / 50;
      batch.fill(ctx);
    }
    for (const [key, batch] of tickBatches) {
      const [color, alphaKey] = key.split('|');
      ctx.fillStyle = color!;
      ctx.globalAlpha = Number(alphaKey) / 50;
      batch.fill(ctx);
    }
    ctx.globalAlpha = 1;
  }

  private drawLinks(ctx: CanvasRenderingContext2D): void {
    const cx = this.cx;
    const cy = this.cy;
    const hubEdge = hubNodeRadius(this.hubR, this.hubAppear) + 3;
    const batches = new Map<string, { batch: DotBatch; alpha: number }>();
    const batchFor = (alpha: number, spacing: number, size: number): DotBatch => {
      const alphaKey = Math.max(1, Math.round(alpha * 50));
      const key = `${alphaKey}|${spacing}|${size}`;
      let entry = batches.get(key);
      if (!entry) {
        entry = { batch: new DotBatch(this.bs), alpha: alphaKey / 50 };
        batches.set(key, entry);
      }
      return entry.batch;
    };

    for (const v of this.workers.values()) {
      this.place(v, this.rotW);
      if (v.alpha <= 0.02) continue;
      const dx = v.x - cx;
      const dy = v.y - cy;
      const d = Math.hypot(dx, dy) || 1;
      const ux = dx / d;
      const uy = dy / d;
      const x0 = cx + ux * hubEdge;
      const y0 = cy + uy * hubEdge;
      const x1 = v.x - ux * (v.r + 3);
      const y1 = v.y - uy * (v.r + 3);
      const stateAlpha = v.to === 'working' ? 0.66 : v.to === 'waiting' ? 0.38 : v.to === 'failed' ? 0.26 : v.to === 'done' || v.to === 'parked' ? 0.1 : 0.18;
      const spacing = v.to === 'working' ? 5.2 : 7.2;
      const size = v.to === 'working' ? 1.75 : 1.35;
      batchFor(stateAlpha * v.alpha, spacing, size).line(x0, y0, x1, y1, { spacing, size });
    }

    ctx.fillStyle = PAPER_HEX;
    for (const entry of batches.values()) {
      ctx.globalAlpha = entry.alpha;
      entry.batch.fill(ctx);
    }

    // The human endpoint is fixed outside the wheel and joined to the hub by the
    // same dotted medium. Traffic over it is carried by packet clusters, not hue.
    const dx = this.personX - cx;
    const dy = this.personY - cy;
    const d = Math.hypot(dx, dy) || 1;
    const ux = dx / d;
    const uy = dy / d;
    const personLink = new DotBatch(this.bs);
    personLink.line(cx + ux * hubEdge, cy + uy * hubEdge, this.personX - ux * (this.personR + 3), this.personY - uy * (this.personR + 3), {
      spacing: 6.5,
      size: 1.55,
    });
    ctx.fillStyle = PAPER_HEX;
    ctx.globalAlpha = 0.32;
    personLink.fill(ctx);
    ctx.globalAlpha = 1;
  }

  /** Pinning a run scopes the view: unaffiliated agents dim rather than vanish. */
  private satelliteDim(): number {
    return this.state?.pinnedRunId ? 0.42 : 1;
  }

  private drawSatellites(ctx: CanvasRenderingContext2D): void {
    const dim = this.satelliteDim();

    // A hairline bracket outside each same-project neighbourhood — the honest
    // reading of "these agents belong to one checkout", with no fake links.
    // The project name rides on the arc itself (see placeLabels).
    const groups = this.satelliteGroups();
    if (groups.length > 0) {
      const arcs = new DotBatch(this.bs);
      const slot = TAU / Math.max(1, this.satelliteOrder.length);
      const r0 = this.rs + 14;
      for (const g of groups) {
        const pad = slot * 0.3;
        arcs.arc(this.cx, this.cy, r0, g.a0 - pad, g.a1 + pad, { spacing: 4.4, size: 1.4 });
        for (const a of [g.a0 - pad, g.a1 + pad]) {
          arcs.line(this.cx + Math.cos(a) * (r0 - 4), this.cy + Math.sin(a) * (r0 - 4), this.cx + Math.cos(a) * (r0 + 4), this.cy + Math.sin(a) * (r0 + 4), {
            spacing: 3.2,
            size: 1.4,
          });
        }
      }
      ctx.fillStyle = PAPER_HEX;
      ctx.globalAlpha = 0.3 * dim;
      arcs.fill(ctx);
    }

    // One outer arc per host neighbourhood — the shared wheel's honest answer
    // to "which machine owns these agents". Hosts nest outside projects: a
    // machine owns its checkouts, never the reverse. Non-live hosts draw fainter.
    const hostGroups = (this.state?.hosts?.length ?? 0) > 1 ? this.hostGroups() : [];
    if (hostGroups.some((g) => g.key !== 'local')) {
      const slot = TAU / Math.max(1, this.satelliteOrder.length);
      const r0 = this.rs + 28;
      for (const g of hostGroups) {
        const pad = slot * 0.44;
        const arcs = new DotBatch(this.bs);
        arcs.arc(this.cx, this.cy, r0, g.a0 - pad, g.a1 + pad, { spacing: 5.2, size: 1.5 });
        for (const a of [g.a0 - pad, g.a1 + pad]) {
          arcs.line(this.cx + Math.cos(a) * (r0 - 5), this.cy + Math.sin(a) * (r0 - 5), this.cx + Math.cos(a) * (r0 + 5), this.cy + Math.sin(a) * (r0 + 5), {
            spacing: 3.4,
            size: 1.5,
          });
        }
        ctx.fillStyle = PAPER_HEX;
        ctx.globalAlpha = (g.state === 'live' ? 0.34 : g.state === 'stale' ? 0.18 : 0.1) * dim;
        arcs.fill(ctx);
      }
    }

    for (const v of this.satellites.values()) {
      this.place(v, this.rotS);
      if (v.alpha <= 0.02) continue;
      const hdim = this.hostDim(v.data.hostId);
      const sprite = this.sprites.halftoneDisc(v.r, v.density * 0.72, PAPER_HEX);
      const vis = visibilityForState(v.to);
      ctx.globalAlpha = v.alpha * dim * hdim * Math.min(1, vis * 0.78 + v.flash * 0.22);
      ctx.drawImage(sprite.canvas, v.x - sprite.w / 2, v.y - sprite.h / 2, sprite.w, sprite.h);
      this.drawStateMark(ctx, v.x, v.y, v.r, v.to, v.alpha * dim * hdim);
      if (v.id === this.selectedId) this.strokeSelection(ctx, v.x, v.y, v.r, v.alpha);
    }
    ctx.globalAlpha = 1;
  }

  private drawNodes(ctx: CanvasRenderingContext2D): void {
    const sec = this.time / 1000;
    for (const v of this.workers.values()) {
      if (v.alpha <= 0.02) continue;
      const hdim = this.hostDim(v.data.hostId);
      const { x, y, r } = v;
      const settle = easeOutCubic(v.mix);
      const residueScale = v.to === 'done' ? lerp(1, 0.82, settle) : v.to === 'failed' ? lerp(1, 0.9, settle) : v.to === 'parked' ? lerp(1, 0.86, settle) : 1;
      const drawR = r * residueScale;
      const scanActive = !this.reduced && hdim >= 1 && (v.to === 'working' || v.to === 'waiting') && drawR > 5;
      const scanPhase = scanActive ? ((((this.time / 1000) / (v.to === 'working' ? 2.35 : 3.8)) + v.phase / TAU) % 1 + 1) % 1 : undefined;
      const disc = this.sprites.halftoneDisc(drawR, v.density * (0.55 + 0.45 * hdim), PAPER_HEX);
      const vis = visibilityForState(v.to);
      ctx.globalAlpha = v.alpha * hdim * Math.min(1, vis + v.flash * 0.32);
      ctx.drawImage(disc.canvas, x - disc.w / 2, y - disc.h / 2, disc.w, disc.h);
      if (scanActive && scanPhase !== undefined) {
        const scan = this.sprites.scanlineDisc(drawR, scanPhase, v.to === 'waiting');
        ctx.globalAlpha = v.alpha * (v.to === 'working' ? 0.3 : 0.18);
        ctx.drawImage(scan.canvas, x - scan.w / 2, y - scan.h / 2, scan.w, scan.h);
      }

      if (v.monoEpoch !== this.epoch || !v.mono) {
        v.mono = this.sprites.text(monogram(v.data), { font: ui(650, Math.round(Math.max(9, drawR * 0.78))), color: PAPER_HEX, plate: true, plateColor: '#0e0f10', align: 'center' });
        v.monoEpoch = this.epoch;
      }
      const m = v.mono;
      ctx.globalAlpha = v.alpha * hdim * Math.min(1, (v.to === 'done' || v.to === 'idle' || v.to === 'unknown' || v.to === 'parked' ? 0.58 : 0.92) + v.flash * 0.3);
      ctx.drawImage(m.canvas, x - m.w / 2, y - m.h / 2, m.w, m.h);
      this.drawStateMark(ctx, x, y, r, v.to, v.mix * v.alpha * hdim);
      if (v.mix < 1) this.drawStateMark(ctx, x, y, r, v.from, (1 - v.mix) * v.alpha * hdim);
      if (v.id === this.selectedId) this.strokeSelection(ctx, x, y, r, v.alpha);
    }
    ctx.globalAlpha = 1;
  }

  private drawStateMark(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, state: AgentState, alpha: number): void {
    if (alpha <= 0.01 || state === 'working') return;
    const pattern = STATE_PATTERNS[state];
    if (!pattern) return;
    const unit = clamp(r * 0.13, 1.45, r > 45 ? 3.0 : 2.15);
    const cols = pattern[0]?.length ?? 5;
    const rows = pattern.length;
    const width = (cols - 1) * unit;
    const height = (rows - 1) * unit;
    const bx = x + r * 0.72;
    const by = y + r * 0.72;
    ctx.globalAlpha = alpha * 0.88;
    ctx.fillStyle = '#0e0f10';
    ctx.beginPath();
    ctx.roundRect(bx - width / 2 - unit, by - height / 2 - unit, width + unit * 2, height + unit * 2, 2);
    ctx.fill();
    const batch = new DotBatch(this.bs);
    for (let yy = 0; yy < rows; yy++) {
      const row = pattern[yy]!;
      for (let xx = 0; xx < row.length; xx++) {
        if (row[xx] !== '#') continue;
        batch.dot(bx - width / 2 + xx * unit, by - height / 2 + yy * unit, unit * 0.72);
      }
    }
    ctx.fillStyle = STATE_HEX[state];
    ctx.globalAlpha = alpha * (state === 'done' ? 0.55 : 0.86);
    batch.fill(ctx);
  }

  private drawPerson(ctx: CanvasRenderingContext2D): void {
    const disc = this.sprites.halftonePerson(this.personR, PAPER_HEX);
    ctx.globalAlpha = 0.92;
    ctx.drawImage(disc.canvas, this.personX - disc.w / 2, this.personY - disc.h / 2, disc.w, disc.h);
    if (this.personLabelEpoch !== this.epoch || !this.personLabel) {
      this.personLabel = this.sprites.text('you', { font: ui(550, 11), color: DIM_HEX, align: 'center' });
      this.personLabelEpoch = this.epoch;
    }
    const label = this.personLabel;
    ctx.globalAlpha = 0.78;
    ctx.drawImage(label.canvas, this.personX - label.w / 2, this.personY + this.personR + 7, label.w, label.h);
    ctx.globalAlpha = 1;
  }

  private drawHub(ctx: CanvasRenderingContext2D, t: number): void {
    const { cx, cy, hubR } = this;
    const coord = this.state?.coordinator ?? null;
    const model = orchestratorHubModel(this.state?.run ?? null, coord);
    const appear = easeOutCubic(this.hubAppear);
    const sec = t / 1000;
    const R = hubNodeRadius(hubR, this.hubAppear);

    // The hub is not a decorative recess with a brand mark inside it: the whole
    // disc is the orchestrator node, constructed from the same density-as-data
    // halftone language as every ring node, scaled up for its exchange role.
    const disc = this.sprites.halftoneDisc(R, this.hubDensity, PAPER_HEX);
    const baseVisibility = model.identified ? model.visibility * 0.9 : model.visibility;
    ctx.globalAlpha = appear * Math.min(1, baseVisibility + this.hubFlash * 0.28);
    ctx.drawImage(disc.canvas, cx - disc.w / 2, cy - disc.h / 2, disc.w, disc.h);

    const scanActive = model.identified && !this.reduced && (model.state === 'working' || model.state === 'waiting') && R > 5;
    if (scanActive) {
      const scanPhase = (((sec / (model.state === 'working' ? 2.9 : 4.4)) % 1) + 1) % 1;
      const scan = this.sprites.scanlineDisc(R, scanPhase, model.state === 'waiting');
      ctx.globalAlpha = appear * (model.state === 'working' ? 0.24 : 0.15);
      ctx.drawImage(scan.canvas, cx - scan.w / 2, cy - scan.h / 2, scan.w, scan.h);
    }

    if (this.hubFlash > 0.02) {
      const flash = new DotBatch(this.bs);
      flash.arc(cx, cy, R + 2, 0, TAU, { spacing: 3.5, size: 2.1, closed: true });
      ctx.fillStyle = PAPER_HEX;
      ctx.globalAlpha = appear * this.hubFlash * 0.76;
      flash.fill(ctx);
    }
    if (coord && coord.id === this.selectedId) {
      this.strokeSelection(ctx, cx, cy, R, appear);
    }

    this.drawStateMark(ctx, cx, cy, R, model.state, appear * (model.identified ? 1 : 0.72));
    this.drawHubText(ctx, R, model, appear);
    ctx.globalAlpha = 1;
  }

  private drawHubText(ctx: CanvasRenderingContext2D, R: number, model: ReturnType<typeof orchestratorHubModel>, appear: number): void {
    const hl = this.hubLabel;
    if (hl.epoch !== this.epoch) {
      // Type is set against the node, not the viewport: the stack lives inside
      // the disc's clear interior and the run id is the first thing dropped.
      const textW = R * 1.3;
      const objectiveFs = clamp(Math.round(R * 0.1), 8, 12);
      const modelFs = clamp(Math.round(R * 0.09), 8, 11);
      const monoFs = clamp(Math.round(R * 0.4), 18, 34);
      const runFs = Math.max(8, Math.round(objectiveFs * 0.75));
      const objLines = R >= 92 ? 2 : 1;
      const run = this.state?.run ?? null;
      const coord = this.state?.coordinator ?? null;
      hl.d = null;
      if (!model.identified) {
        hl.a = this.sprites.text(model.absentTitle ?? 'Orchestrator not identified', { font: ui(550, objectiveFs + 1), color: DIM_HEX, plate: true, plateColor: PLATE, align: 'center', maxWidth: textW, maxLines: 3 });
        hl.b = null;
        hl.c = run ? this.sprites.text(run.id, { font: mono(500, runFs), color: FAINT_HEX, plate: true, plateColor: PLATE, align: 'center', maxWidth: textW }) : null;
      } else if (coord) {
        hl.d = model.monogram ? this.sprites.text(model.monogram, { font: ui(700, monoFs), color: PAPER_HEX, plate: true, plateColor: '#0e0f10', align: 'center' }) : null;
        hl.b = this.sprites.text(modelLabel(coord), { font: ui(550, modelFs), color: DIM_HEX, plate: true, plateColor: PLATE, align: 'center', maxWidth: textW });
        const objective = run?.objective ?? taskLabel(coord);
        hl.a = objective ? this.sprites.text(objective, { font: ui(550, objectiveFs), color: PAPER_HEX, plate: true, plateColor: PLATE, align: 'center', maxWidth: textW, maxLines: objLines }) : null;
        hl.c = run ? this.sprites.text(run.id, { font: mono(500, runFs), color: FAINT_HEX, plate: true, plateColor: PLATE, align: 'center', maxWidth: textW }) : null;
      }
      hl.epoch = this.epoch;
    }

    const { cx, cy } = this;
    const bottom = cy + R * 0.78;
    ctx.globalAlpha = appear;
    if (!model.identified) {
      const showC = hl.c && (hl.a ? hl.a.h + 2 + hl.c.h : hl.c.h) <= R * 1.1;
      const total = (hl.a?.h ?? 0) + (showC ? hl.c!.h + 2 : 0);
      let y = cy - total / 2 + R * 0.02;
      if (hl.a) {
        ctx.drawImage(hl.a.canvas, cx - hl.a.w / 2, y, hl.a.w, hl.a.h);
        y += hl.a.h + 2;
      }
      if (showC) ctx.drawImage(hl.c!.canvas, cx - hl.c!.w / 2, y, hl.c!.w, hl.c!.h);
      return;
    }

    if (hl.d) {
      const monoY = cy - R * 0.3 - hl.d.h / 2;
      ctx.drawImage(hl.d.canvas, cx - hl.d.w / 2, monoY, hl.d.w, hl.d.h);
    }

    // Identity owns the upper centre; the run objective and id are deliberately
    // smaller and lower, context subordinated to the orchestrator node itself.
    // The stack is sequential and bounded — a line is only drawn while it still
    // lands inside the disc, so nothing ever overlaps or rides the rim.
    let y = cy + R * 0.04;
    if (hl.b && y + hl.b.h <= bottom) {
      ctx.drawImage(hl.b.canvas, cx - hl.b.w / 2, y, hl.b.w, hl.b.h);
      y += hl.b.h + 2;
    }
    if (hl.a && y + hl.a.h <= bottom) {
      ctx.drawImage(hl.a.canvas, cx - hl.a.w / 2, y, hl.a.w, hl.a.h);
      y += hl.a.h + 2;
    }
    if (hl.c && y + hl.c.h <= bottom) {
      ctx.drawImage(hl.c!.canvas, cx - hl.c!.w / 2, y, hl.c!.w, hl.c!.h);
    }
  }

  private nodePoint(id: string, out: { x: number; y: number }): number {
    if (id === PERSON_NODE_ID) {
      out.x = this.personX;
      out.y = this.personY;
      return this.personR + 3;
    }
    const c = this.state?.coordinator;
    if (c && id === c.id) {
      out.x = this.cx;
      out.y = this.cy;
      return hubNodeRadius(this.hubR, this.hubAppear) + 3;
    }
    const w = this.workers.get(id) ?? this.satellites.get(id);
    if (w) {
      out.x = w.x;
      out.y = w.y;
      return w.r + 3;
    }
    return -1;
  }

  private packetCluster(batch: DotBatch, x: number, y: number, scale: number): void {
    const spacing = 2.25 * scale;
    const size = 1.65 * Math.sqrt(scale);
    for (let yy = -1; yy <= 1; yy++) {
      for (let xx = -1; xx <= 1; xx++) {
        batch.dot(x + xx * spacing, y + yy * spacing, size);
      }
    }
  }

  private dottedPath(batch: DotBatch, sx: number, sy: number, qx: number, qy: number, ex: number, ey: number, curved: boolean, spacing: number, size: number): void {
    let length = Math.hypot(ex - sx, ey - sy);
    if (curved) length *= 1.18;
    const count = Math.max(2, Math.floor(length / spacing));
    for (let i = 0; i <= count; i++) {
      const pt = this.pathPoint(sx, sy, qx, qy, ex, ey, i / count, curved);
      batch.dot(pt[0]!, pt[1]!, size);
    }
  }

  private drawPulses(ctx: CanvasRenderingContext2D, now: number): void {
    const a = this.scratch;
    const b = this.scratch2;
    for (const p of this.pulses) {
      if (!p.active) continue;
      const age = now - p.t0;
      if (age < 0) continue;
      const k = age / p.dur;
      if (k >= 1.35) {
        p.active = false;
        continue;
      }
      const ra = this.nodePoint(p.fromId, a);
      let rb: number;
      if (p.toBranch) {
        const br = this.branches.get(p.toId);
        if (!br) {
          p.active = false;
          continue;
        }
        b.x = br.x;
        b.y = br.y;
        rb = 4;
      } else {
        rb = this.nodePoint(p.toId, b);
      }
      if (ra < 0 || rb < 0) {
        p.active = false;
        continue;
      }
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy) || 1;
      const ux = dx / d;
      const uy = dy / d;
      const sx = a.x + ux * ra;
      const sy = a.y + uy * ra;
      const ex = b.x - ux * rb;
      const ey = b.y - uy * rb;
      const mx = (sx + ex) / 2;
      const my = (sy + ey) / 2;
      const qx = p.curved ? mx + (this.cx - mx) * 0.55 : mx;
      const qy = p.curved ? my + (this.cy - my) * 0.55 : my;

      if (this.reduced) {
        // Reduced motion keeps the event and direction legible as a static dotted
        // path that fades, rather than moving anything across the wheel.
        const f = clamp(1 - k, 0, 1);
        const batch = new DotBatch(this.bs);
        this.dottedPath(batch, sx, sy, qx, qy, ex, ey, p.curved, 5.4, 1.65);
        ctx.fillStyle = p.color;
        ctx.globalAlpha = f * 0.58;
        batch.fill(ctx);
        continue;
      }

      const e = easeInOutCubic(clamp(k, 0, 1));
      if (k <= 1) {
        const batch = new DotBatch(this.bs);
        const trailing = p.person ? 6 : 4;
        for (let j = trailing; j >= 0; j--) {
          const tt = e - j * (p.person ? 0.032 : 0.04);
          if (tt < 0) continue;
          const pt = this.pathPoint(sx, sy, qx, qy, ex, ey, tt, p.curved);
          this.packetCluster(batch, pt[0]!, pt[1]!, j === 0 ? (p.person ? 1.52 : 1.36) : 0.72);
        }
        ctx.fillStyle = p.color;
        ctx.globalAlpha = (p.person ? 0.98 : 0.9) * (1 - e * 0.12);
        batch.fill(ctx);
      } else {
        // Arrival burst: the expanding ring is itself a ring of dots.
        const f = (k - 1) / 0.35;
        const radius = 7 + f * 24;
        const batch = new DotBatch(this.bs);
        const count = 14;
        for (let i = 0; i < count; i++) {
          const aa = (i / count) * TAU;
          batch.dot(ex + Math.cos(aa) * radius, ey + Math.sin(aa) * radius, 1.8);
        }
        ctx.fillStyle = p.color;
        ctx.globalAlpha = (1 - f) * 0.78;
        batch.fill(ctx);
        if (!p.burst) {
          p.burst = true;
          if (!p.toBranch) {
            const tv = this.workers.get(p.toId);
            if (tv) tv.flash = Math.max(tv.flash, 0.9);
            else if (this.state?.coordinator?.id === p.toId || this.state?.coordinator?.id === p.fromId) this.hubFlash = Math.max(this.hubFlash, 0.8);
          }
        }
      }
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private readonly pp: [number, number] = [0, 0];

  private pathPoint(sx: number, sy: number, qx: number, qy: number, ex: number, ey: number, t: number, curved: boolean): [number, number] {
    const out = this.pp;
    if (!curved) {
      out[0] = sx + (ex - sx) * t;
      out[1] = sy + (ey - sy) * t;
    } else {
      const u = 1 - t;
      out[0] = u * u * sx + 2 * u * t * qx + t * t * ex;
      out[1] = u * u * sy + 2 * u * t * qy + t * t * ey;
    }
    return out;
  }

  private drawSparks(ctx: CanvasRenderingContext2D, dt: number): void {
    for (const s of this.sparks) {
      if (!s.active) continue;
      s.life += dt;
      if (s.life >= s.max) {
        s.active = false;
        continue;
      }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      const drag = Math.exp(-2.4 * dt);
      s.vx *= drag;
      s.vy *= drag;
      const f = 1 - s.life / s.max;
      ctx.globalAlpha = f * f * 0.72;
      const sz = Math.max(2, s.size * 0.22 * (0.6 + 0.4 * f));
      ctx.fillStyle = s.color;
      ctx.fillRect(s.x - sz / 2, s.y - sz / 2, sz, sz);
    }
    ctx.globalAlpha = 1;
  }

  private drawStallRings(ctx: CanvasRenderingContext2D, now: number): void {
    const t = now / 1000;
    for (const v of this.workerOrder) {
      if (v.stall < 0.02) continue;
      const { x, y, r } = v;
      ctx.globalAlpha = v.stall * v.alpha;
      // Steady hot rim: the only saturated object in the system.
      ctx.strokeStyle = STALL_HEX;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(x, y, r + 5, 0, TAU);
      ctx.stroke();
      // One crisp expanding ring keeps the alarm kinetic without bloom.
      if (this.reduced) {
        ctx.globalAlpha = v.stall * v.alpha * 0.72;
        const s = r * 3.6;
        ctx.drawImage(this.sprites.ring(STALL_HEX, 128, 2), x - s / 2, y - s / 2, s, s);
      } else {
        const f = (t * 0.72) % 1;
        const s = r * (2.4 + f * 2.6);
        ctx.globalAlpha = v.stall * v.alpha * (1 - f) * 0.8;
        ctx.drawImage(this.sprites.ring(STALL_HEX, 128, 2), x - s / 2, y - s / 2, s, s);
      }
      // Hazard badge, top-left of the node.
      const bx = x - r * 0.78;
      const by = y - r * 0.78;
      const bk = Math.max(6, r * 0.42);
      ctx.globalAlpha = v.stall * v.alpha;
      ctx.fillStyle = STALL_HEX;
      ctx.strokeStyle = '#0e0f10';
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(bx, by - bk);
      ctx.lineTo(bx + bk * 1.05, by + bk * 0.8);
      ctx.lineTo(bx - bk * 1.05, by + bk * 0.8);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
      ctx.fillStyle = '#0e0f10';
      ctx.fillRect(bx - bk * 0.09, by - bk * 0.28, bk * 0.18, bk * 0.52);
      ctx.fillRect(bx - bk * 0.09, by + bk * 0.38, bk * 0.18, bk * 0.18);
    }
    ctx.globalAlpha = 1;
  }

  /* --------------------------------------------------------------- labels */

  private pushRect(x0: number, y0: number, x1: number, y1: number): void {
    if (this.rectCount >= MAX_RECTS) return;
    const i = this.rectCount * 4;
    this.rects[i] = x0;
    this.rects[i + 1] = y0;
    this.rects[i + 2] = x1;
    this.rects[i + 3] = y1;
    this.rectCount++;
  }

  private hits(x0: number, y0: number, x1: number, y1: number): boolean {
    const r = this.rects;
    for (let i = 0; i < this.rectCount; i++) {
      const j = i * 4;
      if (x0 < r[j + 2]! && x1 > r[j]! && y0 < r[j + 3]! && y1 > r[j + 1]!) return true;
    }
    return false;
  }

  private ensureNodeLabel(v: NodeView): void {
    if (v.label.epoch === this.epoch) return;
    const fsM = clamp(Math.round(this.R * 0.047), 11, 17);
    const fsT = Math.max(10, Math.round(fsM * 0.86));
    const spacing = (TAU * this.rw) / Math.max(1, this.workerOrder.length);
    const lw = clamp(spacing * 1.3, 100, 150);
    if (v.kind === 'agent') {
      const name = truncate(modelLabel(v.data), 20);
      const project = v.data.project ?? v.data.repo;
      const hostTag = this.hostKeyFor(v.data.hostId) !== 'local' ? this.hostNameFor(this.hostKeyFor(v.data.hostId), v.data.host) : null;
      v.label.a = this.sprites.text(name, { font: ui(500, Math.max(8, fsT - 2)), color: LABEL_DIM, plate: true, plateColor: PLATE, align: 'center', maxWidth: 110 });
      v.label.b = project || hostTag
        ? this.sprites.text(truncate(hostTag ? `${project ?? 'agent'} — ${hostTag}` : project!, 24), { font: mono(500, Math.max(8, fsT - 3)), color: FAINT_HEX, plate: true, plateColor: PLATE, align: 'center', maxWidth: 110 })
        : null;
      v.label.c = null;
    } else if (v.data.stall) {
      v.label.a = this.sprites.text(`Stall: ${modelLabel(v.data)}`, { font: ui(700, fsM), color: STALL_HEX, plate: true, plateColor: PLATE_STALL, plateBorder: 'rgba(255,92,31,0.5)', align: 'center', maxWidth: 190 });
      v.label.b = this.sprites.text(v.data.stall.detail, { font: ui(500, Math.max(9, fsT - 1)), color: PAPER_HEX, plate: true, plateColor: PLATE_STALL, plateBorder: 'rgba(255,92,31,0.36)', align: 'center', maxWidth: 190, maxLines: 2 });
      v.label.c = null;
    } else {
      const align = 'center';
      v.label.a = this.sprites.text(modelLabel(v.data), { font: ui(650, fsM), color: LABEL_MAIN, plate: true, plateColor: PLATE, align, maxWidth: lw, maxLines: 2 });
      const task = taskLabel(v.data);
      const hostTag = this.hostKeyFor(v.data.hostId) !== 'local' ? this.hostNameFor(this.hostKeyFor(v.data.hostId), v.data.host) : null;
      const sub = task && hostTag ? `${task} — ${hostTag}` : task ?? hostTag;
      v.label.b = sub ? this.sprites.text(sub, { font: ui(500, fsT), color: LABEL_DIM, plate: true, plateColor: PLATE, align, maxWidth: lw, maxLines: 1 }) : null;
      v.label.c = null;
    }
    v.label.epoch = this.epoch;
  }

  private ensureBranchLabel(b: BranchView): void {
    if (b.label.epoch === this.epoch) return;
    const fs = clamp(Math.round(this.R * 0.04), 10, 15);
    const name = truncate(b.data.name, 22);
    b.label.a = this.sprites.text(name, { font: mono(500, fs), color: PAPER_HEX, plate: true, plateColor: PLATE });
    b.label.b = b.data.linesAdded !== null ? this.sprites.text(`+${formatLines(b.data.linesAdded)}`, { font: mono(600, fs), color: ADDED_HEX, plate: true, plateColor: PLATE }) : null;
    b.label.c = b.data.linesRemoved !== null ? this.sprites.text(`\u2212${formatLines(b.data.linesRemoved)}`, { font: mono(600, fs), color: REMOVED_HEX, plate: true, plateColor: PLATE }) : null;
    b.label.epoch = this.epoch;
  }

  /** Greedy label placement with collision culling; labels fade in and out so nothing pops. */
  private placeLabels(): void {
    this.rectCount = 0;
    for (const v of this.workers.values()) if (v.alpha > 0.05) this.pushRect(v.x - v.r - 2, v.y - v.r - 2, v.x + v.r + 2, v.y + v.r + 2);
    for (const v of this.satellites.values()) if (v.alpha > 0.05) this.pushRect(v.x - v.r - 2, v.y - v.r - 2, v.x + v.r + 2, v.y + v.r + 2);
    const { cx, cy, hubR } = this;
    this.pushRect(cx - hubR - 12, cy - hubR - 12, cx + hubR + 12, cy + hubR + 12);
    this.pushRect(this.personX - 24, this.personY - 16, this.personX + 24, this.personY + 30);
    if (this.insetL > 0) this.pushRect(-10, -10, this.insetL, this.cssH + 10);
    if (this.insetR > 0) this.pushRect(this.cssW - this.insetR, -10, this.cssW + 10, this.cssH + 10);

    for (const item of this.labelOrder) {
      const v = item.node;
      if (v) {
        v.labelPrio = 0;
        if (v.alpha < 0.3 || v.leaving || v.to === 'done') {
          v.labelPrio = -1;
          continue;
        }
        this.ensureNodeLabel(v);
        const a = v.label.a;
        if (!a) continue;
        const b = v.label.b;
        const w = Math.max(a.w, b?.w ?? 0);
        const h = a.h + (b ? b.h - 2 : 0);
        const radial = Math.atan2(v.y - cy, v.x - cx);
        const stalled = v.kind === 'worker' && v.data.stall;
        // A label lives on a ray through its node's centre, so ownership reads
        // at a glance. Workers label outboard; satellites label on the hub
        // side so the rim band stays free for the group arcs outboard of them.
        const gap = v.r + (stalled ? 12 : v.kind === 'worker' ? 6 : 4);
        // Collision fallback: fan out along the ring, still on a ray. The
        // dotted leader (drawLabels) keeps even a fanned label owned.
        // Satellites prefer the hub side so the rim band stays free for the
        // group arcs; when worker labels already fill that band they fall
        // back to an outboard ray.
        const candidates = [0, -0.16, 0.16, -0.33, 0.33, -0.52, 0.52];
        const bases = v.kind === 'agent' ? [radial + Math.PI, radial] : [radial];
        let px = 0;
        let py = 0;
        let free = false;
        for (const base of bases) {
          for (const off of candidates) {
            const dx = Math.cos(base + off);
            const dy = Math.sin(base + off);
            // Support function of the label box along the ray: how far the
            // box centre must sit so its near edge is `gap` off the node.
            const supp = Math.min(w / 2 / Math.max(0.22, Math.abs(dx)), h / 2 / Math.max(0.22, Math.abs(dy)));
            px = v.x + dx * (gap + supp) - w / 2;
            py = v.y + dy * (gap + supp) - h / 2;
            const inside = px > 2 && py > 2 && px + w < this.cssW - 2 && py + h < this.cssH - 2;
            if (inside && !this.hits(px, py, px + w, py + h)) {
              free = true;
              break;
            }
          }
          if (free) break;
        }
        // Stalls always show, even on top of another label.
        v.labelPrio = free || stalled ? 1 : 0;
        if (v.labelPrio) this.pushRect(px, py, px + w, py + h);
        v.lx = px;
        v.ly = py;
      } else if (item.branch) {
        const br = item.branch;
        if (br.appear < 0.5) continue;
        this.ensureBranchLabel(br);
        const a = br.label.a;
        if (!a) continue;
        const wAdd = br.label.b ? br.label.b.w + 4 : 0;
        const wRem = br.label.c ? br.label.c.w + 4 : 0;
        const w = a.w + wAdd + wRem;
        const h = a.h;
        const ang = br.screenAngle;
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const lr = this.R + 15;
        const px = cx + c * lr;
        const py = cy + s * lr;
        let x0: number;
        let y0: number;
        if (Math.abs(c) > 0.3) {
          x0 = c > 0 ? px : px - w;
          y0 = py - h / 2;
        } else {
          x0 = px - w / 2;
          y0 = s < 0 ? py - h : py;
        }
        const inside = x0 > 2 && x0 + w < this.cssW - 2 && y0 > 2 && y0 + h < this.cssH - 2;
        const ok = inside && !this.hits(x0, y0, x0 + w, y0 + h);
        const bv = br;
        bv.want = ok ? 1 : 0;
        if (ok) this.pushRect(x0, y0, x0 + w, y0 + h);
        bv.lx = x0;
        bv.ly = y0;
      }
    }

    const seen = new Set<string>();

    // Host names sit outside their neighbourhood arc — the coarsest grouping,
    // placed before project labels so machine identity survives a busy wheel.
    const slot = TAU / Math.max(1, this.satelliteOrder.length);
    if ((this.state?.hosts?.length ?? 0) > 1 && this.hostGroups().some((g) => g.key !== 'local')) {
      this.hostGroups().forEach((g, index) => {
        const viewKey = `host:${g.key}@${index}`;
        seen.add(viewKey);
        let gl = this.groupLabels.get(viewKey);
        if (!gl) {
          gl = { key: viewKey, sprite: null, epoch: 0, vis: 0, want: 0, lx: 0, ly: 0 };
          this.groupLabels.set(viewKey, gl);
        }
        if (gl.epoch !== this.epoch) {
          const suffix = g.state === 'stale' ? ' — stale' : g.state === 'unreachable' ? ' — unreachable' : '';
          gl.sprite = this.sprites.text(truncate(`${g.label}${suffix}`, 26), {
            font: mono(600, 9.5),
            color: DIM_HEX,
            plate: true,
            plateColor: PLATE,
            align: 'center',
          });
          gl.epoch = this.epoch;
        }
        const a = gl.sprite;
        if (!a) {
          gl.want = 0;
          return;
        }
        // The host name rides on its neighbourhood arc; slide along the arc
        // until the plate clears other labels.
        const mid = (g.a0 + g.a1) / 2;
        const half = Math.max(0.08, (g.a1 - g.a0) / 2 + slot * 0.4);
        const lr = this.rs + 28;
        gl.want = 0;
        for (const k of [0, 0.55, -0.55, 0.9, -0.9]) {
          const ang = mid + k * half;
          const x0 = cx + Math.cos(ang) * lr - a.w / 2;
          const y0 = cy + Math.sin(ang) * lr - a.h / 2;
          const inside = x0 > 2 && x0 + a.w < this.cssW - 2 && y0 > 2 && y0 + a.h < this.cssH - 2;
          if (inside && !this.hits(x0, y0, x0 + a.w, y0 + a.h)) {
            gl.want = 1;
            this.pushRect(x0, y0, x0 + a.w, y0 + a.h);
            gl.lx = x0;
            gl.ly = y0;
            break;
          }
        }
      });
    }

    // Project names ride on their neighbourhood arcs. They yield to node
    // labels: a busy wheel keeps agent names and drops these.
    this.satelliteGroups().forEach((g, index) => {
      const viewKey = `${g.key}@${index}`;
      seen.add(viewKey);
      let gl = this.groupLabels.get(viewKey);
      if (!gl) {
        gl = { key: viewKey, sprite: null, epoch: 0, vis: 0, want: 0, lx: 0, ly: 0 };
        this.groupLabels.set(viewKey, gl);
      }
      if (gl.epoch !== this.epoch) {
        gl.sprite = this.sprites.text(truncate(g.label, 22), {
          font: mono(500, 9),
          color: FAINT_HEX,
          plate: true,
          plateColor: PLATE,
          align: 'center',
        });
        gl.epoch = this.epoch;
      }
      const a = gl.sprite;
      if (!a) {
        gl.want = 0;
        return;
      }
      // The project name rides on its own arc; slide along the arc until the
      // plate clears node and sibling labels.
      const mid = (g.a0 + g.a1) / 2;
      const half = Math.max(0.08, (g.a1 - g.a0) / 2 + slot * 0.3);
      const lr = this.rs + 14;
      gl.want = 0;
      for (const k of [0, 0.55, -0.55, 0.9, -0.9]) {
        const ang = mid + k * half;
        const x0 = cx + Math.cos(ang) * lr - a.w / 2;
        const y0 = cy + Math.sin(ang) * lr - a.h / 2;
        const inside = x0 > 2 && x0 + a.w < this.cssW - 2 && y0 > 2 && y0 + a.h < this.cssH - 2;
        if (inside && !this.hits(x0, y0, x0 + a.w, y0 + a.h)) {
          gl.want = 1;
          this.pushRect(x0, y0, x0 + a.w, y0 + a.h);
          gl.lx = x0;
          gl.ly = y0;
          break;
        }
      }
    });
    for (const [viewKey, gl] of this.groupLabels) {
      if (!seen.has(viewKey)) {
        gl.want = 0;
      }
    }
  }

  private drawLabels(ctx: CanvasRenderingContext2D, dt: number): void {
    ctx.globalAlpha = 1;
    for (const v of [...this.workers.values(), ...this.satellites.values()]) {
      const want = v.labelPrio > 0 && !v.leaving ? 1 : 0;
      v.labelVis = damp(v.labelVis, want, want ? 7 : 11, dt);
      if (v.labelVis < 0.02) continue;
      const a = v.label.a;
      if (!a) continue;
      const b = v.label.b;
      const w = Math.max(a.w, b?.w ?? 0);
      const h = a.h + (b ? b.h - 2 : 0);
      // A hairline dotted leader ties the plate to its node — the same stream
      // grammar as packet routes, so the connection reads as instrument, not
      // annotation. Ownership survives collision-fanned placement.
      const lxC = v.lx + w / 2;
      const lyC = v.ly + h / 2;
      const ldx = v.x - lxC;
      const ldy = v.y - lyC;
      const ld = Math.hypot(ldx, ldy);
      if (ld > v.r + 3) {
        const ux = ldx / ld;
        const uy = ldy / ld;
        const edge = Math.min(w / 2 / Math.max(0.22, Math.abs(ux)), h / 2 / Math.max(0.22, Math.abs(uy)));
        const leader = new DotBatch(this.bs);
        leader.line(v.x - ux * (v.r + 1.5), v.y - uy * (v.r + 1.5), lxC + ux * edge, lyC + uy * edge, { spacing: 4.6, size: 1.3 });
        ctx.fillStyle = PAPER_HEX;
        ctx.globalAlpha = v.labelVis * v.alpha * this.hostDim(v.data.hostId) * (v.kind === 'agent' ? 0.5 * this.satelliteDim() : 0.44);
        leader.fill(ctx);
      }
      ctx.globalAlpha = v.labelVis * v.alpha * this.hostDim(v.data.hostId) * (v.kind === 'agent' ? 0.8 * this.satelliteDim() : 1);
      ctx.drawImage(a.canvas, v.lx + (w - a.w) / 2, v.ly, a.w, a.h);
      if (b) ctx.drawImage(b.canvas, v.lx + (w - b.w) / 2, v.ly + a.h - 2, b.w, b.h);
    }
    for (const [viewKey, gl] of this.groupLabels) {
      gl.vis = damp(gl.vis, gl.want, gl.want ? 6 : 10, dt);
      if (gl.vis < 0.02) {
        if (gl.want === 0) this.groupLabels.delete(viewKey);
        continue;
      }
      const a = gl.sprite;
      if (!a) continue;
      ctx.globalAlpha = gl.vis * 0.8 * this.satelliteDim();
      ctx.drawImage(a.canvas, gl.lx, gl.ly, a.w, a.h);
    }
    for (const br of this.branches.values()) {
      const want = br.want === 1 && !br.leaving ? 1 : 0;
      br.labelVis = damp(br.labelVis, want, want ? 6 : 10, dt);
      if (br.labelVis < 0.02) continue;
      const a = br.label.a;
      if (!a) continue;
      ctx.globalAlpha = br.labelVis * br.appear * (0.86 + br.flash * 0.14);
      let x = br.lx;
      ctx.drawImage(a.canvas, x, br.ly, a.w, a.h);
      x += a.w + 4;
      if (br.label.b) {
        ctx.drawImage(br.label.b.canvas, x, br.ly, br.label.b.w, br.label.b.h);
        x += br.label.b.w + 4;
      }
      if (br.label.c) ctx.drawImage(br.label.c.canvas, x, br.ly, br.label.c.w, br.label.c.h);
    }
    ctx.globalAlpha = 1;
  }
}
