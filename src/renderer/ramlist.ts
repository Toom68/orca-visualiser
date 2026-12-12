import type { VizState } from '../shared/contract';
import { formatGb, modelLabel, taskLabel, truncate } from './format';

const GB = 1024 ** 3;

export interface RamAgentRow {
  id: string;
  /** Model name, plus a short task hint when present. */
  name: string;
  task: string | null;
  bytes: number | null;
  /** done/failed/unknown — parked or dead, rows show muted. */
  dead: boolean;
  state: string;
}

export interface RamAgentList {
  rows: RamAgentRow[];
  /** Agents with a real attribution this tick. */
  attributed: number;
  /** Peak attributed bytes, for the row meter scale. */
  peak: number;
}

/**
 * Per-agent RAM rows, sorted by attributed memory descending. Dead agents
 * settle to the bottom and unattributed agents read n/a — never a guess.
 */
export function agentRamRows(state: VizState, max = 14): RamAgentList {
  const rows: RamAgentRow[] = [];
  let peak = 0;
  let attributed = 0;
  for (const a of state.agents) {
    const dead = a.state === 'done' || a.state === 'failed' || a.state === 'unknown' || a.state === 'parked';
    const bytes = dead ? null : a.memoryBytes;
    if (bytes !== null) {
      attributed += 1;
      peak = Math.max(peak, bytes);
    }
    const task = taskLabel(a);
    // A remote agent's bytes were measured on another machine — the row names
    // that host so the same column never quietly mixes machines.
    const remote = a.hostId !== null && a.hostId !== 'local' ? a.host : null;
    rows.push({
      id: a.id,
      name: remote ? `${modelLabel(a)} · ${remote}` : modelLabel(a),
      task: task && task !== modelLabel(a) ? truncate(task, 26) : null,
      bytes,
      dead,
      state: a.state,
    });
  }
  rows.sort((x, y) => {
    if (x.dead !== y.dead) return x.dead ? 1 : -1;
    if ((x.bytes ?? -1) !== (y.bytes ?? -1)) return (y.bytes ?? -1) - (x.bytes ?? -1);
    return x.name.localeCompare(y.name);
  });
  return { rows: rows.slice(0, max), attributed, peak };
}

/** DOM list for the chart panel's agent column. Rows carry data-agent-id. */
export class RamAgentListView {
  onSelect: ((id: string) => void) | null = null;
  private selectedId: string | null = null;
  private lastKey = '';

  constructor(
    private root: HTMLElement,
    private list: HTMLElement,
    private note: HTMLElement,
  ) {
    list.addEventListener('click', (event) => {
      const row = (event.target as Element).closest<HTMLElement>('.ram-agent');
      if (row?.dataset.agentId) this.onSelect?.(row.dataset.agentId);
    });
  }

  setSelected(id: string | null): void {
    this.selectedId = id;
    for (const row of this.list.querySelectorAll<HTMLElement>('.ram-agent')) {
      row.dataset.selected = row.dataset.agentId === id ? '1' : '0';
    }
  }

  reset(): void {
    this.lastKey = '';
    this.selectedId = null;
    this.list.replaceChildren();
    this.note.textContent = '';
  }

  setState(state: VizState): void {
    const { rows, attributed, peak } = agentRamRows(state);
    const key = rows.map((r) => `${r.id}|${r.bytes}|${r.dead}|${r.name}|${r.task ?? ''}`).join('\n');
    if (key !== this.lastKey) {
      this.lastKey = key;
      const frag = document.createDocumentFragment();
      if (!rows.length) {
        const li = document.createElement('li');
        li.className = 'ram-agent ram-agent-empty';
        li.textContent = 'No agents in this run.';
        frag.append(li);
      }
      for (const r of rows) {
        frag.append(this.row(r, peak));
      }
      this.list.replaceChildren(frag);
      this.setSelected(this.selectedId);
    }
    this.note.textContent = rows.length && attributed === 0 ? 'per-agent attribution unavailable' : '';
  }

  private row(r: RamAgentRow, peak: number): HTMLElement {
    const li = document.createElement('li');
    li.className = 'ram-agent';
    li.dataset.agentId = r.id;
    li.dataset.dead = r.dead ? '1' : '0';
    li.dataset.selected = r.id === this.selectedId ? '1' : '0';
    li.title = `${r.name}${r.task ? ` — ${r.task}` : ''}${r.dead ? ` (${r.state})` : ''}${r.bytes !== null ? `, ${formatGb(r.bytes)}` : ''}${r.state === 'parked' ? ', 0.0 GB' : ''}`;

    const name = document.createElement('span');
    name.className = 'ram-agent-name';
    name.textContent = r.task ? `${r.name} · ${r.task}` : r.name;
    const value = document.createElement('span');
    value.className = 'ram-agent-value';
    value.textContent = r.state === 'parked' ? 'parked' : r.bytes === null ? 'n/a' : `${(r.bytes / GB).toFixed(1)}`;
    const meter = document.createElement('span');
    meter.className = 'ram-agent-meter';
    const fill = document.createElement('i');
    fill.style.transform = `scaleX(${(r.bytes !== null && peak > 0 ? r.bytes / peak : 0).toFixed(3)})`;
    meter.append(fill);
    li.append(name, value, meter);
    return li;
  }
}
