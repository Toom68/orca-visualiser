import type { AgentNode, AgentState, BranchNode, FeedTag, VizEvent, VizState } from '../shared/contract';
import { TAU, angleDelta, clamp, damp, easeInOutCubic, easeOutBack, easeOutCubic, lerp } from './ease';
import { mono, ui } from './fonts';
import { ADDED_HEX, REMOVED_HEX, STALL_HEX, STATE_HEX, STATE_ORDER, TAG_HEX, TOOL_HEX } from './palette';
import { formatLines, modelLabel, monogram, taskLabel, truncate } from './format';
import { SpriteCache, type TextSprite } from './sprites';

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

const MAX_PULSES = 64;
const MAX_SPARKS = 220;
const MAX_RECTS = 400;
const PLANKTON = 70;

const HUB_FILL = '#08121d';
const NODE_FILL = '#07111b';
const LABEL_MAIN = '#e6f0fa';
const LABEL_DIM = '#8fa6bd';

const wheelTagColor = (tag: FeedTag): string => TAG_HEX[tag] ?? TAG_HEX.SEND;

const stateRank = (n: AgentNode): number => (n.stall ? 0 : n.state === 'failed' ? 1 : n.state === 'working' ? 2 : n.state === 'waiting' ? 3 : n.state === 'idle' ? 4 : 5);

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
  private sweep: HTMLCanvasElement | null = null;
  private epoch = 1;

  private rotW = 0;
  private rotB = 0;
  private rotS = 0;
  private rotT = 0;
  private time = 0;

  private state: VizState | null = null;
  private hubAppear = 0;
  private hubFlash = 0;
  private hubState: AgentState = 'unknown';
  private hubLabel: Label = { a: null, b: null, c: null, d: null, epoch: 0 };
  private hubKey = '';
  private stateCounts = new Float32Array(6);
  private stateCountsTarget = new Float32Array(6);

  private workers = new Map<string, NodeView>();
  private satellites = new Map<string, NodeView>();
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
  private plankton = new Float32Array(PLANKTON * 4);
  private scratch = { x: 0, y: 0 };
  private scratch2 = { x: 0, y: 0 };

  private hubR = 60;
  private rw = 130;
  private rs = 180;
  private nodeR = 20;
  private stats = { workers: 0, agents: 0, branches: 0 };

  constructor(
    private canvas: HTMLCanvasElement,
    sprites: SpriteCache,
    opts: WheelOptions,
  ) {
    this.ctx = canvas.getContext('2d', { alpha: true })!;
    this.sprites = sprites;
    this.reduced = opts.reducedMotion;
    for (let i = 0; i < MAX_PULSES; i++) {
      this.pulses.push({ active: false, t0: 0, dur: 1000, fromId: '', toId: '', toBranch: false, color: '#fff', curved: false, burst: false });
    }
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({ active: false, x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, color: '#fff', size: 8 });
    }
    for (let i = 0; i < PLANKTON; i++) {
      this.plankton[i * 4] = Math.random();
      this.plankton[i * 4 + 1] = Math.random();
      this.plankton[i * 4 + 2] = 0.2 + Math.random() * 0.8;
      this.plankton[i * 4 + 3] = Math.random() * TAU;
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

  reset(): void {
    this.workers.clear();
    this.satellites.clear();
    this.branches.clear();
    this.workerOrder = [];
    this.satelliteOrder = [];
    this.branchOrder = [];
    this.labelOrder = [];
    this.state = null;
    this.firstState = true;
    this.hubAppear = 0;
    this.hubKey = '';
    for (const p of this.pulses) p.active = false;
    for (const s of this.sparks) s.active = false;
    this.stateCounts.fill(0);
    this.stateCountsTarget.fill(0);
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
    this.R = Math.max(70, Math.max(hLimit * 0.62, Math.min(hLimit, wLimit)));
    this.cx = this.insetL + free / 2;
    this.cy = this.cssH / 2 + 2;
    if (this.cx - this.R - 60 < 0 || this.cx + this.R + 60 > this.cssW) this.cx = this.cssW / 2;
    this.hubR = this.R * 0.3;
    this.rw = this.R * 0.6;
    this.rs = this.R * 0.8;
    this.recomputeNodeSize();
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
    const glow = g.createRadialGradient(cx, cy, 0, cx, cy, R * 1.5);
    glow.addColorStop(0, 'rgba(34, 96, 140, 0.34)');
    glow.addColorStop(0.35, 'rgba(18, 58, 96, 0.18)');
    glow.addColorStop(0.75, 'rgba(8, 26, 48, 0.07)');
    glow.addColorStop(1, 'rgba(4, 10, 20, 0)');
    g.fillStyle = glow;
    g.fillRect(0, 0, this.cssW, this.cssH);
    g.lineWidth = 1;
    for (const [f, a] of [
      [this.rw / R, 0.1],
      [this.rs / R, 0.07],
      [1.0, 0.1],
      [1.17, 0.045],
    ] as const) {
      g.strokeStyle = `rgba(120, 190, 235, ${a})`;
      g.beginPath();
      g.arc(cx, cy, R * f, 0, TAU);
      g.stroke();
    }
    g.strokeStyle = 'rgba(120, 190, 235, 0.05)';
    g.beginPath();
    g.moveTo(cx - R * 1.17, cy);
    g.lineTo(cx + R * 1.17, cy);
    g.moveTo(cx, cy - R * 1.17);
    g.lineTo(cx, cy + R * 1.17);
    g.stroke();
    this.bg = c;
    this.buildSweep();
  }

  private buildSweep(): void {
    this.sweep = null;
    const probe = document.createElement('canvas').getContext('2d');
    if (!probe || typeof probe.createConicGradient !== 'function') return;
    const half = this.R * 1.04;
    const c = document.createElement('canvas');
    c.width = Math.ceil(half * 2 * this.bs);
    c.height = c.width;
    const g = c.getContext('2d')!;
    g.scale(this.bs, this.bs);
    g.translate(half, half);
    const cone = g.createConicGradient(0, 0, 0);
    cone.addColorStop(0, 'rgba(110, 200, 255, 0)');
    cone.addColorStop(0.8, 'rgba(110, 200, 255, 0)');
    cone.addColorStop(1, 'rgba(110, 200, 255, 0.13)');
    g.fillStyle = cone;
    g.beginPath();
    g.arc(0, 0, this.R * 1.0, 0, TAU);
    g.fill();
    g.globalCompositeOperation = 'destination-in';
    const mask = g.createRadialGradient(0, 0, this.hubR * 1.1, 0, 0, this.R);
    mask.addColorStop(0, 'rgba(0,0,0,0)');
    mask.addColorStop(0.35, 'rgba(0,0,0,1)');
    mask.addColorStop(1, 'rgba(0,0,0,0.25)');
    g.fillStyle = mask;
    g.fillRect(-half, -half, half * 2, half * 2);
    this.sweep = c;
  }

  private drawSweep(ctx: CanvasRenderingContext2D, t: number): void {
    if (!this.sweep || this.reduced) return;
    const half = this.R * 1.04;
    ctx.save();
    ctx.translate(this.cx, this.cy);
    ctx.rotate((t / 1000) * 0.55);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(this.sweep, -half, -half, half * 2, half * 2);
    ctx.restore();
  }

  /* ----------------------------------------------------------------- data */

  setState(state: VizState): void {
    this.state = state;
    const first = this.firstState;
    this.firstState = false;

    const workers = state.agents.filter((a) => a.role === 'worker');
    const agents = state.agents.filter((a) => a.role === 'agent');
    this.syncNodes(this.workers, this.workerOrder, workers, 'worker', first);
    this.syncNodes(this.satellites, this.satelliteOrder, agents, 'agent', first);
    this.workerOrder = this.workerOrder.filter((v) => !v.leaving);
    this.satelliteOrder = this.satelliteOrder.filter((v) => !v.leaving);
    this.syncBranches(state.branches, first);
    this.recomputeNodeSize();

    this.stats.workers = workers.length;
    this.stats.agents = agents.length;
    this.stats.branches = state.branches.length;

    const hubState: AgentState = state.coordinator?.state ?? 'unknown';
    if (hubState !== this.hubState) this.hubFlash = 1;
    this.hubState = hubState;
    this.stateCountsTarget.fill(0);
    for (const w of workers) this.stateCountsTarget[STATE_ORDER.indexOf(w.state)]! += 1;

    const key = `${state.run?.id ?? ''}|${state.run?.objective ?? ''}|${state.coordinator?.model ?? ''}`;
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
        const labelChanged = v.data.model !== data.model || v.data.title !== data.title || v.data.currentTaskTitle !== data.currentTaskTitle || v.data.stall?.detail !== data.stall?.detail;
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
          if (ev.agentId && ev.targetId) this.spawnPulse(ev.agentId, ev.targetId, wheelTagColor(ev.tag), now + delay, false);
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
          const v = ev.agentId ? this.workers.get(ev.agentId) : undefined;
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
    if (ev.agentId && this.workers.has(ev.agentId) && !this.reduced) this.spawnPulse(ev.agentId, b.id, TAG_HEX.COMMIT, at, true);
  }

  private spawnPulse(fromId: string, toId: string, color: string, at: number, toBranch: boolean): void {
    const coordId = this.state?.coordinator?.id ?? null;
    const hasFrom = fromId === coordId || this.workers.has(fromId) || this.satellites.has(fromId);
    const hasTo = toBranch ? this.branches.has(toId) : toId === coordId || this.workers.has(toId) || this.satellites.has(toId);
    if (!hasFrom || !hasTo) return;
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
    slot.dur = this.reduced ? 700 : toBranch ? 900 : 1100;
    slot.fromId = fromId;
    slot.toId = toId;
    slot.toBranch = toBranch;
    slot.color = color;
    slot.curved = !toBranch && fromId !== coordId && toId !== coordId;
    slot.burst = false;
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

    if (!this.reduced) {
      this.rotW += dt * 0.036;
      this.rotB -= dt * 0.024;
      this.rotS += dt * 0.05;
      this.rotT += dt * 0.012;
    }

    this.update(dt, timeMs);
    this.drawPlankton(ctx, timeMs);
    this.drawSweep(ctx, timeMs);
    this.drawTrack(ctx);
    this.drawBranchArcs(ctx);
    this.drawLinks(ctx);
    this.drawSatellites(ctx);
    this.drawNodes(ctx);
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
    this.hubAppear = Math.min(1, this.hubAppear + dt * 1.6);
    this.hubFlash = Math.max(0, this.hubFlash - dt * 1.5);
    for (let i = 0; i < 6; i++) {
      this.stateCounts[i] = damp(this.stateCounts[i]!, this.stateCountsTarget[i]!, 5, dt);
    }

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
      if (v.mix < 1) v.mix = Math.min(1, v.mix + dt * 2.6);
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

  private drawPlankton(ctx: CanvasRenderingContext2D, t: number): void {
    if (this.reduced) return;
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = 'rgba(150, 215, 255, 0.5)';
    const w = this.cssW;
    const h = this.cssH;
    for (let i = 0; i < PLANKTON; i++) {
      const bx = this.plankton[i * 4]!;
      const by = this.plankton[i * 4 + 1]!;
      const sz = this.plankton[i * 4 + 2]!;
      const ph = this.plankton[i * 4 + 3]!;
      const y = (((by - t * 0.000006 * (0.4 + sz)) % 1) + 1) % 1;
      const x = bx + Math.sin(t * 0.0003 + ph) * 0.008;
      ctx.globalAlpha = (0.1 + 0.28 * sz) * (0.55 + 0.45 * Math.sin(t * 0.0011 + ph));
      ctx.fillRect(x * w, y * h, 1 + sz * 1.1, 1 + sz * 1.1);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawTrack(ctx: CanvasRenderingContext2D): void {
    const { cx, cy, R } = this;
    ctx.lineCap = 'butt';
    ctx.strokeStyle = 'rgba(150, 215, 255, 0.28)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([1.2, 9]);
    ctx.lineDashOffset = -this.rotB * R * 0.8;
    ctx.beginPath();
    ctx.arc(cx, cy, R + 7, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);
    // Outer tick crown, counter-rotating.
    ctx.strokeStyle = 'rgba(150, 215, 255, 0.22)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    const ticks = 96;
    for (let i = 0; i < ticks; i++) {
      const a = (i / ticks) * TAU + this.rotT;
      const long = i % 8 === 0;
      const r0 = R * 1.14;
      const r1 = R * (long ? 1.19 : 1.165);
      ctx.moveTo(this.cx + Math.cos(a) * r0, this.cy + Math.sin(a) * r0);
      ctx.lineTo(this.cx + Math.cos(a) * r1, this.cy + Math.sin(a) * r1);
    }
    ctx.stroke();
  }

  private drawBranchArcs(ctx: CanvasRenderingContext2D): void {
    const { cx, cy, R } = this;
    ctx.lineCap = 'round';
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
      ctx.globalAlpha = b.appear;
      // Underlay.
      ctx.lineWidth = 9 + b.flash * 8;
      ctx.strokeStyle = known ? 'rgba(78,227,138,0.10)' : 'rgba(143,166,189,0.10)';
      ctx.beginPath();
      ctx.arc(cx, cy, R, a0, a1);
      ctx.stroke();
      ctx.lineWidth = 4.4;
      if (!known) {
        ctx.strokeStyle = 'rgba(143,166,189,0.7)';
        ctx.beginPath();
        ctx.arc(cx, cy, R, a0, a1);
        ctx.stroke();
      } else {
        ctx.strokeStyle = ADDED_HEX;
        ctx.beginPath();
        ctx.arc(cx, cy, R, a0, split);
        ctx.stroke();
        if (fa < 0.999) {
          ctx.strokeStyle = REMOVED_HEX;
          ctx.beginPath();
          ctx.arc(cx, cy, R, split, a1);
          ctx.stroke();
        }
      }
      if (b.flash > 0.02) {
        const g = this.sprites.glow('#ffffff', 70);
        ctx.globalCompositeOperation = 'lighter';
        ctx.globalAlpha = b.flash * 0.9;
        ctx.drawImage(g, b.x - 35, b.y - 35, 70, 70);
        ctx.globalCompositeOperation = 'source-over';
        ctx.lineWidth = 5.2;
        ctx.strokeStyle = `rgba(255,255,255,${(b.flash * 0.85).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(cx, cy, R, a0, a1);
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawLinks(ctx: CanvasRenderingContext2D): void {
    const cx = this.cx;
    const cy = this.cy;
    ctx.lineCap = 'round';
    ctx.lineWidth = 1.7;
    const hubEdge = this.hubR + 6;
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
      const flowing = v.to === 'working' || v.from === 'working';
      const speed = this.reduced ? 0 : v.to === 'working' ? 22 : v.to === 'waiting' ? 8 : 0;
      ctx.setLineDash(v.to === 'done' ? [] : v.to === 'unknown' ? [1, 10] : [1.5, 7.5]);
      ctx.lineDashOffset = (this.time / 1000) * speed + v.linkOffset;
      const stateAlpha = v.to === 'working' ? 0.78 : v.to === 'waiting' ? 0.6 : v.to === 'failed' ? 0.7 : v.to === 'done' ? 0.28 : 0.3;
      ctx.strokeStyle = STATE_HEX[v.to];
      ctx.globalAlpha = stateAlpha * v.alpha * (flowing ? 1 : 0.9) * (v.to === 'done' ? 1 : 1);
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  private drawSatellites(ctx: CanvasRenderingContext2D): void {
    for (const v of this.satellites.values()) {
      this.place(v, this.rotS);
      if (v.alpha <= 0.02) continue;
      const hex = STATE_HEX[v.to];
      ctx.globalAlpha = v.alpha * 0.75;
      ctx.fillStyle = NODE_FILL;
      ctx.beginPath();
      ctx.arc(v.x, v.y, v.r, 0, TAU);
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = hex;
      ctx.setLineDash(v.to === 'working' ? [] : [2, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = hex;
      ctx.beginPath();
      ctx.arc(v.x, v.y, v.r * 0.32, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  private drawNodes(ctx: CanvasRenderingContext2D): void {
    const t = this.time / 1000;
    for (const v of this.workers.values()) {
      if (v.alpha <= 0.02) continue;
      const { x, y, r } = v;
      const hexTo = STATE_HEX[v.to];
      const hexFrom = STATE_HEX[v.from];
      const pulse = v.to === 'working' ? 0.5 + 0.5 * Math.sin(t * 2.4 + v.phase) : v.to === 'waiting' ? 0.5 + 0.5 * Math.sin(t * 1.3 + v.phase) : 0.35;
      // Glow.
      ctx.globalCompositeOperation = 'lighter';
      const gsize = r * 4.4;
      if (v.mix < 1) {
        ctx.globalAlpha = (1 - v.mix) * v.alpha * (0.22 + 0.18 * pulse + v.flash * 0.4);
        ctx.drawImage(this.sprites.glow(hexFrom, 120), x - gsize / 2, y - gsize / 2, gsize, gsize);
      }
      ctx.globalAlpha = v.mix * v.alpha * (0.3 + 0.26 * pulse + v.flash * 0.5);
      ctx.drawImage(this.sprites.glow(hexTo, 120), x - gsize / 2, y - gsize / 2, gsize, gsize);
      ctx.globalCompositeOperation = 'source-over';
      // Disc.
      ctx.globalAlpha = v.alpha;
      ctx.fillStyle = NODE_FILL;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
      // Ring (state specific texture: shape cue beyond colour).
      this.strokeStateRing(ctx, v, v.to, v.mix * v.alpha, t);
      if (v.mix < 1) this.strokeStateRing(ctx, v, v.from, (1 - v.mix) * v.alpha, t);
      // Monogram.
      if (v.monoEpoch !== this.epoch || !v.mono) {
        v.mono = this.sprites.text(monogram(v.data), { font: ui(700, Math.round(Math.max(9, r * 0.82))), color: '#eaf6ff', align: 'center' });
        v.monoEpoch = this.epoch;
      }
      const m = v.mono;
      ctx.globalAlpha = v.alpha * (v.to === 'done' || v.to === 'idle' || v.to === 'unknown' ? 0.82 : 1);
      ctx.drawImage(m.canvas, x - m.w / 2, y - m.h / 2, m.w, m.h);
      // Badge.
      this.drawBadge(ctx, v, v.to, v.mix * v.alpha, t);
      if (v.mix < 1) this.drawBadge(ctx, v, v.from, (1 - v.mix) * v.alpha, t);
    }
    ctx.globalAlpha = 1;
  }

  private strokeStateRing(ctx: CanvasRenderingContext2D, v: NodeView, state: AgentState, alpha: number, t: number): void {
    if (alpha <= 0.01) return;
    const { x, y, r } = v;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = STATE_HEX[state];
    ctx.lineCap = 'round';
    switch (state) {
      case 'working': {
        ctx.lineWidth = 1.6;
        ctx.setLineDash([]);
        ctx.globalAlpha = alpha * 0.55;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.stroke();
        ctx.globalAlpha = alpha;
        ctx.lineWidth = 3;
        const a = this.reduced ? 0 : t * 2.6 + v.phase;
        ctx.beginPath();
        ctx.arc(x, y, r, a, a + 1.9);
        ctx.stroke();
        break;
      }
      case 'waiting': {
        ctx.lineWidth = 2.6;
        ctx.setLineDash([r * 0.9, r * 0.52]);
        ctx.lineDashOffset = this.reduced ? 0 : -t * 7;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.stroke();
        break;
      }
      case 'done': {
        ctx.lineWidth = 3;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.stroke();
        break;
      }
      case 'failed': {
        ctx.lineWidth = 3;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.stroke();
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(x, y, r + 4, 0, TAU);
        ctx.stroke();
        break;
      }
      case 'idle': {
        ctx.lineWidth = 1.8;
        ctx.setLineDash([2.5, 4]);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.stroke();
        break;
      }
      default: {
        ctx.lineWidth = 1.5;
        ctx.setLineDash([1, 5]);
        ctx.beginPath();
        ctx.arc(x, y, r, 0, TAU);
        ctx.stroke();
      }
    }
    ctx.setLineDash([]);
  }

  private drawBadge(ctx: CanvasRenderingContext2D, v: NodeView, state: AgentState, alpha: number, t: number): void {
    if (alpha <= 0.01) return;
    const br = Math.max(4.6, v.r * 0.36);
    const bx = v.x + v.r * 0.74;
    const by = v.y + v.r * 0.74;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = '#050b12';
    ctx.beginPath();
    ctx.arc(bx, by, br + 1.6, 0, TAU);
    ctx.fill();
    ctx.fillStyle = STATE_HEX[state];
    ctx.beginPath();
    ctx.arc(bx, by, br, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = '#04101a';
    ctx.lineWidth = Math.max(1.3, br * 0.24);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    const k = br * 0.5;
    switch (state) {
      case 'done':
        ctx.moveTo(bx - k * 0.95, by + k * 0.05);
        ctx.lineTo(bx - k * 0.22, by + k * 0.72);
        ctx.lineTo(bx + k * 1.0, by - k * 0.65);
        break;
      case 'failed':
        ctx.moveTo(bx - k * 0.78, by - k * 0.78);
        ctx.lineTo(bx + k * 0.78, by + k * 0.78);
        ctx.moveTo(bx + k * 0.78, by - k * 0.78);
        ctx.lineTo(bx - k * 0.78, by + k * 0.78);
        break;
      case 'idle':
        ctx.moveTo(bx - k * 0.42, by - k * 0.8);
        ctx.lineTo(bx - k * 0.42, by + k * 0.8);
        ctx.moveTo(bx + k * 0.42, by - k * 0.8);
        ctx.lineTo(bx + k * 0.42, by + k * 0.8);
        break;
      case 'waiting': {
        // Hourglass.
        ctx.moveTo(bx - k * 0.72, by - k * 0.82);
        ctx.lineTo(bx + k * 0.72, by - k * 0.82);
        ctx.lineTo(bx - k * 0.72, by + k * 0.82);
        ctx.lineTo(bx + k * 0.72, by + k * 0.82);
        ctx.closePath();
        break;
      }
      case 'working': {
        const a = this.reduced ? 0 : t * 4.5 + v.phase;
        ctx.arc(bx, by, k * 0.8, a, a + 4.2);
        break;
      }
      default:
        ctx.moveTo(bx - k * 0.48, by - k * 0.5);
        ctx.quadraticCurveTo(bx - k * 0.4, by - k * 1.0, bx + k * 0.05, by - k * 0.92);
        ctx.quadraticCurveTo(bx + k * 0.66, by - k * 0.8, bx + k * 0.42, by - k * 0.18);
        ctx.lineTo(bx, by + k * 0.14);
        ctx.moveTo(bx, by + k * 0.72);
        ctx.lineTo(bx, by + k * 0.74);
    }
    ctx.stroke();
  }

  private drawHub(ctx: CanvasRenderingContext2D, t: number): void {
    const { cx, cy, hubR } = this;
    const run = this.state?.run ?? null;
    const coord = this.state?.coordinator ?? null;
    const idle = !coord;
    const appear = easeOutCubic(this.hubAppear);
    const sec = t / 1000;
    const R = hubR * (0.84 + 0.16 * appear);
    ctx.globalAlpha = appear;

    // Glow.
    ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = appear * (idle ? 0.2 : 0.32 + 0.1 * Math.sin(sec * 1.4) + this.hubFlash * 0.4);
    const gs = R * 4.6;
    ctx.drawImage(this.sprites.glow('#4fb8ff', 200), cx - gs / 2, cy - gs / 2, gs, gs);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = appear;

    // State donut.
    const total = this.stateCounts.reduce((a, b) => a + b, 0);
    const dr = R + 12;
    ctx.lineWidth = 4;
    ctx.lineCap = 'butt';
    if (total > 0.05) {
      const gap = 0.05;
      let a = -Math.PI / 2 + this.rotT * 0.5;
      for (let i = 0; i < STATE_ORDER.length; i++) {
        const frac = this.stateCounts[i]! / total;
        if (frac < 0.003) continue;
        const span = frac * TAU;
        ctx.strokeStyle = STATE_HEX[STATE_ORDER[i]!];
        ctx.beginPath();
        ctx.arc(cx, cy, dr, a + gap / 2, Math.max(a + gap / 2 + 0.01, a + span - gap / 2));
        ctx.stroke();
        a += span;
      }
    } else {
      ctx.strokeStyle = 'rgba(150,215,255,0.16)';
      ctx.beginPath();
      ctx.arc(cx, cy, dr, 0, TAU);
      ctx.stroke();
    }

    // Rotating dashed halos.
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(180, 225, 255, 0.28)';
    ctx.setLineDash([2, 9]);
    ctx.lineDashOffset = -sec * (this.reduced ? 0 : 6);
    ctx.beginPath();
    ctx.arc(cx, cy, R + 24, 0, TAU);
    ctx.stroke();
    ctx.setLineDash([]);

    // Disc.
    const grad = ctx.createRadialGradient(cx - R * 0.3, cy - R * 0.4, R * 0.1, cx, cy, R);
    grad.addColorStop(0, '#12293f');
    grad.addColorStop(1, HUB_FILL);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, TAU);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = idle ? 'rgba(180,225,255,0.45)' : 'rgba(225,244,255,0.9)';
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(120,190,235,0.25)';
    ctx.beginPath();
    ctx.arc(cx, cy, R - 6, 0, TAU);
    ctx.stroke();

    // Radar sweep arc.
    if (!this.reduced && !idle) {
      const sa = sec * 0.9;
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(140,215,255,0.55)';
      ctx.beginPath();
      ctx.arc(cx, cy, R - 6, sa, sa + 0.7);
      ctx.stroke();
    }

    // Glyph: a dorsal fin cutting a ring of water.
    const gy = cy - R * 0.46;
    const gk = R * 0.34;
    ctx.save();
    ctx.translate(cx, gy);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = idle ? 'rgba(200,230,255,0.5)' : 'rgba(230,246,255,0.95)';
    ctx.fillStyle = idle ? 'rgba(200,230,255,0.28)' : 'rgba(235,248,255,0.92)';
    ctx.beginPath();
    ctx.moveTo(-gk * 0.95, gk * 0.7);
    ctx.bezierCurveTo(-gk * 0.5, gk * 0.5, -gk * 0.1, -gk * 0.3, gk * 0.18, -gk * 1.0);
    ctx.bezierCurveTo(gk * 0.3, -gk * 0.3, gk * 0.62, gk * 0.35, gk * 0.98, gk * 0.7);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-gk * 1.2, gk * 0.95);
    ctx.quadraticCurveTo(-gk * 0.6, gk * 0.7, 0, gk * 0.95);
    ctx.quadraticCurveTo(gk * 0.6, gk * 1.2, gk * 1.2, gk * 0.95);
    ctx.stroke();
    ctx.restore();

    // Text.
    this.drawHubText(ctx, R, idle, appear);
    ctx.globalAlpha = 1;
  }

  private drawHubText(ctx: CanvasRenderingContext2D, R: number, idle: boolean, appear: number): void {
    const hl = this.hubLabel;
    if (hl.epoch !== this.epoch) {
      const fs = clamp(Math.round(R * 0.155), 9, 20);
      const w = R * 1.62;
      const run = this.state?.run ?? null;
      const coord = this.state?.coordinator ?? null;
      if (idle) {
        hl.a = this.sprites.text('Waiting for an Orca run', { font: ui(600, fs), color: '#9fb6cc', align: 'center', maxWidth: w, maxLines: 3 });
        hl.b = null;
        hl.c = null;
      } else {
        hl.a = this.sprites.text(run?.objective ?? coord?.title ?? 'Coordinator', { font: ui(650, fs), color: '#f2f9ff', align: 'center', maxWidth: w, maxLines: 3 });
        hl.b = coord?.model ? this.sprites.text(coord.model, { font: mono(500, Math.max(8, Math.round(fs * 0.7))), color: '#7fd0ff', align: 'center', maxWidth: w }) : null;
        hl.c = run ? this.sprites.text(run.id, { font: mono(500, Math.max(8, Math.round(fs * 0.62))), color: '#6f87a0', align: 'center', maxWidth: w }) : null;
      }
      hl.epoch = this.epoch;
    }
    const { cx, cy } = this;
    let y = cy - R * 0.1;
    ctx.globalAlpha = appear;
    const a = hl.a;
    if (a) {
      ctx.drawImage(a.canvas, cx - a.w / 2, y, a.w, a.h);
      y += a.h;
    }
    if (hl.b) {
      ctx.drawImage(hl.b.canvas, cx - hl.b.w / 2, y + 1, hl.b.w, hl.b.h);
      y += hl.b.h;
    }
    if (hl.c && y < cy + R - 8) {
      ctx.drawImage(hl.c.canvas, cx - hl.c.w / 2, y + 1, hl.c.w, hl.c.h);
    }
  }

  private nodePoint(id: string, out: { x: number; y: number }): number {
    const c = this.state?.coordinator;
    if (c && id === c.id) {
      out.x = this.cx;
      out.y = this.cy;
      return this.hubR + 8;
    }
    const w = this.workers.get(id) ?? this.satellites.get(id);
    if (w) {
      out.x = w.x;
      out.y = w.y;
      return w.r + 3;
    }
    return -1;
  }

  private drawPulses(ctx: CanvasRenderingContext2D, now: number): void {
    const a = this.scratch;
    const b = this.scratch2;
    ctx.globalCompositeOperation = 'lighter';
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
        // No travelling: highlight the link and the receiver with a fade.
        const f = clamp(1 - k, 0, 1);
        ctx.globalAlpha = f * 0.9;
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        if (p.curved) ctx.quadraticCurveTo(qx, qy, ex, ey);
        else ctx.lineTo(ex, ey);
        ctx.stroke();
        continue;
      }

      const e = easeInOutCubic(clamp(k, 0, 1));
      if (k <= 1) {
        // Lit part of the line behind the head.
        const tail = Math.max(0, e - 0.22);
        ctx.globalAlpha = 0.5 * (1 - 0.5 * e);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2.2;
        ctx.lineCap = 'round';
        ctx.beginPath();
        const steps = p.curved ? 8 : 1;
        for (let i = 0; i <= steps; i++) {
          const tt = lerp(tail, e, i / steps);
          const pt = this.pathPoint(sx, sy, qx, qy, ex, ey, tt, p.curved);
          if (i === 0) ctx.moveTo(pt[0]!, pt[1]!);
          else ctx.lineTo(pt[0]!, pt[1]!);
        }
        ctx.stroke();
        const head = this.pathPoint(sx, sy, qx, qy, ex, ey, e, p.curved);
        ctx.globalAlpha = 1;
        ctx.drawImage(this.sprites.glow(p.color, 56), head[0]! - 14, head[1]! - 14, 28, 28);
        ctx.drawImage(this.sprites.glow('#ffffff', 28), head[0]! - 5, head[1]! - 5, 10, 10);
      } else {
        // Arrival burst.
        const f = (k - 1) / 0.35;
        const size = 20 + f * 56;
        ctx.globalAlpha = (1 - f) * 0.9;
        ctx.drawImage(this.sprites.ring(p.color, 96, 2.2), ex - size / 2, ey - size / 2, size, size);
        if (!p.burst) {
          p.burst = true;
          if (!p.toBranch) {
            const tv = this.workers.get(p.toId);
            if (tv) tv.flash = Math.max(tv.flash, 0.9);
            else if (this.state?.coordinator?.id === p.toId) this.hubFlash = Math.max(this.hubFlash, 0.8);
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
    ctx.globalCompositeOperation = 'lighter';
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
      ctx.globalAlpha = f * f;
      const sz = s.size * (0.6 + 0.4 * f);
      ctx.drawImage(this.sprites.glow(s.color, 24), s.x - sz / 2, s.y - sz / 2, sz, sz);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  private drawStallRings(ctx: CanvasRenderingContext2D, now: number): void {
    const t = now / 1000;
    for (const v of this.workerOrder) {
      if (v.stall < 0.02) continue;
      const { x, y, r } = v;
      ctx.globalAlpha = v.stall * v.alpha;
      // Steady hazard ring.
      ctx.strokeStyle = STALL_HEX;
      ctx.lineWidth = 3.2;
      ctx.setLineDash([r * 0.55, r * 0.28]);
      ctx.lineDashOffset = this.reduced ? 0 : t * 14;
      ctx.beginPath();
      ctx.arc(x, y, r + 7, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
      // Expanding warning waves.
      ctx.globalCompositeOperation = 'lighter';
      if (this.reduced) {
        ctx.globalAlpha = v.stall * v.alpha * 0.8;
        const s = r * 4.2;
        ctx.drawImage(this.sprites.ring(STALL_HEX, 128, 2.6), x - s / 2, y - s / 2, s, s);
      } else {
        for (let i = 0; i < 2; i++) {
          const f = (t * 0.8 + i * 0.5) % 1;
          const s = r * (2.6 + f * 3.2);
          ctx.globalAlpha = v.stall * v.alpha * (1 - f) * 0.95;
          ctx.drawImage(this.sprites.ring(STALL_HEX, 128, 2.6), x - s / 2, y - s / 2, s, s);
        }
        const g = r * 5;
        ctx.globalAlpha = v.stall * v.alpha * (0.22 + 0.16 * Math.sin(t * 5));
        ctx.drawImage(this.sprites.glow(STALL_HEX, 160), x - g / 2, y - g / 2, g, g);
      }
      ctx.globalCompositeOperation = 'source-over';
      // Hazard badge, top-left of the node.
      const bx = x - r * 0.78;
      const by = y - r * 0.78;
      const bk = Math.max(6, r * 0.42);
      ctx.globalAlpha = v.stall * v.alpha;
      ctx.fillStyle = STALL_HEX;
      ctx.strokeStyle = '#05080d';
      ctx.lineWidth = 1.8;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(bx, by - bk);
      ctx.lineTo(bx + bk * 1.05, by + bk * 0.8);
      ctx.lineTo(bx - bk * 1.05, by + bk * 0.8);
      ctx.closePath();
      ctx.stroke();
      ctx.fill();
      ctx.fillStyle = '#05080d';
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
      v.label.a = this.sprites.text(name, { font: mono(500, Math.max(8, fsT - 2)), color: LABEL_DIM, halo: true, align: 'center', maxWidth: 110 });
      v.label.b = null;
      v.label.c = null;
    } else if (v.data.stall) {
      v.label.a = this.sprites.text(`STALL · ${modelLabel(v.data)}`, { font: ui(700, fsM), color: STALL_HEX, halo: true, align: 'center', maxWidth: 190 });
      v.label.b = this.sprites.text(v.data.stall.detail, { font: mono(500, Math.max(9, fsT - 1)), color: '#ffd7b8', halo: true, align: 'center', maxWidth: 190, maxLines: 2 });
      v.label.c = null;
    } else {
      const align = 'center';
      v.label.a = this.sprites.text(modelLabel(v.data), { font: ui(650, fsM), color: LABEL_MAIN, halo: true, align, maxWidth: lw, maxLines: 2 });
      const task = taskLabel(v.data);
      v.label.b = task ? this.sprites.text(task, { font: ui(500, fsT), color: LABEL_DIM, halo: true, align, maxWidth: lw, maxLines: 1 }) : null;
      v.label.c = null;
    }
    v.label.epoch = this.epoch;
  }

  private ensureBranchLabel(b: BranchView): void {
    if (b.label.epoch === this.epoch) return;
    const fs = clamp(Math.round(this.R * 0.04), 10, 15);
    const name = truncate(b.data.name, 22);
    b.label.a = this.sprites.text(name, { font: mono(500, fs), color: '#cfe3f5', halo: true });
    b.label.b = b.data.linesAdded !== null ? this.sprites.text(`+${formatLines(b.data.linesAdded)}`, { font: mono(600, fs), color: ADDED_HEX, halo: true }) : null;
    b.label.c = b.data.linesRemoved !== null ? this.sprites.text(`\u2212${formatLines(b.data.linesRemoved)}`, { font: mono(600, fs), color: REMOVED_HEX, halo: true }) : null;
    b.label.epoch = this.epoch;
  }

  /** Greedy label placement with collision culling; labels fade in and out so nothing pops. */
  private placeLabels(): void {
    this.rectCount = 0;
    for (const v of this.workers.values()) if (v.alpha > 0.05) this.pushRect(v.x - v.r - 2, v.y - v.r - 2, v.x + v.r + 2, v.y + v.r + 2);
    for (const v of this.satellites.values()) if (v.alpha > 0.05) this.pushRect(v.x - v.r - 2, v.y - v.r - 2, v.x + v.r + 2, v.y + v.r + 2);
    const { cx, cy, hubR } = this;
    this.pushRect(cx - hubR - 12, cy - hubR - 12, cx + hubR + 12, cy + hubR + 12);
    if (this.insetL > 0) this.pushRect(-10, -10, this.insetL, this.cssH + 10);
    if (this.insetR > 0) this.pushRect(this.cssW - this.insetR, -10, this.cssW + 10, this.cssH + 10);

    for (const item of this.labelOrder) {
      const v = item.node;
      if (v) {
        v.labelPrio = 0;
        if (v.alpha < 0.3 || v.leaving) {
          v.labelPrio = -1;
          continue;
        }
        this.ensureNodeLabel(v);
        const a = v.label.a;
        if (!a) continue;
        const b = v.label.b;
        const w = Math.max(a.w, b?.w ?? 0);
        const h = a.h + (b ? b.h - 2 : 0);
        const ang = Math.atan2(v.y - cy, v.x - cx);
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        let x0: number;
        let y0: number;
        const stalled = v.kind === 'worker' && v.data.stall;
        const gap = v.r + (stalled ? 12 : 6);
        if (Math.abs(c) > 0.66) {
          x0 = c > 0 ? v.x + gap : v.x - gap - w;
          y0 = v.y - h / 2;
        } else {
          x0 = v.x - w / 2;
          y0 = s < 0 ? v.y - gap - h : v.y + gap;
        }
        const free = !this.hits(x0, y0, x0 + w, y0 + h);
        // Stalls always show.
        v.labelPrio = free || stalled ? 1 : 0;
        if (v.labelPrio) this.pushRect(x0, y0, x0 + w, y0 + h);
        v.lx = x0;
        v.ly = y0;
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
      ctx.globalAlpha = v.labelVis * v.alpha * (v.kind === 'agent' ? 0.8 : 1);
      ctx.drawImage(a.canvas, v.lx + (w - a.w) / 2, v.ly, a.w, a.h);
      if (b) ctx.drawImage(b.canvas, v.lx + (w - b.w) / 2, v.ly + a.h - 2, b.w, b.h);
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
