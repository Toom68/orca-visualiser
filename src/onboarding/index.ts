import type { MachineSettings, MachineStatus } from '../shared/contract';
import { drawOnboardingDither } from '../renderer/dither';
import { evaluateProvisioning, type ProvisioningState } from './provisioning';

export interface OnboardingCallbacks {
  demoMode(): void;
  recheck(): void;
  continueAnyway?(): void;
  saveSettings(settings: MachineSettings): Promise<MachineStatus>;
}

export interface OnboardingController {
  readonly element: HTMLElement;
  show(status: MachineStatus): void;
  showSettings(error?: string): void;
  hide(): void;
}

function row(label: string, value: string, state: 'ok' | 'missing' | 'warn'): HTMLElement {
  const el = document.createElement('div');
  el.className = `setup-row setup-row--${state}`;
  const name = document.createElement('span');
  name.className = 'setup-row-label';
  name.textContent = label;
  const detail = document.createElement('span');
  detail.className = 'setup-row-value';
  detail.textContent = value;
  el.append(name, detail);
  return el;
}

function probeState(value: 'ok' | 'missing' | 'unusable' | 'below-minimum'): 'ok' | 'missing' | 'warn' {
  if (value === 'ok') return 'ok';
  if (value === 'missing') return 'missing';
  return 'warn';
}

function clear(el: HTMLElement): void {
  while (el.firstChild) el.firstChild.remove();
}

