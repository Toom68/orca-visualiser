import type { VizEvent, VizState } from '../shared/contract';
import { agentName, formatClock } from './format';

const BUFFER = 80;
const MAX_ANIMATED_PER_BATCH = 8;
const EASE_OUT = 'cubic-bezier(0.16, 1, 0.3, 1)';
// `?still=1` skips cosmetic entry effects for deterministic capture/QA frames.
const STILL = typeof location !== 'undefined' && new URLSearchParams(location.search).has('still');

/** `$ tail -f orca.log`: newest on top, DOM capped to the visible lines. */
export class Feed {
  private buffer: VizEvent[] = [];
  private total = 0;
  private capacity = 8;
  private state: VizState | null = null;
  private seen = new Set<string>();

  constructor(
    private clip: HTMLElement,
    private list: HTMLElement,
    private count: HTMLElement,
    private reduced: () => boolean,
  ) {}

  setState(state: VizState): void {
    this.state = state;
  }

  reset(): void {
    this.buffer = [];
    this.total = 0;
    this.seen.clear();
    this.list.replaceChildren();
    this.count.textContent = '0 lines';
  }

  /** Recompute how many rows fit. Call on layout changes. */
  measure(): void {
    const probe = this.row({ id: 'probe', seq: 0, atMs: 0, type: 'state_changed', tag: 'STATE', agentId: null, targetId: null, text: 'probe' });
    probe.style.visibility = 'hidden';
    this.list.append(probe);
    const rowH = probe.offsetHeight || 40;
    probe.remove();
    const next = Math.max(3, Math.ceil(this.clip.clientHeight / Math.max(1, rowH)) + 1);
    if (next !== this.capacity) {
      this.capacity = next;
      this.rerender();
    }
  }

  push(events: VizEvent[]): void {
    const fresh: VizEvent[] = [];
    for (const ev of events) {
      if (this.seen.has(ev.id)) continue;
      this.seen.add(ev.id);
      fresh.push(ev);
    }
    if (this.seen.size > 2000) {
      this.seen = new Set(this.buffer.map((e) => e.id));
      for (const ev of fresh) this.seen.add(ev.id);
    }
    if (!fresh.length) return;
    fresh.sort((a, b) => a.atMs - b.atMs || a.seq - b.seq);
    this.total += fresh.length;
    this.count.textContent = `${this.total} line${this.total === 1 ? '' : 's'}`;
    for (const ev of fresh) this.buffer.unshift(ev);
    if (this.buffer.length > BUFFER) this.buffer.length = BUFFER;

    const visible = fresh.slice(-this.capacity);
    const frag = document.createDocumentFragment();
    const rows: HTMLLIElement[] = [];
    for (const ev of visible) {
      const row = this.row(ev);
      rows.unshift(row);
      frag.prepend(row);
    }
    this.list.prepend(frag);
    while (this.list.childElementCount > this.capacity) this.list.lastElementChild?.remove();

    const animated = rows.slice(0, MAX_ANIMATED_PER_BATCH);
    const first = this.list.firstElementChild as HTMLElement | null;
    if (!first) return;
    // Entry effects are cosmetic: when the compositor is throttled (occluded window,
    // background tab) WAAPI playback can freeze at time zero, so never leave visibility
    // depending on it — force every animation to its end state once it should be done.
    const settle = (a: Animation, ms: number): void => {
      setTimeout(() => {
        try {
          a.finish();
        } catch {
          /* already finished or cancelled */
        }
      }, ms + 120);
    };
    if (STILL) return;
    if (this.reduced()) {
      for (const row of animated) settle(row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out' }), 200);
      return;
    }
    // The list jumps down by the height of the new rows; slide it there instead. Additive
    // animations keep overlapping bursts smooth.
    const shift = Math.min(animated.length, this.capacity) * first.offsetHeight;
    settle(this.list.animate([{ transform: `translateY(${-shift}px)` }, { transform: 'translateY(0)' }], { duration: 520, easing: EASE_OUT, composite: 'add' }), 520);
    for (const row of animated) {
      settle(row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 420, easing: 'ease-out' }), 420);
      const hot = getComputedStyle(row).getPropertyValue('--c');
      const glowMs = row.dataset.tag === 'STALL' ? 3200 : 1100;
      settle(
        row.animate(
          [{ backgroundColor: `color-mix(in srgb, ${hot} ${row.dataset.tag === 'STALL' ? 45 : 22}%, transparent)` }, { backgroundColor: 'transparent' }],
          { duration: glowMs, easing: 'ease-out' },
        ),
        glowMs,
      );
    }
  }

  private rerender(): void {
    const frag = document.createDocumentFragment();
    for (const ev of this.buffer.slice(0, this.capacity)) frag.append(this.row(ev));
    this.list.replaceChildren(frag);
  }

  private row(ev: VizEvent): HTMLLIElement {
    const li = document.createElement('li');
    li.className = 'row';
    li.dataset.tag = ev.tag;
    const top = document.createElement('div');
    top.className = 'row-top';
    const time = document.createElement('time');
    time.className = 'row-time';
    time.textContent = formatClock(ev.atMs);
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = ev.tag;
    const who = document.createElement('span');
    who.className = 'row-who';
    const from = agentName(this.state, ev.agentId);
    const to = ev.targetId ? agentName(this.state, ev.targetId) : '';
    who.textContent = to ? `${from || 'n/a'} \u203a ${to}` : from;
    top.append(time, tag, who);
    const text = document.createElement('div');
    text.className = 'row-text';
    text.textContent = ev.text;
    li.append(top, text);
    return li;
  }
}
