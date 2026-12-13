import { PERSON_NODE_ID, type AgentNode, type AgentState, type BranchNode, type HostInfo, type VizEvent, type VizState } from '../shared/contract';
import { rollupAttention, type AttentionSignal } from '../attention/model';
import { DotBatch } from './dither';
import { TAU, angleDelta, clamp, damp, easeInOutCubic, easeOutBack, easeOutCubic, lerp } from './ease';
import { mono, ui } from './fonts';
import { ADDED_HEX, DIM_HEX, FAINT_HEX, PAPER_HEX, REMOVED_HEX, STALL_HEX, STATE_HEX, TOOL_HEX } from './palette';
import { formatLines, modelLabel, monogram, taskLabel, truncate } from './format';
import { layoutRings } from './constellation';
import {
  RIPPLE_DURATION_MS,
  RIPPLE_MAX_TOTAL,
  RIPPLE_SPREAD_PX,
  breathSpec,
  driftGate,
  driftSpeed,
  rippleSlotOpen,
  rippleWorthy,
} from './motion';
import { densityForState, visibilityForState } from './state-visuals';
import { SpriteCache, type TextSprite } from './sprites';
import { Camera, hitTestNode } from './camera';
import { glyphScale, idleExpand, isCollapsible, labelGate, memberGate } from './density';

/**
 * Which project ring a node belongs to — shared with the app/controls so the
 * filter, the wheel and the hidden count all agree on the same bucketing.
 */
export const projectKeyOf = (node: Pick<AgentNode, 'project' | 'repo'>): string => (node.project ?? node.repo ?? 'unattributed').toLowerCase();

/** Honest display name for a ring key's project — 'unattributed' when nothing resolved. */
export const projectLabelOf = (node: Pick<AgentNode, 'project' | 'repo'>): string => node.project ?? node.repo ?? 'unattributed';

export interface WheelOptions {
  reducedMotion: boolean;
  /**
   * Colour trial: when set, traveling packet streams draw in this hue instead
   * of paper white. Message traffic is the highest-information motion on the
   * wheel, so it is the one place a hue accent earns its keep — flat dots
   * either way, never glow.
   */
  accent?: string;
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
  /** Lowercased project key — which orbit ring this member belongs to. */
  ringKey: string;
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
  /** performance.now() timestamp of the voice announcement pulse; 0 = none. */
  voiceAt: number;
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
  /** World-space position (pre-camera); x/y stay screen-space for hit tests. */
  wx: number;
  wy: number;
  /** Filter crossfade: eases to 0 while the node's project is filtered out. */
  visC: number;
  /** Effective on-screen presence last frame: alpha × filter × zoom gates. */
  vis: number;
  /** How far this member has sunk into its ring's pool (eased, not snapped). */
  collapseC: number;
  filteredOut: boolean;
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

/** One expanding hairline shockwave from a node's edge — "something happened here". */
interface Ripple {
  active: boolean;
  nodeId: string;
  t0: number;
}

interface LabelItem {
  node: NodeView | null;
  branch: BranchView | null;
}

/** One orbit ring per project checkout; centre + radius ease toward targets. */
interface RingView {
  key: string;
  label: string;
  x: number;
  y: number;
  r: number;
  tx: number;
  ty: number;
  tr: number;
  nodeR: number;
  vis: number;
  members: NodeView[];
  nameSprite: TextSprite | null;
  countSprite: TextSprite | null;
  liveCount: number;
  epoch: number;
  /** Screen-space projection of x/y/r under the camera, refreshed per frame. */
  sx: number;
  sy: number;
  sr: number;
  /** True while the ring has no live members — it fades out, then unmaps. */
  dying: boolean;
  /** User-spun angular offset applied to every member slot, radians. */
  spin: number;
  /** Spin release velocity, rad/s — decays to rest on its own. */
  spinV: number;
  /** Chip-clicked expansion: idle members render regardless of zoom. */
  expanded: boolean;
  /** 0–1: how far collapsed members have expanded (deep zoom or chip click). */
  expandLevel: number;
  chipX: number;
  chipY: number;
  chipR: number;
  chipN: number;
  chipVis: number;
  chipSprite: TextSprite | null;
  chipEpoch: number;
  /** Loudest attention pooled inside the chip — collapse must never hide it. */
  chipAttn: AttentionSignal | null;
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
  private readonly accent: string | null;

  private cssW = 0;
  private cssH = 0;
  private bs = 1;
  private insetL = 0;
  private insetR = 0;
  private cx = 0;
  private cy = 0;
  private R = 200;
  private epoch = 1;

  private rotC = 0;
  private time = 0;
  /** Wall-clock ms of the current frame — `updatedAtMs` ages are measured against it. */
  private wallNow = 0;
  /** performance.now() of the last camera-affecting input; ambient drift waits on it. */
  private lastInputMs = 0;
  private driftEnabled = true;
  /** Semantic-zoom gates for the current eased zoom, refreshed in update(). */
  private gateMember = 1;
  private gateLabel = 1;
  private glyph = 1;
  /** Project keys hidden by the user's filter curation. */
  private hiddenProjects = new Set<string>();
  /** Members currently filtered out — the honest "N hidden by filter" count. */
  private hiddenByFilter = 0;
  /** Live attention signals by node id — set per snapshot, read per frame. */
  private attention = new Map<string, AttentionSignal>();
  /** Director flight: the node being centred until `flyUntil` (frame clock ms). */
  private flyId: string | null = null;
  private flyUntil = 0;
  /** Person node projected to screen space (camera transform of cx/cy). */
  private px = 640;
  private py = 360;
  private personSR = 18;

  private state: VizState | null = null;
  private workers = new Map<string, NodeView>();
  private satellites = new Map<string, NodeView>();
  private rings = new Map<string, RingView>();
  private hostById = new Map<string, HostInfo>();
  private branches = new Map<string, BranchView>();
  private workerOrder: NodeView[] = [];
  private satelliteOrder: NodeView[] = [];
  private branchOrder: BranchView[] = [];
  private labelOrder: LabelItem[] = [];
  private firstState = true;

  private pulses: Pulse[] = [];
  private sparks: Spark[] = [];
  private ripples: Ripple[] = [];
  private rects = new Float32Array(MAX_RECTS * 4);
  private rectCount = 0;
  private scratch = { x: 0, y: 0 };
  private scratch2 = { x: 0, y: 0 };

  private personR = 18;
  private stats = { workers: 0, agents: 0, branches: 0 };
  private personLabel: TextSprite | null = null;
  private personLabelEpoch = 0;

  /* ------------------------------------------------------ camera + select */
  private camera = new Camera();
  private selectedId: string | null = null;
  /** Node a programmatic flight is gliding toward — set by the return digest. */
  private pDown = false;
  private pMoved = false;
  private pOnNode = false;
  private pId = -1;
  private pX0 = 0;
  private pY0 = 0;
  private pLastT = 0;
  /** Ring grabbed for a spin drag; its centre is the pivot, not the hub. */
  private pRing: RingView | null = null;
  private pRingA = 0;

  /** Fires on click-select (id) or click on empty space (null). */
  onSelect: ((id: string | null) => void) | null = null;

  /** Fires on double-click over a node — the app decides what focusing means. */
  onFocus: ((id: string) => void) | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    sprites: SpriteCache,
    opts: WheelOptions,
  ) {
    this.ctx = canvas.getContext('2d', { alpha: true })!;
    this.sprites = sprites;
    this.reduced = opts.reducedMotion;
    this.accent = opts.accent ?? null;
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('dblclick', this.onDblClick);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    for (let i = 0; i < MAX_PULSES; i++) {
      this.pulses.push({ active: false, t0: 0, dur: 1000, fromId: '', toId: '', toBranch: false, color: '#fff', curved: false, burst: false, person: false });
    }
    for (let i = 0; i < MAX_SPARKS; i++) {
      this.sparks.push({ active: false, x: 0, y: 0, vx: 0, vy: 0, life: 0, max: 1, color: '#fff', size: 8 });
    }
    for (let i = 0; i < RIPPLE_MAX_TOTAL; i++) {
      this.ripples.push({ active: false, nodeId: '', t0: 0 });
    }
    this.lastInputMs = performance.now();
  }

  setReducedMotion(v: boolean): void {
    this.reduced = v;
  }

