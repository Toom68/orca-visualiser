import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/martian-mono';
import './styles.css';
import { startApp } from './app';
import type { DataMode } from './shared/contract';

function resolveDataMode(): DataMode {
  const mode = new URLSearchParams(window.location.search).get('mode');

  if (mode === 'live' || mode === 'demo' || mode === 'stress') {
    return mode;
  }

  return '__TAURI_INTERNALS__' in window ? 'live' : 'demo';
}

const app = document.querySelector<HTMLDivElement>('#app');

if (!app) {
  throw new Error('Missing #app element');
}

startApp(app, resolveDataMode());
