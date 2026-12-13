import { dotMatrixTextSprite } from './dither';
import { awayDuration, type DigestLine } from '../away/journal';

export interface DigestCardOptions {
  /** A named agent in a line was clicked — select it and fly the camera there. */
  onNavigate(agentId: string): void;
}

/**
 * The return digest card — centred low over the arena, in the instrument's
 * material language: dot-matrix header, dithered top edge, flat monochrome
 * chrome. Not a log: each agent name is a door that flies the camera to the
 * node. Dismissed with Esc, a click away, or the × glyph; it never reappears
 * for the same away window.
 */
export class DigestCard {
  private el: HTMLElement | null = null;

  constructor(
    private host: HTMLElement,
    private opts: DigestCardOptions,
  ) {}

  get visible(): boolean {
    return this.el !== null;
  }

  show(lines: DigestLine[], awayMs: number): void {
    if (this.el) this.dismiss();
    const el = document.createElement('div');
    el.className = 'digest';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', `While you were away — ${awayDuration(awayMs).toLowerCase()}`);

    const head = document.createElement('div');
    head.className = 'digest-head';
    const title = document.createElement('span');
    title.className = 'digest-title';
    title.replaceChildren(dotMatrixTextSprite(`WHILE YOU WERE AWAY — ${awayDuration(awayMs)}`, '#e6e4df', 1));
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'digest-x';
    close.textContent = '×';
    close.title = 'dismiss';
    close.setAttribute('aria-label', 'Dismiss the return digest');
    close.addEventListener('click', () => this.dismiss());
    head.append(title, close);

    const list = document.createElement('ul');
    list.className = 'digest-list';
    for (const line of lines) list.append(this.row(line));

    el.append(head, list);
    this.host.append(el);
    this.el = el;
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('pointerdown', this.onPointerDown, true);
  }

  dismiss(): void {
    if (!this.el) return;
    this.el.remove();
    this.el = null;
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('pointerdown', this.onPointerDown, true);
  }

  destroy(): void {
    this.dismiss();
  }

  private row(line: DigestLine): HTMLLIElement {
    const li = document.createElement('li');
    li.className = 'digest-line';
    li.dataset.tone = line.tone;
    const phrase = document.createElement('span');
    phrase.className = 'digest-phrase';
    phrase.textContent = line.phrase;
    li.append(phrase);
    if (line.names.length) {
      const names = document.createElement('span');
      names.className = 'digest-names';
      line.names.forEach((n, i) => {
        if (i > 0) names.append(', ');
        if (n.agentId) {
          const door = document.createElement('button');
          door.type = 'button';
          door.className = 'digest-name';
          door.dataset.agent = n.agentId;
          door.textContent = n.label;
          door.title = 'select and fly to this agent';
          door.addEventListener('click', () => this.opts.onNavigate(n.agentId!));
          names.append(door);
        } else {
          names.append(n.label);
        }
      });
      if (line.detail) names.append(` ${line.detail}`);
      li.append(names);
    } else if (line.detail) {
      const detail = document.createElement('span');
      detail.className = 'digest-detail';
      detail.textContent = line.detail;
      li.append(detail);
    }
    return li;
  }

  /** Capture-phase Esc wins over the app's deselect binding. */
  private onKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.dismiss();
  };

  private onPointerDown = (event: PointerEvent): void => {
    if (this.el && event.target instanceof Node && !this.el.contains(event.target)) this.dismiss();
  };
}
