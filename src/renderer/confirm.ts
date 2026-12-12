export interface ConfirmOptions {
  title: string;
  body: string;
  actionLabel: string;
  onDone(confirmed: boolean): void;
}

/**
 * Deliberate confirm step for write actions. Keyboard-accessible: real
 * buttons, Escape cancels, and focus lands on Cancel so the destructive
 * choice is never the default. One dialog at a time.
 */
export function confirmAction(opts: ConfirmOptions): void {
  const backdrop = document.createElement('div');
  backdrop.className = 'confirm-backdrop';
  const dialog = document.createElement('div');
  dialog.className = 'confirm';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-label', opts.title);

  const title = document.createElement('h2');
  title.className = 'confirm-title';
  title.textContent = opts.title;
  const body = document.createElement('p');
  body.className = 'confirm-body';
  body.textContent = opts.body;
  const row = document.createElement('div');
  row.className = 'confirm-row';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'confirm-btn';
  cancel.textContent = 'cancel';
  const action = document.createElement('button');
  action.type = 'button';
  action.className = 'confirm-btn confirm-btn-act';
  action.textContent = opts.actionLabel;
  row.append(cancel, action);
  dialog.append(title, body, row);
  backdrop.append(dialog);
  document.body.append(backdrop);

  const finish = (confirmed: boolean): void => {
    window.removeEventListener('keydown', onKey, true);
    backdrop.remove();
    opts.onDone(confirmed);
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
    }
  };
  window.addEventListener('keydown', onKey, true);
  cancel.addEventListener('click', () => finish(false));
  action.addEventListener('click', () => finish(true));
  backdrop.addEventListener('pointerdown', (event) => {
    if (event.target === backdrop) finish(false);
  });
  cancel.focus();
}