  /**
   * Ambient drift off while a harness drives the wheel — pointer-position
   * checks are authored against still geometry, and an idle sky would move
   * the targets under the cursor. The interact script calls this via the
   * dev-only __ovWheel seam; nothing else needs it.
   */
  setAmbientDrift(on: boolean): void {
    this.driftEnabled = on;
  }

  /** Any camera input makes the drift yield instantly — it waits, never fights. */
  private noteInput(): void {
    this.lastInputMs = performance.now();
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

  /**
   * A single expanding dotted ring on a node — the spatial half of a voice
   * announcement, so the thing spoken about is also the thing seen. One
   * shot (~620ms), monochrome, skipped under reduced motion.
   */
  announceNode(id: string, now: number): void {
    const v = this.workers.get(id) ?? this.satellites.get(id);
    if (v && !v.filteredOut) v.voiceAt = now;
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

  private pointerPos(e: MouseEvent): { x: number; y: number; angle: number } {
    const rect = this.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    return { x, y, angle: Math.atan2(y - this.py, x - this.px) };
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    this.noteInput();
    const p = this.pointerPos(e);
    this.pDown = true;
    this.pMoved = false;
    this.pId = e.pointerId;
    this.pX0 = p.x;
    this.pY0 = p.y;
    this.pLastT = performance.now();
    this.canvas.dataset.dragging = '1';
    // A hand on the map cancels the director's flight.
    this.flyId = null;
    this.camera.stopFly();
    // Maps pan, they don't spin: a drag from empty space pans; Shift keeps the
    // old rotate affordance; a drag that begins on a node drags nothing; a
    // drag that begins on a ring's disc spins that ring on its own pivot.
    this.pOnNode = this.hitTest(p.x, p.y) !== null;
    this.pRing = null;
    if (!this.pOnNode) {
      if (e.shiftKey) this.camera.grabRotate(p.angle);
      else {
        this.pRing = this.ringHit(p.x, p.y);
        if (this.pRing) {
          this.pRingA = Math.atan2(p.y - this.pRing.sy, p.x - this.pRing.sx);
          this.pRing.spinV = 0;
        } else {
          this.camera.grabPan(p.x, p.y);
        }
      }
    }
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* jsdom */
    }
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.pDown || e.pointerId !== this.pId) return;
    this.noteInput();
    const p = this.pointerPos(e);
    if (!this.pMoved && Math.hypot(p.x - this.pX0, p.y - this.pY0) > 4) this.pMoved = true;
    const now = performance.now();
    const dt = (now - this.pLastT) / 1000;
    this.pLastT = now;
    if (this.pRing) {
      // Spin follows the pointer about the ring's own centre. The anchor
      // tracks every move; the offset only applies past the drag threshold,
      // so a wobbling click can never jog the ring.
      const a = Math.atan2(p.y - this.pRing.sy, p.x - this.pRing.sx);
      const d = angleDelta(this.pRingA, a);
      this.pRingA = a;
      if (this.pMoved) {
        this.pRing.spin += d;
        if (!this.reduced) this.pRing.spinV = dt > 0.004 ? clamp(d / dt, -5, 5) : 0;
      }
      return;
    }
    this.camera.dragTo(p.x, p.y, p.angle, dt);
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (!this.pDown || e.pointerId !== this.pId) return;
    this.pDown = false;
    this.canvas.dataset.dragging = '0';
    const p = this.pointerPos(e);
    if (!this.pMoved) {
      // A member under the pointer always wins over the pool chip — the chip
      // is only a click target where it does not cover a live member.
      const hit = this.hitTest(p.x, p.y);
      if (hit !== null) this.onSelect?.(hit);
      else {
        const chip = this.chipHit(p.x, p.y);
        if (chip) chip.expanded = !chip.expanded;
        else this.onSelect?.(null);
      }
    }
    this.pRing = null;
    this.camera.release(!this.reduced);
  };

  private onPointerCancel = (e: PointerEvent): void => {
    if (e.pointerId !== this.pId) return;
    this.pDown = false;
    this.canvas.dataset.dragging = '0';
    if (this.pRing) this.pRing.spinV = 0;
    this.pRing = null;
    this.camera.release(false);
  };

  private onDblClick = (e: MouseEvent): void => {
    const p = this.pointerPos(e);
    const hit = this.hitTest(p.x, p.y);
    if (hit !== null) this.onFocus?.(hit);
  };

