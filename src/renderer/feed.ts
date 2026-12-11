import type { VizEvent, VizState } from '../shared/contract';
import { agentName, formatClock } from './format';

const BUFFER = 80;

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
    const next = Math.max(3, Math.floor(this.clip.clientHeight / Math.max(1, rowH)));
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
    for (const ev of visible) {
      const row = this.row(ev);
      frag.prepend(row);
    }
    this.list.prepend(frag);
    while (this.list.childElementCount > this.capacity) this.list.lastElementChild?.remove();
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
    text.textContent = ev.text.replaceAll(' · ', ': ').replaceAll('·', '—');
    li.append(top, text);
    return li;
  }
}
