import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/martian-mono';
import '@fontsource/silkscreen/700.css';
import './styles.css';
import { startApp } from './app';
import { createOnboarding } from './onboarding';
import { evaluateProvisioning } from './onboarding/provisioning';
import { machineStatusExample } from './onboarding/machine-examples';
import { createTauriBridge } from './collector/bridge-tauri';
import type { CollectorCapabilities, DataMode, MachineStatus } from './shared/contract';

function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

function resolveMode(): DataMode {
  const mode = new URLSearchParams(window.location.search).get('mode');
  if (mode === 'live' || mode === 'demo' || mode === 'stress') return mode;
  return inTauri() ? 'live' : 'demo';
}

function enterDemoMode(): void {
  const url = new URL(window.location.href);
  url.searchParams.set('mode', 'demo');
  window.location.assign(url.toString());
}

async function start(): Promise<void> {
  const app = document.querySelector<HTMLDivElement>('#app');
  if (!app) throw new Error('Missing #app element');

  const mode = resolveMode();
  const previewSetup = new URLSearchParams(window.location.search).get('setup');
  if (previewSetup === 'no-orca' || previewSetup === 'partial') {
    const preview = createOnboarding({
      demoMode: enterDemoMode,
      recheck: () => undefined,
      saveSettings: () => Promise.resolve(machineStatusExample(previewSetup)),
    });
    if (previewSetup === 'partial') startApp(app, 'demo');
    document.body.append(preview.element);
    preview.show(machineStatusExample(previewSetup));
    return;
  }
  if (!inTauri() || mode !== 'live') {
    startApp(app, mode);
    return;
  }

  const bridge = createTauriBridge();
  let booted = false;
  let capabilities: CollectorCapabilities = {};
  let lastStatus: MachineStatus | null = null;
  const startLive = (): void => {
    if (booted) return;
    booted = true;
    startApp(app, 'live', capabilities, () => lastStatus);
  };

  const onboarding = createOnboarding({
    demoMode: enterDemoMode,
    recheck: () => {
      void refresh(true);
    },
    continueAnyway: startLive,
    saveSettings: async (settings) => {
      const status = await bridge.saveMachineSettings(settings);
      handleStatus(status);
      return status;
    },
  });
  document.body.append(onboarding.element);
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('.machine-settings-button') || !lastStatus) return;
    onboarding.show(lastStatus);
    onboarding.showSettings();
  });

  function handleStatus(status: MachineStatus): void {
    lastStatus = status;
    const provisioning = evaluateProvisioning(status);
    if (provisioning.blocking) {
      onboarding.show(status);
      return;
    }
    capabilities = provisioning.expectations;
    startLive();
    if (provisioning.phase === 'degraded') onboarding.show(status);
    else onboarding.hide();
  }

  async function refresh(force: boolean): Promise<void> {
    try {
      handleStatus(await bridge.machineStatus(force));
    } catch (error) {
      console.error('machine status probe failed', error);
      startLive();
    }
  }

  void refresh(true);
}

void start();
