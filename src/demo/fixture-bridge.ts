import type { Bridge, DevinDialogueRow, DevinSessionRow, DevinUsageRow, DevinUsageTotal, MachineSettings, MachineStatus, SourceRequest, SourceResult } from '../shared/contract';
import { machineStatusExample } from '../onboarding/machine-examples';
import type { CollectorClock } from '../collector/collector';
import {
  DEMO_ENVIRONMENT,
  DEMO_LOOP_MS,
  DEMO_MODELS_TEXT,
  DEMO_RUN,
  agentsAt,
  devinSessionsAt,
  dispatchShowAt,
  gitStatsAt,
  memoryAt,
  messagesAt,
  remoteMemoryAt,
  remoteTerminalsAt,
  scenarioTime,
  tasksAt,
  terminalReadAt,
  terminalsAt,
  usageRowsAt,
  workerShowAt,
  workersAt,
} from './scenario';

export interface FixtureBridgeOptions {
  clock?: CollectorClock;
  startMs?: number;
  loopMs?: number;
  latencyMs?: number;
}

function envelope(result: unknown): string {
  return JSON.stringify({ ok: true, result });
}

export class FixtureBridge implements Bridge {
  private readonly clock: CollectorClock;
  private readonly startMs: number;
  private readonly loopMs: number;
  private readonly latencyMs: number;

  constructor(options: FixtureBridgeOptions = {}) {
    this.clock = options.clock ?? { now: () => Date.now() };
    this.startMs = options.startMs ?? this.clock.now();
    this.loopMs = options.loopMs ?? DEMO_LOOP_MS;
    this.latencyMs = options.latencyMs ?? 4;
  }

  private time() {
    return scenarioTime(this.clock.now(), this.startMs, this.loopMs);
  }

  private result(stdout: string, latencyMs = this.latencyMs): SourceResult {
    return {
      ok: true,
      stdout,
      error: null,
      exitCode: 0,
      latencyMs,
      atMs: this.clock.now(),
    };
  }

  async readSource(req: SourceRequest): Promise<SourceResult> {
    const time = this.time();
    const nowMs = this.clock.now();
    switch (req.source) {
      case 'agents':
        return this.result(envelope({ agents: agentsAt(time.loopMs, nowMs), truncated: false }));
      case 'runs':
        return this.result(envelope({ runs: [{ id: DEMO_RUN.id, objective: DEMO_RUN.objective }], nextCursor: null }));
      case 'workers':
        return this.result(envelope({ workers: workersAt(time.loopMs), runId: req.runId }));
      case 'tasks':
        return this.result(envelope({ tasks: tasksAt(time.loopMs), runId: req.runId }));
      case 'inbox':
        return this.result(envelope({ messages: messagesAt(time.loopMs).slice(0, req.limit), runId: req.runId }));
      case 'workerShow': {
        const show = workerShowAt(req.dispatchId, time.loopMs);
        if (!show) {
          return {
            ok: false,
            stdout: '',
            error: 'dispatch not active in the demo script',
            exitCode: 1,
            latencyMs: this.latencyMs,
            atMs: nowMs,
          };
        }
        return this.result(envelope(show));
      }
      case 'terminalRead': {
        const read = terminalReadAt(req.terminal, req.cursor ?? null, req.limit ?? 160, time.loopMs);
        if (!read) {
          return {
            ok: false,
            stdout: '',
            error: 'terminal not active in the demo script',
            exitCode: 1,
            latencyMs: this.latencyMs,
            atMs: nowMs,
          };
        }
        return this.result(envelope({ terminal: read }));
      }
      case 'terminals':
        return this.result(
          envelope({
            terminals: req.environment && req.environment !== 'local' ? remoteTerminalsAt(time.loopMs, nowMs) : terminalsAt(time.loopMs, nowMs),
          }),
        );
      case 'environments':
        return this.result(envelope({ environments: [DEMO_ENVIRONMENT] }));
      case 'dispatchShow': {
        const show = dispatchShowAt(req.taskId, time.loopMs);
        if (!show) {
          return {
            ok: false,
            stdout: '',
            error: 'dispatch not active in the demo script',
            exitCode: 1,
            latencyMs: this.latencyMs,
            atMs: nowMs,
          };
        }
        return this.result(envelope({ dispatch: show }));
      }
      case 'memory':
        return this.result(envelope(req.environment && req.environment !== 'local' ? remoteMemoryAt(time.loopMs, nowMs) : memoryAt(time.loopMs, nowMs)), 12);
      case 'devinModels':
        return this.result(DEMO_MODELS_TEXT);
      case 'gitStats':
        return this.result(JSON.stringify(gitStatsAt(req.worktreePath, time.loopMs, nowMs)));
    }
  }

  async devinMaxRowId(): Promise<number> {
    const rows = usageRowsAt(this.time());
    return rows[rows.length - 1]?.rowId ?? 0;
  }

  async devinSessions(_sinceSec: number): Promise<DevinSessionRow[]> {
    const time = this.time();
    return devinSessionsAt(time.loopMs, this.clock.now());
  }

  async devinUsageTotals(sessionId: string, upToRowId: number): Promise<DevinUsageTotal[]> {
    const rows = usageRowsAt(this.time()).filter((row) => row.sessionId === sessionId && row.rowId <= upToRowId);
    const byModel = new Map<string, DevinUsageTotal>();
    for (const row of rows) {
      const model = row.model ?? 'unknown';
      const total = byModel.get(model) ?? {
        sessionId,
        model,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        messages: 0,
        maxRowId: 0,
      };
      total.input += row.input;
      total.output += row.output;
      total.cacheRead += row.cacheRead;
      total.cacheWrite += row.cacheWrite;
      total.messages += 1;
      total.maxRowId = Math.max(total.maxRowId, row.rowId);
      byModel.set(model, total);
    }
    return [...byModel.values()];
  }

  async devinUsageSince(afterRowId: number, limit: number): Promise<DevinUsageRow[]> {
    return usageRowsAt(this.time()).filter((row) => row.rowId > afterRowId).slice(0, limit);
  }

  async devinDialogueSince(): Promise<DevinDialogueRow[]> {
    return [];
  }

  async devinDefaultModel(): Promise<string | null> {
    return 'swe-2-1-max';
  }

  async machineStatus(_force = false): Promise<MachineStatus> {
    return machineStatusExample('healthy');
  }

  async machineSettings(): Promise<MachineSettings> {
    return {};
  }

  async saveMachineSettings(_settings: MachineSettings): Promise<MachineStatus> {
    return machineStatusExample('healthy');
  }

  /** The demo has no real OS to ask — idle is honestly unavailable. */
  async systemIdle(): Promise<number | null> {
    return null;
  }
}

export function createFixtureBridge(options: FixtureBridgeOptions = {}): FixtureBridge {
  return new FixtureBridge(options);
}