  private onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.noteInput();
    const p = this.pointerPos(e);
    this.camera.zoomBy(-e.deltaY / 120, p.x, p.y);
  };

  private hitTest(x: number, y: number): string | null {
    const items: { id: string; x: number; y: number; r: number }[] = [];
    for (const v of this.workers.values()) if (v.vis > 0.3) items.push(v);
    for (const v of this.satellites.values()) if (v.vis > 0.3) items.push(v);
    const hit = hitTestNode(items, x, y);
    return hit ? hit.id : null;
  }

  /** The clickable idle-collapse chip of the ring under the point, if any. */
  private chipHit(x: number, y: number): RingView | null {
    const items: { x: number; y: number; r: number; g: RingView }[] = [];
    for (const g of this.rings.values()) {
      if (g.chipVis > 0.4 && g.chipN > 0) items.push({ x: g.chipX, y: g.chipY, r: g.chipR, g });
    }
    const hit = hitTestNode(items, x, y, 8);
    return hit ? hit.g : null;
  }

  /**
   * Innermost live ring whose orbit band contains the point — the spin
   * handle. Grabbing near the circumference spins the ring; empty space
   * inside the disc still belongs to the map pan.
   */
  private ringHit(x: number, y: number): RingView | null {
    let best: RingView | null = null;
    for (const g of this.rings.values()) {
      if (g.dying || g.vis <= 0.3) continue;
      const d = Math.hypot(x - g.sx, y - g.sy);
      const inner = g.sr - Math.min(30, g.sr * 0.4);
      if (d <= g.sr + 12 && d >= inner && (!best || g.sr < best.sr)) best = g;
    }
    return best;
  }

  /** Return the camera to its default detent, centred, unrotated, rings unspun. */
  resetView(): void {
    this.noteInput();
    this.flyId = null;
    this.camera.reset();
    for (const g of this.rings.values()) {
      g.spin = 0;
      g.spinV = 0;
    }
  }

  /** Per-snapshot attention signals from the tracker's evaluation (memory-only). */
  setAttention(signals: Map<string, AttentionSignal>): void {
    this.attention = signals;
  }

  /**
   * The attention director's move: glide the camera so this node lands at
   * centre. A pooled node expands its ring first — flying somewhere
   * invisible would be a lie. Returns false for filtered-out or gone nodes.
   */
  focusNode(id: string): boolean {
    const v = this.workers.get(id) ?? this.satellites.get(id);
    if (!v || v.gone || v.filteredOut) return false;
    const g = this.rings.get(v.ringKey);
    if (g && isCollapsible(v.data)) g.expanded = true;
    this.flyId = id;
    this.flyUntil = this.time + 1600;
    // Begin the flight immediately — the frame loop treats a non-flying camera
    // as user cancellation, so the aim must be live before the next frame.
    const z = this.camera.zoomC;
    this.camera.flyTo(this.cssW / 2 - v.wx * z, this.cssH * 0.52 - v.wy * z);
    return true;
  }

  /**
   * Glide the camera so the agent's node lands near canvas centre — the
   * digest's doors. Filtered-out or gone nodes keep their selection only;
   * there is nothing honest to fly to.
   */
  flyToAgent(id: string): void {
    const v = this.workers.get(id) ?? this.satellites.get(id);
    if (!v || v.gone || v.filteredOut) return;
    this.flyId = id;
    this.flyUntil = this.time + 2400;
    const z = this.camera.zoomC;
    this.camera.flyTo(this.cssW / 2 - v.wx * z, this.cssH * 0.52 - v.wy * z);
  }

  /** Camera readback for the CDP harness: pan offset + eased/detented zoom. */
  cameraState(): { rot: number; zoomIndex: number; zoomC: number; ox: number; oy: number } {
    const c = this.camera;
    return { rot: c.rot, zoomIndex: c.zoomIndex, zoomC: c.zoomC, ox: c.ox, oy: c.oy };
  }

  /** Hit-testable node positions in canvas CSS px — the CDP harness's truth. */
  nodePositions(): { id: string; x: number; y: number; r: number }[] {
    const out: { id: string; x: number; y: number; r: number }[] = [];
    for (const v of this.workers.values()) if (v.vis > 0.3) out.push({ id: v.id, x: v.x, y: v.y, r: v.r });
    for (const v of this.satellites.values()) if (v.vis > 0.3) out.push({ id: v.id, x: v.x, y: v.y, r: v.r });
    return out;
  }

  /** Live ripple count — capture/test seam for timing a mid-flight shot. */
  rippleCount(): number {
    let n = 0;
    for (const r of this.ripples) if (r.active) n++;
    return n;
  }

  /** Rings + their chips in canvas CSS px — filter and density test seam. */
  ringInfo(): { key: string; label: string; x: number; y: number; r: number; liveCount: number; expanded: boolean; spin: number; chip: { x: number; y: number; r: number; n: number; attn: string | null } | null }[] {
    const out: ReturnType<Wheel['ringInfo']> = [];
    for (const g of this.rings.values()) {
      out.push({
        key: g.key,
        label: g.label,
        x: g.sx,
        y: g.sy,
        r: g.sr,
        liveCount: g.members.filter((m) => !m.leaving).length,
        expanded: g.expanded,
        spin: g.spin,
        chip: g.chipVis > 0.05 && g.chipN > 0 ? { x: g.chipX, y: g.chipY, r: g.chipR, n: g.chipN, attn: g.chipAttn?.kind ?? null } : null,
      });
    }
    return out;
  }

  /**
   * The project-filter write: hide members whose ring key is in `hidden`.
   * Returns how many members the filter currently removes — the honest count.
   */
  setProjectFilter(hidden: ReadonlySet<string>): number {
    this.hiddenProjects = new Set(hidden);
    this.relayoutRings();
    return this.hiddenByFilter;
  }

  reset(): void {
    this.workers.clear();
    this.satellites.clear();
    this.rings.clear();
    this.hostById.clear();
    this.branches.clear();
    this.workerOrder = [];
    this.satelliteOrder = [];
    this.branchOrder = [];
    this.labelOrder = [];
    this.state = null;
    this.firstState = true;
    this.selectedId = null;
    this.attention.clear();
    this.flyId = null;
    this.camera.reset();
    for (const p of this.pulses) p.active = false;
    for (const s of this.sparks) s.active = false;
    for (const r of this.ripples) r.active = false;
    this.lastInputMs = performance.now();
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
  }

  private layout(): void {
    const free = Math.max(120, this.cssW - this.insetL - this.insetR);
    const hLimit = this.cssH / 2 - 30;
    const wLimit = free / (2 * 1.62);
    // World geometry never carries the camera: zoom and pan are a projection
    // applied on top, so the layout below is the same at every detent.
    this.R = Math.max(70, Math.max(hLimit * 0.62, Math.min(hLimit, wLimit)));
    this.cx = this.insetL + free / 2;
    this.cy = this.cssH / 2 + 2;
    // The person anchors the constellation: a modest centre node, not a hub.
    this.personR = clamp(this.R * 0.11, 12, 30);
    this.relayoutRings();
  }

  /**
   * Recompute ring membership + target placements from the live node maps.
   * Ring centres ease toward targets in update(), so layout never pops.
   * Filtered-out projects keep their nodes (they crossfade out) but surrender
   * their rings — and the honest count of hidden members is kept for the HUD.
   */
  private relayoutRings(): void {
    const all = [...this.workers.values(), ...this.satellites.values()].filter((v) => !v.gone);
    let hidden = 0;
    for (const v of all) {
      v.ringKey = projectKeyOf(v.data);
      v.filteredOut = this.hiddenProjects.has(v.ringKey);
      if (v.filteredOut) hidden++;
    }
    this.hiddenByFilter = hidden;
    const members = all.filter((v) => !v.filteredOut);
    const byRing = new Map<string, NodeView[]>();
    for (const v of members) {
      const list = byRing.get(v.ringKey);
      if (list) list.push(v);
      else byRing.set(v.ringKey, [v]);
    }
    const specs = [...byRing.entries()].map(([key, list]) => ({
      key,
      label: projectLabelOf(list[0]!.data),
      count: list.length,
    }));
    for (const p of layoutRings(specs, this.cx, this.cy, this.cssW, this.cssH, this.insetL, this.insetR)) {
      const tr = p.r;
      const list = byRing.get(p.key)!;
      const spec = specs.find((s) => s.key === p.key)!;
      // Within a ring, same-host members sit adjacent — host grouping reads
      // spatially without any hue-coding, and state ordering keeps the most
      // active agents together.
      list.sort(
        (a, b) =>
          this.satelliteHostSortKey(a).localeCompare(this.satelliteHostSortKey(b)) ||
          stateRank(a.data) - stateRank(b.data) ||
          a.id.localeCompare(b.id),
      );
      let g = this.rings.get(p.key);
      if (!g) {
        g = {
          key: p.key,
          label: spec.label,
          x: p.x,
          y: p.y,
          r: tr,
          tx: p.x,
          ty: p.y,
          tr,
          nodeR: 16,
          vis: 0,
          members: [],
          nameSprite: null,
          countSprite: null,
          liveCount: -1,
          epoch: 0,
          sx: p.x,
          sy: p.y,
          sr: tr,
          dying: false,
          spin: 0,
          spinV: 0,
          expanded: false,
          expandLevel: 0,
          chipX: p.x,
          chipY: p.y,
          chipR: 10,
          chipN: 0,
          chipVis: 0,
          chipSprite: null,
          chipEpoch: 0,
          chipAttn: null,
        };
        this.rings.set(p.key, g);
      } else {
        g.dying = false;
      }
      g.label = spec.label;
      g.tx = p.x;
      g.ty = p.y;
      g.tr = tr;
      g.nodeR = clamp(((TAU * tr) / Math.max(1, list.length)) * 0.36, 7, 40);
      g.members = list;
    }
    for (const [key, g] of this.rings) {
      // A ring with no visible members fades out rather than popping, whether
      // it lost them to the filter or to the agents leaving.
      if (!byRing.has(key)) {
        g.dying = true;
        g.members = [];
        if (g.vis <= 0.02) this.rings.delete(key);
      }
    }
  }

  /* ----------------------------------------------------------------- data */

  setState(state: VizState): void {
    this.state = state;
    const first = this.firstState;
    this.firstState = false;
    this.hostById = new Map((state.hosts ?? []).map((host) => [host.id, host]));

    const workers = state.agents.filter((a) => a.role === 'worker');
    const agents = state.agents.filter((a) => a.role === 'agent');
    // The coordinator is a member like every other agent — it sits on its
    // own project's ring; only the person anchors the centre.
    const coord = state.coordinator ? [{ ...state.coordinator, role: 'worker' as const }] : [];
    this.syncNodes(this.workers, this.workerOrder, [...workers, ...coord], 'worker', first);
    this.syncNodes(this.satellites, this.satelliteOrder, agents, 'agent', first);
    this.workerOrder = this.workerOrder.filter((v) => !v.leaving);
    this.satelliteOrder = this.satelliteOrder.filter((v) => !v.leaving);
    this.syncBranches(state.branches, first);
    this.relayoutRings();

    this.stats.workers = workers.length;
    this.stats.agents = agents.length;
    this.stats.branches = state.branches.length;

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
          ringKey: '',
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
          voiceAt: 0,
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
          wx: this.cx,
          wy: this.cy,
          visC: 1,
          vis: 0,
          collapseC: 0,
          filteredOut: false,
        };
        fresh++;
        v.radius = this.personR * 0.6;
        map.set(data.id, v);
        order.push(v);
        v.angle = this.slotAngleFor(order.length - 1, order.length);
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
          // State-transition ripples fire here — the sync knows the landing
          // state, while the event stream only knows that it changed.
          if (rippleWorthy('state_changed', data.state) && !v.filteredOut) this.spawnRipple(v.id, performance.now());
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

  /** Contiguous same-host runs along a ring's orbit, in orbit order. */
  private ringHostGroups(g: RingView): { key: string; state: HostInfo['state']; a0: number; a1: number }[] {
    const groups: { key: string; state: HostInfo['state']; a0: number; a1: number }[] = [];
    for (const v of g.members) {
      if (v.leaving || v.appear <= 0.05) continue;
      const key = this.hostKeyFor(v.data.hostId);
      const angle = v.angle + this.rotC + g.spin;
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.a1 = Math.max(last.a1, angle);
        continue;
      }
      groups.push({ key, state: this.hostStateFor(key), a0: angle, a1: angle });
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

  private slotAngleFor(index: number, count: number): number {
    return -Math.PI / 2 + (index / Math.max(1, count)) * TAU;
  }

  /** Which project ring a churn branch belongs to — membership is truth. */
  private branchRingKey(b: BranchView): string | null {
    for (const id of b.data.agentIds) {
      const v = this.workers.get(id) ?? this.satellites.get(id);
      if (v) return v.ringKey;
    }
    const repo = b.data.repo?.split(/[\\/]/).filter(Boolean).pop()?.toLowerCase();
    if (repo && this.rings.has(repo)) return repo;
    if (this.rings.has('other')) return 'other';
    return this.rings.keys().next().value ?? null;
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
          if (ev.agentId && ev.targetId) this.spawnPulse(ev.agentId, ev.targetId, this.accent ?? MESSAGE_HEX, now + delay, false);
          break;
        case 'tool_call':
          if (ev.agentId) this.spawnSparks(ev.agentId, ev.toolKind ?? 'other');
          break;
        case 'commit':
          this.onCommit(ev, now + delay);
          break;
        case 'agent_stopped': {
          const v = ev.agentId ? this.workers.get(ev.agentId) ?? this.satellites.get(ev.agentId) : undefined;
          if (v) this.spawnRipple(v.id, now + delay);
          break;
        }
        case 'agent_started':
        case 'task_started':
        case 'stall_detected':
        case 'task_done':
        case 'task_failed':
        case 'report':
        case 'state_changed': {
          const v = ev.agentId ? this.workers.get(ev.agentId) ?? this.satellites.get(ev.agentId) : undefined;
          if (v) {
            v.flash = Math.max(v.flash, ev.type === 'stall_detected' ? 1 : 0.8);
            // Discrete events ripple on arrival; state_changed is handled by
            // the node sync above, which is the only place the new state is
            // already known (events arrive before the snapshot does).
            if (ev.type !== 'state_changed' && rippleWorthy(ev.type, null)) this.spawnRipple(v.id, now + delay);
          }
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
    if (ev.agentId && this.workers.has(ev.agentId) && !this.reduced) this.spawnPulse(ev.agentId, b.id, this.accent ?? MESSAGE_HEX, at, true);
  }

  private spawnPulse(fromId: string, toId: string, color: string, at: number, toBranch: boolean): void {
    const coordId = this.state?.coordinator?.id ?? null;
    const endpoint = (id: string): boolean => {
      if (id === PERSON_NODE_ID || id === coordId) return true;
      const v = this.workers.get(id) ?? this.satellites.get(id);
      return !!v && !v.filteredOut;
    };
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

  private spawnRipple(nodeId: string, at: number): void {
    if (this.reduced) return;
    let forNode = 0;
    let total = 0;
    for (const r of this.ripples) {
      if (!r.active) continue;
      total++;
      if (r.nodeId === nodeId) forNode++;
    }
    if (!rippleSlotOpen(forNode, total)) return;
    const slot = this.ripples.find((r) => !r.active);
    if (!slot) return;
    slot.active = true;
    slot.nodeId = nodeId;
    slot.t0 = at;
  }

  private spawnSparks(id: string, kind: keyof typeof TOOL_HEX): void {
    const v = this.workers.get(id) ?? this.satellites.get(id);
    if (!v || v.filteredOut) return;
    v.flash = Math.max(v.flash, 0.35);
    if (this.reduced) return;
    const color = TOOL_HEX[kind];
    const n = kind === 'edit' ? 4 : 5;
    const g = this.rings.get(v.ringKey);
    const out = Math.atan2(v.y - (g?.sy ?? this.py), v.x - (g?.sx ?? this.px));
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
    ctx.setTransform(this.bs, 0, 0, this.bs, 0, 0);
    // The field is one flat fill — the person dial moved into drawPerson.
    ctx.fillStyle = '#0e0f10';
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    this.update(dt, timeMs);
    this.drawConstellation(ctx);
    this.drawBranchArcs(ctx);
    this.drawLinks(ctx);
    this.drawPerson(ctx);
    this.placeLabels();
    this.drawPulses(ctx, timeMs);
    this.drawSparks(ctx, dt);
    this.drawRipples(ctx, timeMs);
    this.drawLabels(ctx, dt);
    this.drawStallRings(ctx, timeMs);
    this.drawAttentionMarks(ctx, timeMs);
  }

  private update(dt: number, t: number): void {
    this.camera.update(dt, this.reduced);
    // Ambient drift: untouched for a minute and the sky begins a slow orbital
    // wander; the first input drops the gate to zero mid-frame, no fight.
    const drift = this.driftEnabled && !this.reduced ? driftGate(t, this.lastInputMs) * driftSpeed(this.camera.zoomC) : 0;
    if (drift > 0) this.camera.rot += drift * dt;
    // The flight re-aim: the target node still drifts on its orbit, so aim
    // each frame until the camera is essentially on it — or the node vanishes,
    // a pointer flight-cancel ends it, or the flight window expires.
    if (this.flyId) {
      const v = this.workers.get(this.flyId) ?? this.satellites.get(this.flyId);
      if (!v || v.gone || !this.camera.flying || this.time >= this.flyUntil) {
        this.flyId = null;
        this.camera.stopFly();
      } else {
        const z = this.camera.zoomC;
        const tox = this.cssW / 2 - v.wx * z;
        const toy = this.cssH * 0.52 - v.wy * z;
        if (Math.hypot(this.camera.ox - tox, this.camera.oy - toy) < 3) {
          this.flyId = null;
        } else {
          this.camera.flyTo(tox, toy);
        }
      }
    }
    this.rotC = this.camera.rot;
    this.wallNow = Date.now();
    const z = this.camera.zoomC;
    const ox = this.camera.ox;
    const oy = this.camera.oy;
    this.gateMember = memberGate(z);
    this.gateLabel = labelGate(z);
    this.glyph = glyphScale(z);
    for (const g of this.rings.values()) {
      g.vis = g.dying ? Math.max(0, g.vis - dt * 2.4) : Math.min(1, g.vis + dt * 1.6);
      // Released spin inertia: a pure exponential decay about the ring pivot.
      if (g.spinV !== 0 && g !== this.pRing) {
        g.spin += g.spinV * dt;
        g.spinV *= Math.exp(-3.4 * dt);
        if (Math.abs(g.spinV) < 0.01) g.spinV = 0;
      }
      if (this.reduced) {
        g.x = g.tx;
        g.y = g.ty;
        g.r = g.tr;
      } else {
        g.x = damp(g.x, g.tx, 4.5, dt);
        g.y = damp(g.y, g.ty, 4.5, dt);
        g.r = damp(g.r, g.tr, 4.5, dt);
      }
      g.sx = g.x * z + ox;
      g.sy = g.y * z + oy;
      g.sr = g.r * z;
      // Deep zoom expands pooled members back onto the orbit; a chip click
      // pins the ring expanded regardless of where the camera sits.
      g.expandLevel = Math.max(g.expanded ? 1 : 0, idleExpand(z));
      let chipN = 0;
      let chipMx = 0;
      let chipMy = 0;
      const chipSignals: AttentionSignal[] = [];
      for (const v of g.members) {
        if (isCollapsible(v.data) && !v.leaving) {
          chipN++;
          const a = v.angle + this.rotC + g.spin;
          chipMx += Math.cos(a);
          chipMy += Math.sin(a);
          const sig = this.attention.get(v.id);
          if (sig) chipSignals.push(sig);
        }
      }
      g.chipN = chipN;
      // Collapse survival: pooled attention surfaces on the chip itself, so a
      // quiet screen provably means a quiet machine.
      g.chipAttn = rollupAttention(chipSignals);
      // Expanded rings keep the chip as a "−N" badge just off the orbit so
      // the pool can be re-collapsed; otherwise it rides the orbit as "+N".
      const chipTarget = chipN > 0 ? Math.max(1 - Math.min(1, g.expandLevel), g.expanded ? 1 : 0) : 0;
      g.chipVis = this.reduced ? chipTarget : damp(g.chipVis, chipTarget, 8, dt);
      if (chipN > 0) {
        let ma = Math.atan2(chipMy, chipMx);
        if (chipMx * chipMx + chipMy * chipMy < 1e-4) ma = -Math.PI / 2;
        const ux = Math.cos(ma);
        const uy = Math.sin(ma);
        g.chipR = clamp(g.nodeR * this.glyph * 0.82, 8, 20);
        const off = g.expanded ? g.chipR * 2.6 : 0;
        g.chipX = (g.x + ux * g.r) * z + ox + ux * off;
        g.chipY = (g.y + uy * g.r) * z + oy + uy * off;
      }
      if (g.dying && g.vis <= 0) this.rings.delete(g.key);
    }
    this.px = this.cx * z + ox;
    this.py = this.cy * z + oy;
    this.personSR = this.personR * this.glyph;
    // The filter is a crossfade, not a deletion: hidden members keep their
    // last world position and sink out of view while their rings unmap.
    for (const v of [...this.workers.values(), ...this.satellites.values()]) {
      v.visC = this.reduced ? (v.filteredOut ? 0 : 1) : damp(v.visC, v.filteredOut ? 0 : 1, 9, dt);
    }
    const settle = (v: NodeView, index: number, count: number): void => {
      if (v.delay > 0) {
        v.delay -= dt;
        return;
      }
      const g = this.rings.get(v.ringKey);
      const ringR = g?.r ?? this.personR;
      if (v.leaving) {
        v.appear = Math.max(0, v.appear - dt * 2.2);
        v.radius = damp(v.radius, ringR * 0.4, 3, dt);
        if (v.appear <= 0) v.gone = true;
      } else {
        v.appear = Math.min(1, v.appear + dt * 1.5);
        const target = this.slotAngleFor(index, count);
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
      // Sinking into the idle pool is a crossfade, not a gate: a worker that
      // just finished or went quiet eases into the chip over ~a second.
      v.collapseC = this.reduced ? (isCollapsible(v.data) ? 1 : 0) : damp(v.collapseC, isCollapsible(v.data) ? 1 : 0, 2.8, dt);
    };

    for (const g of this.rings.values()) {
      for (let i = 0; i < g.members.length; i++) settle(g.members[i]!, i, g.members.length);
    }
    for (const [id, v] of this.workers) if (v.gone) this.workers.delete(id);
    for (const [id, v] of this.satellites) if (v.gone) this.satellites.delete(id);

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

  /**
   * Slot a member: world position on its ring's orbit first, then the camera
   * projection (world × zoom + offset) gives the screen position hit tests
   * and sprites consume. Effective visibility folds in the filter crossfade
   * and the semantic zoom gates, so nothing downstream re-derives them.
   */
  private place(v: NodeView): void {
    const g = this.rings.get(v.ringKey);
    const rcx = g?.x ?? this.cx;
    const rcy = g?.y ?? this.cy;
    const a = v.angle + this.rotC + (g?.spin ?? 0);
    v.wx = rcx + Math.cos(a) * v.radius;
    v.wy = rcy + Math.sin(a) * v.radius;
    const z = this.camera.zoomC;
    v.x = v.wx * z + this.camera.ox;
    v.y = v.wy * z + this.camera.oy;
    const base = (g?.nodeR ?? 14) * this.glyph;
    v.r = base * easeOutBack(clamp(v.appear, 0, 1));
    if (!Number.isFinite(v.r) || v.r < 0) v.r = 0;
    v.alpha = easeOutCubic(clamp(v.appear, 0, 1));
    // Attention outranks the density ladder like the stall does: a node the
    // instrument is pointing at never fades to a ring-only silhouette.
    const gate = v.data.stall || this.attention.has(v.id) ? 1 : this.gateMember;
    const expand = lerp(1, g?.expandLevel ?? 1, v.collapseC);
    v.vis = v.alpha * v.visC * gate * expand;
  }

  /** Pinning a run scopes the view: rings holding run members stay bright. */
  private ringDim(g: RingView): number {
    if (!this.state?.pinnedRunId) return 1;
    return g.members.some((m) => m.kind === 'worker' && !m.leaving) ? 1 : 0.22;
  }

  /* -------------------------------------------------------------- drawing */

  /** Churn arcs ride just outside their project ring's orbit. */
  private drawBranchArcs(ctx: CanvasRenderingContext2D): void {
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

    const perRing = new Map<string, number>();
    for (const b of this.branches.values()) {
      const key = this.branchRingKey(b);
      const g = key ? this.rings.get(key) : null;
      if (!g || b.appear <= 0.01) {
        if (b.appear > 0.01) b.want = 0;
        continue;
      }
      // Branch arc rides the ring: anchored at the mean angle of its agents,
      // or spread around the ring when no member anchors it.
      let a: number;
      const memberAngles = b.data.agentIds
        .map((id) => this.workers.get(id) ?? this.satellites.get(id))
        .filter((v): v is NodeView => !!v && !v.leaving)
        .map((v) => v.angle + this.rotC + (this.rings.get(v.ringKey)?.spin ?? 0));
      if (memberAngles.length > 0) {
        const mx = memberAngles.reduce((s, t) => s + Math.cos(t), 0);
        const my = memberAngles.reduce((s, t) => s + Math.sin(t), 0);
        a = Math.atan2(my, mx);
      } else {
        const idx = perRing.get(g.key) ?? 0;
        perRing.set(g.key, idx + 1);
        a = -Math.PI / 2 + this.rotC + idx * 1.1;
      }
      const R = g.sr + 26;
      b.screenAngle = a;
      b.x = g.sx + Math.cos(a) * R;
      b.y = g.sy + Math.sin(a) * R;
      const dim = this.ringDim(g) * g.vis * this.gateMember;
      const w = b.width * b.appear;
      const known = b.data.linesAdded !== null || b.data.linesRemoved !== null;
      const add = Math.max(0, b.added);
      const rem = Math.max(0, b.removed);
      const total = add + rem;
      const fa = known && total > 0 ? add / total : 1;
      const a0 = a - w / 2;
      const a1 = a + w / 2;
      const split = a0 + (a1 - a0) * fa;
      batchFor(b.appear * dim * (known ? 0.32 : 0.18)).arc(g.sx, g.sy, R, a0, a1, { spacing: 5.2, size: known ? 1.65 : 1.3 });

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
          const batch = tickFor(color, b.appear * dim * 0.62);
          for (let i = 0; i < count; i++) {
            const k = count === 1 ? 0.5 : i / (count - 1);
            const aa = from + span * (0.14 + 0.72 * k);
            for (const rr of [R - 2.8, R + 2.8]) batch.dot(g.sx + Math.cos(aa) * rr, g.sy + Math.sin(aa) * rr, 1.45);
          }
        };
        addTicks(add, ADDED_HEX, a0, split);
        addTicks(rem, REMOVED_HEX, split, a1);
      }

      if (b.flash > 0.02) batchFor(b.appear * dim * b.flash * 0.72).arc(g.sx, g.sy, R, a0, a1, { spacing: 3.4, size: 2.0 });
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

  /**
   * Membership spokes: each agent is joined to its ring centre by the same
   * dotted medium as packet routes — "this agent belongs to this checkout".
   */
  private drawLinks(ctx: CanvasRenderingContext2D): void {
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

    for (const g of this.rings.values()) {
      const dim = this.ringDim(g) * g.vis;
      for (const v of g.members) {
        if (v.vis <= 0.02) continue;
        const dx = v.x - g.sx;
        const dy = v.y - g.sy;
        const d = Math.hypot(dx, dy) || 1;
        const ux = dx / d;
        const uy = dy / d;
        const x0 = g.sx + ux * 16;
        const y0 = g.sy + uy * 16;
        const x1 = v.x - ux * (v.r + 3);
        const y1 = v.y - uy * (v.r + 3);
        const stateAlpha = v.to === 'working' ? 0.6 : v.to === 'waiting' ? 0.34 : v.to === 'failed' ? 0.24 : v.to === 'done' || v.to === 'parked' ? 0.09 : 0.16;
        const spacing = v.to === 'working' ? 5.2 : 7.2;
        const size = v.to === 'working' ? 1.7 : 1.3;
        batchFor(stateAlpha * v.vis * dim, spacing, size).line(x0, y0, x1, y1, { spacing, size });
      }
    }

    ctx.fillStyle = PAPER_HEX;
    for (const entry of batches.values()) {
      ctx.globalAlpha = entry.alpha;
      entry.batch.fill(ctx);
    }

    // The person talks to the coordinator: one dotted link from the centre
    // node to wherever the coordinator sits on its ring.
    const coordId = this.state?.coordinator?.id ?? null;
    const coord = coordId ? this.workers.get(coordId) ?? this.satellites.get(coordId) : undefined;
    if (coord && coord.vis > 0.05) {
      const dx = coord.x - this.px;
      const dy = coord.y - this.py;
      const d = Math.hypot(dx, dy) || 1;
      const ux = dx / d;
      const uy = dy / d;
      const personLink = new DotBatch(this.bs);
      personLink.line(this.px + ux * (this.personSR + 3), this.py + uy * (this.personSR + 3), coord.x - ux * (coord.r + 3), coord.y - uy * (coord.r + 3), {
        spacing: 6.5,
        size: 1.55,
      });
      ctx.globalAlpha = 0.32 * coord.vis;
      personLink.fill(ctx);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * Rings first (orbit + host arcs), then every member with identical node
   * grammar — no worker/satellite visual caste, only state and membership.
   */
  private drawConstellation(ctx: CanvasRenderingContext2D): void {
    for (const g of this.rings.values()) {
      if (g.vis <= 0.02) continue;
      const dim = this.ringDim(g);
      const focused = this.state?.pinnedRunId !== null && this.state?.pinnedRunId !== undefined && dim === 1;

      // The orbit itself: a closed dotted circle — the membership boundary.
      const orbit = new DotBatch(this.bs);
      orbit.arc(g.sx, g.sy, g.sr, 0, TAU, { spacing: 5.0, size: 1.35, closed: true });
      ctx.fillStyle = PAPER_HEX;
      ctx.globalAlpha = g.vis * dim * (focused ? 0.3 : 0.15);
      orbit.fill(ctx);

      // Host arcs outside the orbit: contiguous same-host runs, drawn fainter
      // for non-live hosts. Member-level detail, so it fades at map scale.
      const hostGroups = this.ringHostGroups(g);
      if (hostGroups.length > 1) {
        const slot = TAU / Math.max(1, g.members.length);
        const r0 = g.sr + 10;
        for (const hg of hostGroups) {
          const pad = slot * 0.44;
          const arcs = new DotBatch(this.bs);
          arcs.arc(g.sx, g.sy, r0, hg.a0 - pad, hg.a1 + pad, { spacing: 5.2, size: 1.5 });
          for (const a of [hg.a0 - pad, hg.a1 + pad]) {
            arcs.line(g.sx + Math.cos(a) * (r0 - 5), g.sy + Math.sin(a) * (r0 - 5), g.sx + Math.cos(a) * (r0 + 5), g.sy + Math.sin(a) * (r0 + 5), {
              spacing: 3.4,
              size: 1.5,
            });
          }
          ctx.globalAlpha = (hg.state === 'live' ? 0.3 : hg.state === 'stale' ? 0.16 : 0.1) * g.vis * dim * this.gateMember;
          arcs.fill(ctx);
        }
      }

      for (const v of g.members) {
        this.place(v);
        if (v.vis <= 0.02) continue;
        const hdim = this.hostDim(v.data.hostId);
        const { x, y, r } = v;
        const settle = easeOutCubic(v.mix);
        const residueScale = v.to === 'done' ? lerp(1, 0.82, settle) : v.to === 'failed' ? lerp(1, 0.9, settle) : v.to === 'parked' ? lerp(1, 0.86, settle) : 1;
        const drawR = r * residueScale;
        const scanActive = !this.reduced && hdim >= 1 && (v.to === 'working' || v.to === 'waiting') && drawR > 5;
        const scanPhase = scanActive ? ((((this.time / 1000) / (v.to === 'working' ? 2.35 : 3.8)) + v.phase / TAU) % 1 + 1) % 1 : undefined;
        // Activity breath: the print swells with the rhythm of the node's work
        // — a small brightness + density modulation around the state's resting
        // print. Stillness (idle/done/parked, and stalled nodes) earns nothing.
        const spec = breathSpec(v.data, this.wallNow, this.reduced);
        let breathAlpha = 1;
        let breathDensity = 0;
        if (spec) {
          const swell = Math.sin(TAU * (this.time / spec.periodMs) + v.phase);
          breathAlpha = 1 + swell * spec.amp;
          breathDensity = swell * spec.amp * 0.6;
        }
        const disc = this.sprites.halftoneDisc(drawR, clamp(v.density * (0.55 + 0.45 * hdim) + breathDensity, 0, 1), PAPER_HEX);
        const vis = visibilityForState(v.to);
        ctx.globalAlpha = v.vis * dim * hdim * Math.min(1, vis + v.flash * 0.32) * breathAlpha;
        ctx.drawImage(disc.canvas, x - disc.w / 2, y - disc.h / 2, disc.w, disc.h);
        if (scanActive && scanPhase !== undefined) {
          const scan = this.sprites.scanlineDisc(drawR, scanPhase, v.to === 'waiting');
          ctx.globalAlpha = v.vis * dim * (v.to === 'working' ? 0.3 : 0.18);
          ctx.drawImage(scan.canvas, x - scan.w / 2, y - scan.h / 2, scan.w, scan.h);
        }

        if (drawR >= 9) {
          if (v.monoEpoch !== this.epoch || !v.mono) {
            v.mono = this.sprites.text(monogram(v.data), { font: ui(650, Math.round(Math.max(9, drawR * 0.78))), color: PAPER_HEX, plate: true, plateColor: '#0e0f10', align: 'center' });
            v.monoEpoch = this.epoch;
          }
          const m = v.mono;
          ctx.globalAlpha = v.vis * dim * hdim * Math.min(1, (v.to === 'done' || v.to === 'idle' || v.to === 'unknown' || v.to === 'parked' ? 0.58 : 0.92) + v.flash * 0.3);
          ctx.drawImage(m.canvas, x - m.w / 2, y - m.h / 2, m.w, m.h);
        }
        this.drawStateMark(ctx, x, y, r, v.to, v.mix * v.vis * dim * hdim);
        if (v.mix < 1) this.drawStateMark(ctx, x, y, r, v.from, (1 - v.mix) * v.vis * dim * hdim);
        if (v.id === this.selectedId) this.strokeSelection(ctx, x, y, r, v.vis);
        if (v.voiceAt > 0) {
          const t = (this.time - v.voiceAt) / 620;
          if (t >= 1 || this.reduced) v.voiceAt = 0;
          else if (t >= 0) {
            const ring = new DotBatch(this.bs);
            ring.arc(x, y, drawR + 3.5 + t * 16, 0, TAU, { spacing: 4.4, size: 1.3, closed: true });
            ctx.fillStyle = PAPER_HEX;
            ctx.globalAlpha = (1 - t) * 0.42 * v.vis * dim * hdim;
            ring.fill(ctx);
          }
        }
      }

      // The pooled idle presence: one small stippled dot on the orbit at the
      // collapsed members' mean angle, counting what was set aside.
      if (g.chipVis > 0.02 && g.chipN > 0) {
        const chipAlpha = g.chipVis * g.vis * dim;
        const chipDisc = this.sprites.halftoneDisc(g.chipR, 0.34, PAPER_HEX, {
          label: `${g.expanded ? '-' : '+'}${g.chipN}`,
          labelFont: mono(650, Math.round(Math.max(9, g.chipR * 0.62))),
        });
        ctx.globalAlpha = chipAlpha * 0.9;
        ctx.drawImage(chipDisc.canvas, g.chipX - chipDisc.w / 2, g.chipY - chipDisc.h / 2, chipDisc.w, chipDisc.h);
        if (!g.chipSprite || g.chipEpoch !== this.epoch) {
          g.chipSprite = this.sprites.text('idle', { font: mono(500, 8), color: FAINT_HEX, plate: true, plateColor: PLATE, align: 'center' });
          g.chipEpoch = this.epoch;
        }
        const cs = g.chipSprite;
        if (cs && g.chipR >= 10) {
          ctx.globalAlpha = chipAlpha * 0.75;
          ctx.drawImage(cs.canvas, g.chipX - cs.w / 2, g.chipY + g.chipR + 3, cs.w, cs.h);
        }
        // Collapse survival: the chip wears its pooled members' loudest signal.
        if (g.chipAttn) this.drawAttentionMark(ctx, g.chipAttn, g.chipX, g.chipY, g.chipR, chipAlpha, this.time);
      }

      this.drawRingLabel(ctx, g, dim);
    }
    // Members of filtered projects ghost out at their last world positions —
    // the map transform keeps them attached to the space while they sink.
    const z = this.camera.zoomC;
    for (const v of [...this.workers.values(), ...this.satellites.values()]) {
      if (!v.filteredOut || v.visC <= 0.02 || v.alpha <= 0.02) continue;
      v.x = v.wx * z + this.camera.ox;
      v.y = v.wy * z + this.camera.oy;
      v.vis = v.alpha * v.visC;
      const disc = this.sprites.halftoneDisc(v.r, v.density, PAPER_HEX);
      ctx.globalAlpha = v.vis * 0.9;
      ctx.drawImage(disc.canvas, v.x - disc.w / 2, v.y - disc.h / 2, disc.w, disc.h);
    }
    ctx.globalAlpha = 1;
  }

  /** Project name × member count rides at the ring's empty centre. */
  private drawRingLabel(ctx: CanvasRenderingContext2D, g: RingView, dim: number): void {
    const liveCount = g.members.filter((m) => !m.leaving).length;
    if (g.epoch !== this.epoch || g.liveCount !== liveCount) {
      g.nameSprite = this.sprites.text(truncate(g.label, 20), { font: ui(600, 11), color: LABEL_DIM, plate: true, plateColor: PLATE, align: 'center', maxWidth: 120 });
      g.countSprite = this.sprites.text(`\u00d7${liveCount}`, { font: mono(500, 9), color: FAINT_HEX, plate: true, plateColor: PLATE, align: 'center' });
      g.liveCount = liveCount;
      g.epoch = this.epoch;
    }
    const alpha = g.vis * dim * 0.92;
    const name = g.nameSprite;
    const count = g.countSprite;
    const totalH = (name?.h ?? 0) + (count ? count.h + 1 : 0);
    let y = g.sy - totalH / 2;
    if (name) {
      ctx.globalAlpha = alpha;
      ctx.drawImage(name.canvas, g.sx - name.w / 2, y, name.w, name.h);
      y += name.h + 1;
    }
    if (count) {
      ctx.globalAlpha = alpha * 0.85;
      ctx.drawImage(count.canvas, g.sx - count.w / 2, y, count.w, count.h);
    }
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
    const { px, py } = this;
    const pr = this.personSR;
    // The dial ring around the person is part of the map, not the viewport:
    // it pans and zooms with everything else, so it is drawn live per frame.
    const dial = new DotBatch(this.bs);
    dial.arc(px, py, pr + 14, 0, TAU, { spacing: 5.6, size: 1.4, closed: true });
    const count = 48;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * TAU;
      const long = i % 6 === 0;
      const r0 = pr + 22;
      const r1 = pr + (long ? 30 : 26);
      dial.line(px + Math.cos(a) * r0, py + Math.sin(a) * r0, px + Math.cos(a) * r1, py + Math.sin(a) * r1, {
        spacing: 3,
        size: long ? 1.2 : 0.95,
      });
    }
    ctx.fillStyle = PAPER_HEX;
    ctx.globalAlpha = 0.12;
    dial.fill(ctx);
    const disc = this.sprites.halftonePerson(pr, PAPER_HEX);
    ctx.globalAlpha = 0.92;
    ctx.drawImage(disc.canvas, px - disc.w / 2, py - disc.h / 2, disc.w, disc.h);
    if (this.personLabelEpoch !== this.epoch || !this.personLabel) {
      this.personLabel = this.sprites.text('you', { font: ui(550, 11), color: DIM_HEX, align: 'center' });
      this.personLabelEpoch = this.epoch;
    }
    const label = this.personLabel;
    ctx.globalAlpha = 0.78;
    ctx.drawImage(label.canvas, px - label.w / 2, py + pr + 7, label.w, label.h);
    ctx.globalAlpha = 1;
  }

  private nodePoint(id: string, out: { x: number; y: number }): number {
    if (id === PERSON_NODE_ID) {
      out.x = this.px;
      out.y = this.py;
      return this.personSR + 3;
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
      const qx = p.curved ? mx + (this.px - mx) * 0.55 : mx;
      const qy = p.curved ? my + (this.py - my) * 0.55 : my;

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
            const tv = this.workers.get(p.toId) ?? this.satellites.get(p.toId);
            if (tv) tv.flash = Math.max(tv.flash, 0.9);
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

  /**
   * Event ripples: one monochrome hairline rides outward from the node that
   * changed, expanding fast at first and fading as it grows, then dies. It
   * follows its node each frame, so a ripple stays honest even while the
   * agent it belongs to is easing into a new slot or sinking away.
   */
  private drawRipples(ctx: CanvasRenderingContext2D, now: number): void {
    if (this.reduced) return;
    ctx.strokeStyle = PAPER_HEX;
    ctx.lineWidth = Math.max(0.8, 1 / this.bs);
    for (const r of this.ripples) {
      if (!r.active) continue;
      const f = (now - r.t0) / RIPPLE_DURATION_MS;
      if (f >= 1) {
        r.active = false;
        continue;
      }
      if (f < 0) continue;
      const v = this.workers.get(r.nodeId) ?? this.satellites.get(r.nodeId);
      if (!v || v.filteredOut || v.vis <= 0.03) {
        r.active = false;
        continue;
      }
      const e = easeOutCubic(f);
      const rad = v.r + 3 + e * RIPPLE_SPREAD_PX;
      ctx.globalAlpha = (1 - f) * 0.55 * v.vis;
      ctx.beginPath();
      ctx.arc(v.x, v.y, rad, 0, TAU);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  private drawStallRings(ctx: CanvasRenderingContext2D, now: number): void {
    const t = now / 1000;
    for (const v of this.workerOrder) {
      if (v.stall < 0.02 || v.filteredOut) continue;
      const { x, y, r } = v;
      // Pulsing heat: the rim breathes on a ~1.15 s cycle and two expanding
      // rings run half a cycle apart, so the alarm never sits still — it must
      // read from across the room. Still pure flat orange: no dither, no glow.
      const heat = this.reduced ? 0.5 : 0.5 + 0.5 * Math.sin((t / 1.15) * TAU + v.phase);
      ctx.globalAlpha = v.stall * v.vis * (0.78 + 0.22 * heat);
      ctx.strokeStyle = STALL_HEX;
      ctx.lineWidth = 2.2 + heat * 1.1;
      ctx.beginPath();
      ctx.arc(x, y, r + 5, 0, TAU);
      ctx.stroke();
      // Crisp expanding rings keep the alarm kinetic without bloom.
      if (this.reduced) {
        ctx.globalAlpha = v.stall * v.vis * 0.72;
        const s = r * 3.6;
        ctx.drawImage(this.sprites.ring(STALL_HEX, 128, 2), x - s / 2, y - s / 2, s, s);
      } else {
        for (const off of [0, 0.5]) {
          const f = (t * 0.72 + off) % 1;
          const s = r * (2.4 + f * 2.6);
          ctx.globalAlpha = v.stall * v.vis * (1 - f) * 0.55;
          ctx.drawImage(this.sprites.ring(STALL_HEX, 128, 2), x - s / 2, y - s / 2, s, s);
        }
      }
      // Hazard badge, top-left of the node.
      const bx = x - r * 0.78;
      const by = y - r * 0.78;
      const bk = Math.max(6, r * 0.42);
      ctx.globalAlpha = v.stall * v.vis;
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

  /* --------------------------------------------------------- attention */

  /** A check mark in dot grammar — the persistent "finished, not yet seen" tick. */
  private static readonly ATTENTION_TICK: readonly string[] = ['...#', '#.#.', '.#..'];

  /**
   * Per-node attention in the sanctioned vocabulary: mail breathes a muted
   * amber dotted ring (~1.5 s), failure keeps a steady dim-red ring, and a
   * fresh finish exhales one paper-white ring then leaves a small tick.
   * Stalled nodes are owned by drawStallRings — nothing here competes.
   */
  private drawAttentionMarks(ctx: CanvasRenderingContext2D, now: number): void {
    for (const v of this.workerOrder) {
      const sig = this.attention.get(v.id);
      // Stalls are owned by drawStallRings — skip them here.
      if (sig && sig.kind !== 'stalled') this.drawAttentionMark(ctx, sig, v.x, v.y, v.r, v.vis, now, v.phase);
    }
    for (const v of this.satelliteOrder) {
      const sig = this.attention.get(v.id);
      if (sig && sig.kind !== 'stalled') this.drawAttentionMark(ctx, sig, v.x, v.y, v.r, v.vis, now, v.phase);
    }
    ctx.globalAlpha = 1;
  }

  /**
   * One attention signal centred at (x,y) around a disc of radius r — shared
   * by member nodes and by the collapse chip that pools them.
   */
  private drawAttentionMark(
    ctx: CanvasRenderingContext2D,
    sig: AttentionSignal,
    x: number,
    y: number,
    r: number,
    alpha: number,
    now: number,
    phase = 0,
  ): void {
    if (alpha <= 0.02) return;
    const t = now / 1000;
    switch (sig.kind) {
      case 'stalled': {
        // Chips can pool attention even though stalled members never collapse:
        // the chip inherits the heat honestly — flat orange, smaller grammar.
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = STALL_HEX;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(x, y, r + 4, 0, TAU);
        ctx.stroke();
        if (!this.reduced) {
          const f = (t * 0.72) % 1;
          ctx.globalAlpha = alpha * (1 - f) * 0.5;
          const s = (r + 4) * (1.5 + f * 1.6);
          ctx.drawImage(this.sprites.ring(STALL_HEX, 128, 2), x - s / 2, y - s / 2, s, s);
        }
        break;
      }
      case 'mail': {
        // Muted amber, slow rhythmic pulse: the agent is paused on a human.
        const pulse = this.reduced ? 0.6 : 0.5 + 0.5 * Math.sin((t / 1.5) * TAU + phase);
        const batch = new DotBatch(this.bs);
        batch.arc(x, y, r + 4.5, 0, TAU, { spacing: 4.2, size: 1.9, closed: true });
        ctx.fillStyle = STATE_HEX.waiting;
        ctx.globalAlpha = alpha * (0.38 + 0.44 * pulse);
        batch.fill(ctx);
        break;
      }
      case 'failed': {
        // Failure is the sanctioned muted red — steady, no pulse; a failure
        // that stays is a fact, not a heartbeat.
        const batch = new DotBatch(this.bs);
        batch.arc(x, y, r + 4.5, 0, TAU, { spacing: 5.0, size: 1.6, closed: true });
        ctx.fillStyle = REMOVED_HEX;
        ctx.globalAlpha = alpha * 0.52;
        batch.fill(ctx);
        break;
      }
      case 'finished': {
        // One gentle white breath on the transition, then only the tick.
        const age = now - sig.sinceMs;
        if (age >= 0 && age < 1900 && !this.reduced) {
          const k = age / 1900;
          const batch = new DotBatch(this.bs);
          batch.arc(x, y, r + 3.5 + k * (r * 1.1 + 10), 0, TAU, { spacing: 4.6, size: 1.6, closed: true });
          ctx.fillStyle = PAPER_HEX;
          ctx.globalAlpha = alpha * (1 - k) * 0.55;
          batch.fill(ctx);
        }
        this.drawAttentionTick(ctx, x, y, r, alpha);
        break;
      }
    }
  }

  /** Small paper-white check at the node's upper-right edge until acknowledged. */
  private drawAttentionTick(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, alpha: number): void {
    const pattern = Wheel.ATTENTION_TICK;
    const unit = clamp(r * 0.17, 1.6, 2.8);
    const cols = pattern[0]!.length;
    const rows = pattern.length;
    const width = (cols - 1) * unit;
    const height = (rows - 1) * unit;
    const bx = x + r * 0.74;
    const by = y - r * 0.74;
    ctx.globalAlpha = alpha * 0.88;
    ctx.fillStyle = '#0e0f10';
    ctx.beginPath();
    ctx.roundRect(bx - width / 2 - unit, by - height / 2 - unit, width + unit * 2, height + unit * 2, 2);
    ctx.fill();
    const batch = new DotBatch(this.bs);
    for (let yy = 0; yy < rows; yy++) {
      const row = pattern[yy]!;
      for (let xx = 0; xx < cols; xx++) {
        if (row[xx] === '#') batch.dot(bx - width / 2 + xx * unit, by - height / 2 + yy * unit, unit * 0.78);
      }
    }
    ctx.fillStyle = PAPER_HEX;
    ctx.globalAlpha = alpha * 0.85;
    batch.fill(ctx);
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
    const g = this.rings.get(v.ringKey);
    const spacing = g ? (TAU * g.tr) / Math.max(1, g.members.length) : 120;
    const lw = clamp(spacing * 1.3, 100, 150);
    if (v.data.stall) {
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
    for (const v of this.workers.values()) if (v.vis > 0.05) this.pushRect(v.x - v.r - 2, v.y - v.r - 2, v.x + v.r + 2, v.y + v.r + 2);
    for (const v of this.satellites.values()) if (v.vis > 0.05) this.pushRect(v.x - v.r - 2, v.y - v.r - 2, v.x + v.r + 2, v.y + v.r + 2);
    const { px: pcx, py: pcy } = this;
    this.pushRect(pcx - this.personSR - 24, pcy - this.personSR - 16, pcx + this.personSR + 24, pcy + this.personSR + 30);
    // Ring-centre labels are owned territory: node labels route around them.
    // Chips are territory too — labels must not sit on the idle counter.
    for (const g of this.rings.values()) {
      if (g.vis <= 0.02) continue;
      const w = Math.max(g.nameSprite?.w ?? 0, g.countSprite?.w ?? 0);
      const h = (g.nameSprite?.h ?? 0) + (g.countSprite ? g.countSprite.h + 1 : 0);
      this.pushRect(g.sx - w / 2 - 4, g.sy - h / 2 - 4, g.sx + w / 2 + 4, g.sy + h / 2 + 4);
      if (g.chipVis > 0.3 && g.chipN > 0) {
        this.pushRect(g.chipX - g.chipR - 3, g.chipY - g.chipR - 3, g.chipX + g.chipR + 3, g.chipY + g.chipR + 14);
      }
    }
    if (this.insetL > 0) this.pushRect(-10, -10, this.insetL, this.cssH + 10);
    if (this.insetR > 0) this.pushRect(this.cssW - this.insetR, -10, this.cssW + 10, this.cssH + 10);

    for (const item of this.labelOrder) {
      const v = item.node;
      if (v) {
        v.labelPrio = 0;
        // Labels only exist where they are legible: mid zoom and deeper.
        if (v.vis < 0.3 || v.leaving || v.to === 'done' || this.gateLabel < 0.02) {
          v.labelPrio = -1;
          continue;
        }
        this.ensureNodeLabel(v);
        const a = v.label.a;
        if (!a) continue;
        const b = v.label.b;
        const w = Math.max(a.w, b?.w ?? 0);
        const h = a.h + (b ? b.h - 2 : 0);
        // A label lives on a ray through its ring's centre, so ownership reads
        // at a glance; outboard first, then the ring-interior side.
        const g = this.rings.get(v.ringKey);
        const radial = Math.atan2(v.y - (g?.sy ?? pcy), v.x - (g?.sx ?? pcx));
        const stalled = v.data.stall !== null;
        const gap = v.r + (stalled ? 12 : 6);
        const candidates = [0, -0.16, 0.16, -0.33, 0.33, -0.52, 0.52];
        const bases = [radial, radial + Math.PI];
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
        const bKey = this.branchRingKey(br);
        const bRing = bKey ? this.rings.get(bKey) : null;
        if (br.appear < 0.5 || !bRing) {
          br.want = 0;
          continue;
        }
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
        const lr = 15;
        const px = br.x + c * lr;
        const py = br.y + s * lr;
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
      const h = a.h + (b ? b.h - 2 : 0);
      // A hairline dotted leader ties the plate to its node — the same stream
      // grammar as packet routes, so the connection reads as instrument, not
      // annotation. Ownership survives collision-fanned placement.
      const lxC = v.lx + w / 2;
      const lyC = v.ly + h / 2;
      const ldx = v.x - lxC;
      const ldy = v.y - lyC;
      const ld = Math.hypot(ldx, ldy);
      const rdim = this.rings.get(v.ringKey) ? this.ringDim(this.rings.get(v.ringKey)!) : 1;
      if (ld > v.r + 3) {
        const ux = ldx / ld;
        const uy = ldy / ld;
        const edge = Math.min(w / 2 / Math.max(0.22, Math.abs(ux)), h / 2 / Math.max(0.22, Math.abs(uy)));
        const leader = new DotBatch(this.bs);
        leader.line(v.x - ux * (v.r + 1.5), v.y - uy * (v.r + 1.5), lxC + ux * edge, lyC + uy * edge, { spacing: 4.6, size: 1.3 });
        ctx.fillStyle = PAPER_HEX;
        ctx.globalAlpha = v.labelVis * v.vis * this.gateLabel * this.hostDim(v.data.hostId) * 0.44 * rdim;
        leader.fill(ctx);
      }
      ctx.globalAlpha = v.labelVis * v.vis * this.gateLabel * this.hostDim(v.data.hostId) * rdim;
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
