import type { AgentNode, ShellUpdate } from '../shared/contract';
import type { LifecycleView, TalkbackView } from '../lifecycle';
import { dotMatrixTextSprite } from './dither';
import { agentName, modelLabel, taskLabel, truncate } from './format';
import type { VizState } from '../shared/contract';

const MAX_RENDERED = 260;

const NOTIFY_TEXT: Record<string, string> = {
  pending: 'notifying orchestrator…',
  sent: 'orchestrator notified',
  failed: 'orchestrator not notified',
  skipped: 'no orchestrator to notify',
};

/**
 * Live shell for the selected agent. A <pre> of scrollback lines — the shell
 * itself is still read-only and renders only what the source read. Below it
 * sits the instrument's gated write surface: park / resume / dismiss and the
 * hidden-ghosts toggle, each a fixed lifecycle op (never free-form input).
 */
export class ShellPanel {
  onAction: ((kind: string) => void) | null = null;
  /**
   * Talk-back sends reported outward; the app resolves true when the send
   * landed (the input then clears). 'nudge' sends the canned status check.
   */
  onTalk: ((kind: 'message' | 'nudge', text: string) => Promise<boolean>) | null = null;
  private following = true;
  private lastKey = '';
  private actPark: HTMLButtonElement;
  private actResume: HTMLButtonElement;
  private actDismiss: HTMLButtonElement;
  private actGhosts: HTMLButtonElement;
  private actNote: HTMLElement;
  private talkRow: HTMLElement;
  private talkPrompt: HTMLElement;
  private talkInput: HTMLInputElement;
  private talkNudge: HTMLButtonElement;
  private talkNote: HTMLElement;

  constructor(
    private root: HTMLElement,
    private title: HTMLElement,
    private status: HTMLElement,
    private tail: HTMLElement,
    private actions: HTMLElement,
  ) {
    tail.addEventListener('scroll', () => {
      this.following = tail.scrollTop + tail.clientHeight >= tail.scrollHeight - 6;
    });
    this.actPark = actions.querySelector<HTMLButtonElement>('[data-lc="park"]')!;
    this.actResume = actions.querySelector<HTMLButtonElement>('[data-lc="resume"]')!;
    this.actDismiss = actions.querySelector<HTMLButtonElement>('[data-lc="dismiss"]')!;
    this.actGhosts = actions.querySelector<HTMLButtonElement>('[data-lc="toggleGhosts"]')!;
    this.actNote = actions.querySelector<HTMLElement>('.shell-act-note')!;
    actions.addEventListener('click', (event) => {
      const btn = (event.target as Element).closest<HTMLElement>('[data-lc]');
      if (btn && !(btn as HTMLButtonElement).disabled) this.onAction?.(btn.dataset.lc!);
    });

    this.talkRow = root.querySelector<HTMLElement>('.shell-talk')!;
    this.talkPrompt = this.talkRow.querySelector<HTMLElement>('.shell-talk-prompt')!;
    this.talkInput = this.talkRow.querySelector<HTMLInputElement>('.shell-talk-input')!;
    this.talkNudge = this.talkRow.querySelector<HTMLButtonElement>('[data-tb="nudge"]')!;
    this.talkNote = this.talkRow.querySelector<HTMLElement>('.shell-talk-note')!;
    const paintPrompt = (): void => {
      this.talkPrompt.replaceChildren(dotMatrixTextSprite('>', '#808078', 1));
    };
    paintPrompt();
    void document.fonts?.ready.then(paintPrompt);
    this.talkInput.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        // Escape blurs only — it must not fall through to the global deselect.
        event.stopPropagation();
        this.talkInput.blur();
        return;
      }
      if (event.key !== 'Enter' || this.talkInput.disabled) return;
      const text = this.talkInput.value.trim();
      if (text) void this.fire('message', text);
    });
    this.talkNudge.addEventListener('click', () => {
      if (!this.talkNudge.disabled) void this.fire('nudge', '');
    });
  }

  private async fire(kind: 'message' | 'nudge', text: string): Promise<void> {
    if (!this.onTalk) return;
    const sent = await this.onTalk(kind, text);
    if (sent) this.talkInput.value = '';
  }

  /** Reflect what the selected agent allows: park, resume, dismiss, ghost toggle. */
  setLifecycle(view: LifecycleView): void {
    this.actions.hidden = !view.enabled;
    if (!view.enabled) return;
    const busy = view.busy;
    this.actPark.hidden = view.phase !== 'live';
    this.actPark.disabled = busy || !view.canPark;
    this.actPark.title = view.parkReason ?? 'park this agent: close its terminal, keep it as a ghost';
    this.actResume.hidden = view.phase !== 'parked';
    this.actResume.disabled = busy || !view.canResume;
    this.actResume.title = view.resumeReason ?? 'resume this agent in a new terminal';
    this.actDismiss.hidden = view.phase !== 'parked';
    this.actDismiss.disabled = busy || !view.canDismiss;
    this.actDismiss.title = 'hide this ghost from the ring (view only — reversible)';

    let note = '';
    if (view.error) note = view.error;
    else if (view.phase === 'parked' && view.notify) {
      note = NOTIFY_TEXT[view.notify] ?? '';
      if (view.notify === 'failed' && view.notifyError) note = `${note}: ${truncate(view.notifyError, 60)}`;
    }
    this.actNote.textContent = note;
    this.actNote.title = view.notifyError ?? '';

    this.actGhosts.hidden = view.hiddenCount === 0;
    this.actGhosts.disabled = false;
    this.actGhosts.textContent = view.showHidden ? `hide ${view.hiddenCount} dismissed` : `show ${view.hiddenCount} dismissed`;
  }

  /**
   * The talk-back line: a dot-matrix prompt, a mono input, one nudge button.
   * Never fakes a send — when the node has no channel (or the mode has no
   * live data) it stays visible but disabled with the reason spelled out.
   */
  setTalkback(view: TalkbackView): void {
    this.talkRow.hidden = !view.visible;
    if (!view.visible) return;
    const disabled = view.disabledReason !== null || view.sending;
    this.talkInput.disabled = disabled;
    this.talkNudge.disabled = disabled;
    this.talkInput.placeholder = view.disabledReason ? 'no channel' : 'message the agent…';
    this.talkInput.title = view.disabledReason ?? (view.target ? `Enter sends to ${view.target}` : '');
    this.talkNudge.title = view.disabledReason ?? 'ask the agent for a one-line status';

    let note = '';
    if (view.sending) note = 'sending…';
    else if (view.lastResult === 'sent') note = `sent → ${view.target ?? 'the agent'}`;
    else if (view.lastResult === 'failed') note = `failed — ${truncate(view.lastError ?? 'send failed', 60)}`;
    else if (view.disabledReason) note = view.disabledReason;
    else if (view.target) note = view.target;
    this.talkNote.textContent = note;
    this.talkNote.title = view.lastError ?? view.disabledReason ?? '';
  }

  /** Show the panel for `node`; clears until the first shell update lands. */
  setAgent(node: AgentNode | null, state: VizState | null): void {
    this.lastKey = '';
    // A typed line belongs to the agent it was typed for — never carry it
    // across a selection change where it might reach the wrong address.
    this.talkInput.value = '';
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
    this.talkInput.value = '';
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
