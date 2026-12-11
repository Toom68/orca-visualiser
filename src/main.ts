import type { DataMode } from './shared/contract';
import './styles.css';

function resolveDataMode(): DataMode {
  const mode = new URLSearchParams(window.location.search).get('mode');

  if (mode === 'live' || mode === 'demo' || mode === 'stress') {
    return mode;
  }

  return '__TAURI_INTERNALS__' in window ? 'live' : 'demo';
}

const dataMode = resolveDataMode();
const app = document.querySelector<HTMLDivElement>('#app');

if (!app) {
  throw new Error('Missing #app element');
}

const title = document.createElement('h1');
title.textContent = 'Orca Visualiser';

const mode = document.createElement('p');
mode.className = 'mode';
mode.textContent = `Data mode: ${dataMode}`;

app.append(title, mode);
