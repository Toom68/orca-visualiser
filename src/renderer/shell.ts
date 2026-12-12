import type { AgentNode, ShellUpdate } from '../shared/contract';
import { agentName, modelLabel, taskLabel, truncate } from './format';
import type { VizState } from '../shared/contract';

const MAX_RENDERED = 260;

/**
 * Read-only live shell for the selected agent. A <pre> of scrollback lines —
 * nothing here can type into the terminal; it only renders what the source
 * read. Auto-follows while pinned to the bottom.
 */
export class ShellPanel {
  private following = true;
  private lastKey = '';

  constructor(
    private root: HTMLElement,
    private title: HTMLElement,
    private status: HTMLElement,
    private tail: HTMLElement,
  ) {
    tail.addEventListener('scroll', () => {
      this.following = tail.scrollTop + tail.clientHeight >= tail.scrollHeight - 6;
    });
  }

  /** Show the panel for `node`; clears until the first shell update lands. */
  setAgent(node: AgentNode | null, state: VizState | null): void {
    this.lastKey = '';
    if (!node) {
      this.title.textContent = 'shell';
      this.status.textContent = 'no terminal';
      this.status.dataset.kind = 'none';
      this.tail.textContent = 'this agent has no terminal to tail';
      this.following = true;
      return;
    }
    const name = agentName(state, node.id) || modelLabel(node);
    const task = taskLabel(node);
    this.title.textContent = task && !name.includes(task) ? `${name} · ${truncate(task, 30)}` : name;
    this.status.textContent = 'reading…';
    this.status.dataset.kind = 'unknown';
    this.tail.textContent = '';
    this.following = true;
  }

  hide(): void {
    this.lastKey = '';
    this.title.textContent = 'shell';
    this.status.textContent = 'no selection';
    this.status.dataset.kind = 'none';
    this.tail.textContent = 'click an agent on the wheel — or a row in the RAM list — to tail its terminal';
  }

  update(shell: ShellUpdate): void {
    const statusText: Record<string, string> = {
      running: shell.terminal ?? 'running',
      exited: 'exited',
      unknown: 'unknown',
      none: 'no terminal',
      error: 'unreadable',
    };
    this.status.textContent = statusText[shell.status] ?? shell.status;
    this.status.dataset.kind = shell.status;

    const lines = shell.lines.slice(-MAX_RENDERED);
    if (shell.truncated) lines.unshift('… older output cut by the read budget');
    if (!lines.length && shell.detail) lines.push(shell.detail);
    else if (shell.detail && shell.status !== 'running') lines.push(`── ${shell.detail} ──`);
    if (!lines.length) lines.push('no output yet');

    const key = `${shell.status}|${lines.length}|${lines[lines.length - 1] ?? ''}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.tail.textContent = lines.join('\n');
    if (this.following) this.tail.scrollTop = this.tail.scrollHeight;
  }
}