export function createOnboarding(callbacks: OnboardingCallbacks): OnboardingController {
  const overlay = document.createElement('div');
  overlay.className = 'onboarding-overlay';
  overlay.hidden = true;

  const panel = document.createElement('section');
  panel.className = 'setup-panel';
  panel.setAttribute('aria-label', 'Orca machine setup');

  const art = document.createElement('canvas');
  art.className = 'setup-dither';
  art.setAttribute('aria-hidden', 'true');

  const eyebrow = document.createElement('p');
  eyebrow.className = 'setup-eyebrow';
  eyebrow.textContent = 'ORCA VISUALISER · LOCAL SETUP';

  const title = document.createElement('h1');
  const summary = document.createElement('p');
  summary.className = 'setup-summary';

  const rows = document.createElement('div');
  rows.className = 'setup-rows';

  const lookedBox = document.createElement('details');
  lookedBox.className = 'setup-looked';
  const lookedSummary = document.createElement('summary');
  lookedSummary.textContent = 'Where the app looked';
  const lookedList = document.createElement('pre');
  lookedBox.append(lookedSummary, lookedList);

  const actions = document.createElement('div');
  actions.className = 'setup-actions';
  const demoButton = document.createElement('button');
  demoButton.className = 'setup-primary';
  demoButton.textContent = 'Open demo mode';
  demoButton.addEventListener('click', callbacks.demoMode);
  const install = document.createElement('a');
  install.className = 'setup-secondary';
  install.href = 'https://orca.dev/download';
  install.target = '_blank';
  install.rel = 'noreferrer';
  install.textContent = 'Install Orca';
  const recheck = document.createElement('button');
  recheck.className = 'setup-secondary';
  recheck.textContent = 'Re-check this machine';
  recheck.addEventListener('click', callbacks.recheck);
  const settingsButton = document.createElement('button');
  settingsButton.className = 'setup-secondary';
  settingsButton.textContent = 'Point to Orca';
  settingsButton.addEventListener('click', () => controller.showSettings());
  const continueButton = document.createElement('button');
  continueButton.className = 'setup-secondary';
  continueButton.textContent = 'Keep watching healthy sources';
  continueButton.addEventListener('click', () => {
    callbacks.continueAnyway?.();
    controller.hide();
  });
  actions.append(demoButton, install, recheck, settingsButton, continueButton);

  const settings = document.createElement('form');
  settings.className = 'setup-settings';
  settings.hidden = true;
  const settingsTitle = document.createElement('h2');
  settingsTitle.textContent = 'Machine settings';
  const orcaLabel = document.createElement('label');
  orcaLabel.textContent = 'Orca binary';
  const orcaInput = document.createElement('input');
  orcaInput.name = 'orcaBinary';
  orcaInput.placeholder = 'Automatic discovery';
  orcaInput.spellcheck = false;
  orcaLabel.append(orcaInput);
  const dataLabel = document.createElement('label');
  dataLabel.textContent = 'Devin data directory';
  const dataInput = document.createElement('input');
  dataInput.name = 'devinDataDir';
  dataInput.placeholder = 'Automatic discovery';
  dataInput.spellcheck = false;
  dataLabel.append(dataInput);
  const settingsHint = document.createElement('p');
  settingsHint.className = 'setup-settings-hint';
  settingsHint.textContent = 'Paths are executed only as exact argv arrays. They are never concatenated into a shell command.';
  const settingsError = document.createElement('p');
  settingsError.className = 'setup-settings-error';
  settingsError.hidden = true;
  const settingsActions = document.createElement('div');
  settingsActions.className = 'setup-actions';
  const save = document.createElement('button');
  save.className = 'setup-primary';
  save.type = 'submit';
  save.textContent = 'Validate and save';
  const clearButton = document.createElement('button');
  clearButton.className = 'setup-secondary';
  clearButton.type = 'button';
  clearButton.textContent = 'Use automatic discovery';
  settingsActions.append(save, clearButton);
  settings.append(settingsTitle, orcaLabel, dataLabel, settingsHint, settingsError, settingsActions);

  async function submit(values: MachineSettings): Promise<void> {
    settingsError.hidden = true;
    save.disabled = true;
    save.textContent = 'Validating…';
    try {
      const status = await callbacks.saveSettings(values);
      settings.hidden = true;
      controller.show(status);
    } catch (error) {
      settingsError.textContent = error instanceof Error ? error.message : String(error);
      settingsError.hidden = false;
    } finally {
      save.disabled = false;
      save.textContent = 'Validate and save';
    }
  }

  settings.addEventListener('submit', (event) => {
    event.preventDefault();
    void submit({ orcaBinary: orcaInput.value, devinDataDir: dataInput.value });
  });
  clearButton.addEventListener('click', () => {
    orcaInput.value = '';
    dataInput.value = '';
    void submit({ orcaBinary: null, devinDataDir: null });
  });

  panel.append(art, eyebrow, title, summary, rows, lookedBox, actions, settings);
  overlay.append(panel);

  const controller: OnboardingController = {
    element: overlay,
    show(status: MachineStatus): void {
      const state: ProvisioningState = evaluateProvisioning(status);
      drawOnboardingDither(art);
      overlay.hidden = false;
      overlay.classList.toggle('onboarding-overlay--notice', !state.blocking);
      title.textContent = state.blocking ? 'Start here, calmly.' : state.phase === 'ready' ? 'Machine settings.' : 'Some local sources are n/a.';
      summary.textContent = state.blocking
        ? 'Orca Visualiser can watch this machine once Orca is available. Nothing has failed; the app simply has not found its local data source yet.'
        : state.phase === 'ready' ? 'This machine is ready. Change discovery overrides only when Orca or Devin lives somewhere non-standard.' : state.summary;
      clear(rows);
      rows.append(
        row('Orca CLI', status.orca.version ? `v${status.orca.version}` : (status.orca.error ?? 'missing'), probeState(status.orca.state)),
        row('git', status.git.version ? `v${status.git.version}` : 'n/a', probeState(status.git.state)),
        row('Devin database', status.devinDb.readable ? 'readable' : 'n/a', status.devinDb.readable ? 'ok' : 'missing'),
      );
      for (const issue of state.issues) {
        rows.append(row('degraded', issue, 'warn'));
      }
      lookedList.textContent = status.orca.looked
        .map((entry) => `${entry.kind}: ${entry.path} — ${entry.outcome}`)
        .concat(status.devinDb.looked.map((entry) => `sessions.db: ${entry.path} — ${entry.outcome}`))
        .join('\n');
      continueButton.hidden = state.blocking;
      install.hidden = !state.blocking;
      settings.hidden = true;
      orcaInput.value = status.settings.orcaBinary ?? '';
      dataInput.value = status.settings.devinDataDir ?? '';
    },
    showSettings(error?: string): void {
      settings.hidden = false;
      if (error) {
        settingsError.textContent = error;
        settingsError.hidden = false;
      }
      orcaInput.focus();
    },
    hide(): void {
      overlay.hidden = true;
    },
  };
  return controller;
}
