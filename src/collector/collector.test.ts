import { describe, expect, it } from 'vitest';

import type { Bridge, DevinSessionRow, DevinUsageRow, DevinUsageTotal, MachineSettings, MachineStatus, SourceRequest, SourceResult, StreamMessage, VizState } from '../shared/contract';
import { machineStatusExample } from '../onboarding/machine-examples';
import { createCollector, type CollectorClock, type CollectorTimers } from './collector';

class ManualClock implements CollectorClock {
  nowMs = 0;

  now(): number {
    return this.nowMs;
  }
}

interface TimerJob {
  id: number;
  atMs: number;
  handler: () => void;
}

class ManualTimers implements CollectorTimers {
  private readonly clock: ManualClock;
  private readonly jobs = new Map<number, TimerJob>();
  private nextId = 1;

  constructor(clock: ManualClock) {
    this.clock = clock;
  }

  setTimeout(handler: () => void, timeoutMs: number): unknown {
    const id = this.nextId;
    this.nextId += 1;
    this.jobs.set(id, { id, atMs: this.clock.nowMs + timeoutMs, handler });
    return id;
  }

  clearTimeout(handle: unknown): void {
    if (typeof handle === 'number') {
      this.jobs.delete(handle);
    }
  }

  get count(): number {
    return this.jobs.size;
  }

  async advance(ms: number): Promise<void> {
    const target = this.clock.nowMs + ms;
    for (;;) {
      const job = [...this.jobs.values()].sort((left, right) => left.atMs - right.atMs || left.id - right.id)[0];
      if (!job || job.atMs > target) {
        break;
      }
      this.jobs.delete(job.id);
      this.clock.nowMs = job.atMs;
      job.handler();
      await flushMicrotasks();
    }
    this.clock.nowMs = target;
    await flushMicrotasks();
  }
}

async function flushMicrotasks(rounds = 80): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

function envelope(result: unknown): string {
  return JSON.stringify({ ok: true, result });
}

class TestBridge implements Bridge {
  readonly readRequests: SourceRequest[] = [];
  readonly usageSinceAfter: number[] = [];
  readonly totalsSessionIds: string[] = [];
  active = 0;
  maxActive = 0;
  failFirstAgents = false;
  gateEnabled = false;
  sessions: DevinSessionRow[] = [];
  maxRowId = 100;
  usageRows: DevinUsageRow[] = [];
  workerWorkspace = 'repo::C:/repo/work';
  agentEntries: Array<Record<string, unknown>> = [];
  gitStatsErrorFor: ((path: string) => boolean) | null = null;
  readonly vizStateWrites: VizState[] = [];
  writeVizStateSnapshot?: (state: VizState) => Promise<void>;
  private agentsCalls = 0;
  private readonly gateWaiters: Array<() => void> = [];
  private readonly holdWaiters = new Map<string, Array<() => void>>();
  private readonly heldSources = new Set<string>();

  constructor(private readonly clock: ManualClock) {}

  enableVizStateWrites(): void {
    this.writeVizStateSnapshot = (state) => {
      this.vizStateWrites.push(state);
      return Promise.resolve();
    };
  }

  agentsCallCount(): number {
    return this.agentsCalls;
  }

  releaseGate(): void {
    this.gateEnabled = false;
    for (const release of this.gateWaiters.splice(0)) {
      release();
    }
  }

  hold(source: string): void {
    this.heldSources.add(source);
  }

  releaseSource(source: string): void {
    this.heldSources.delete(source);
    for (const release of this.holdWaiters.get(source) ?? []) {
      release();
    }
    this.holdWaiters.delete(source);
  }

  private async waitIfNeeded(source: string): Promise<void> {
    if (this.gateEnabled) {
      await new Promise<void>((resolve) => this.gateWaiters.push(resolve));
    }
    if (this.heldSources.has(source)) {
      await new Promise<void>((resolve) => {
        const waiters = this.holdWaiters.get(source) ?? [];
        waiters.push(resolve);
        this.holdWaiters.set(source, waiters);
      });
    }
  }

  private async tracked<T>(source: string, operation: () => T | Promise<T>): Promise<T> {
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      await this.waitIfNeeded(source);
      return await operation();
    } finally {
      this.active -= 1;
    }
  }

  private result(stdout: string): SourceResult {
    return { ok: true, stdout, error: null, exitCode: 0, latencyMs: 1, atMs: this.clock.now() };
  }

  readSource(req: SourceRequest): Promise<SourceResult> {
    this.readRequests.push(req);
    return this.tracked(req.source, () => {
      if (req.source === 'agents') {
        this.agentsCalls += 1;
        if (this.failFirstAgents && this.agentsCalls === 1) {
          throw new Error('agents exploded');
        }
      }
      switch (req.source) {
        case 'agents':
          return this.result(envelope({ agents: this.agentEntries, truncated: false }));
        case 'runs':
          return this.result(envelope({ runs: [{ id: 'run_000000000001', objective: 'test run' }] }));
        case 'workers':
          return this.result(envelope({
            workers: [{
              dispatchId: 'ctx_000000000001',
              taskId: 'task_000000000001',
              state: 'working',
              liveness: 'verified',
              terminal: 'term_00000000-0000-4000-8000-000000000001',
              terminalState: 'running',
              workspace: this.workerWorkspace,
              host: 'local',
              attention: [],
            }],
            runId: req.runId,
          }));
        case 'tasks':
          return this.result(envelope({ tasks: [], runId: req.runId }));
        case 'inbox':
          return this.result(envelope({ messages: [], runId: req.runId }));
        case 'workerShow':
          return this.result(envelope({
            dispatchId: req.dispatchId,
            taskId: 'task_000000000001',
            runId: 'run_000000000001',
            followUpOf: null,
            state: 'working',
            stage: 'working',
            liveness: 'verified',
            terminal: 'term_00000000-0000-4000-8000-000000000001',
            terminalState: 'running',
            workspace: this.workerWorkspace,
            attention: [],
            waitingOnHuman: 'no',
          }));
        case 'terminals':
          return this.result(envelope({ terminals: [] }));
        case 'environments':
          return this.result(envelope({ environments: [] }));
        case 'dispatchShow':
          return this.result(envelope({
            dispatch: {
              id: 'ctx_000000000001',
              task_id: req.taskId,
              run_id: 'run_000000000001',
              status: 'running',
              creator_handle: 'peer:peerconv_test',
              depth: 1,
            },
          }));
        case 'memory':
          return this.result(envelope({
            host: { totalMemory: 1000, freeMemory: 400, availableMemory: 400, usedMemory: 600, memoryUsagePercent: 60 },
            app: { memory: 100, cpu: 1 },
            worktrees: [],
            collectedAt: this.clock.now(),
          }));
        case 'terminalRead':
          return this.result(envelope({
            terminal: {
              handle: req.terminal,
              status: 'running',
              tail: ['$ orca agent start', 'Reading the brief…'],
              truncated: false,
              limited: false,
              oldestCursor: '0',
              nextCursor: '2',
              latestCursor: '2',
              returnedLineCount: 2,
              source: 'stream',
            },
          }));
        case 'devinModels':
          return this.result('  swe-2-1-max                     SWE-2.1 Max  [262144 context, Free]\n');
        case 'gitStats':
          if (this.gitStatsErrorFor && req.source === 'gitStats' && this.gitStatsErrorFor(req.worktreePath)) {
            return { ok: false, stdout: '', error: 'invalid request', exitCode: null, latencyMs: 1, atMs: this.clock.now() };
          }
          return this.result(JSON.stringify({ branch: 'main', mergeBase: 'base', shortstatCommitted: '', shortstatWorking: '', commitCount: 0, log: '' }));
      }
    });
  }

  devinMaxRowId(): Promise<number> {
    return this.tracked('devinMaxRowId', () => this.maxRowId);
  }

  devinSessions(_sinceSec: number): Promise<DevinSessionRow[]> {
    return this.tracked('devinSessions', () => this.sessions);
  }

  devinUsageTotals(sessionId: string, _upToRowId: number): Promise<DevinUsageTotal[]> {
    this.totalsSessionIds.push(sessionId);
    return this.tracked('devinUsageTotals', () => []);
  }

  devinUsageSince(afterRowId: number, limit: number): Promise<DevinUsageRow[]> {
    this.usageSinceAfter.push(afterRowId);
    return this.tracked('devinUsageSince', () => this.usageRows.filter((row) => row.rowId > afterRowId).slice(0, limit));
  }

  devinDialogueSince(): Promise<[]> {
    return this.tracked('devinDialogueSince', () => []);
  }

  devinDefaultModel(): Promise<string | null> {
    return this.tracked('devinDefaultModel', () => 'swe-2-1-max');
  }

  machineStatus(_force = false): Promise<MachineStatus> {
    return Promise.resolve(machineStatusExample('healthy'));
  }

  machineSettings(): Promise<MachineSettings> {
    return Promise.resolve({});
  }

  saveMachineSettings(_settings: MachineSettings): Promise<MachineStatus> {
    return Promise.resolve(machineStatusExample('healthy'));
  }
}

function harness(options: { vizStateWrites?: boolean } = {}) {
  const clock = new ManualClock();
  const timers = new ManualTimers(clock);
  const bridge = new TestBridge(clock);
  if (options.vizStateWrites) {
    bridge.enableVizStateWrites();
  }
  const messages: StreamMessage[] = [];
  const collector = createCollector({ bridge, mode: 'live', clock, timers, random: () => 0 });
  return { clock, timers, bridge, messages, collector, start: () => collector.start((message) => messages.push(message)) };
}

describe('collector polling', () => {
  it('emits hello and staggers source starts instead of firing every source together', async () => {
    const { timers, bridge, messages, start } = harness();
    start();
    expect(messages[0]?.kind).toBe('hello');
    await timers.advance(0);
    const immediateSources = bridge.readRequests.map((request) => request.source);
    expect(immediateSources).toContain('runs');
    expect(immediateSources).toContain('agents');
    expect(immediateSources).toContain('devinModels');
    expect(immediateSources).not.toContain('workers');
    await timers.advance(1_000);
    const sources = new Set(bridge.readRequests.map((request) => request.source));
    expect(sources.has('workers')).toBe(true);
    expect(sources.has('memory')).toBe(true);
  });

  it('keeps at most two bridge calls in flight', async () => {
    const { timers, bridge, start, collector } = harness();
    bridge.gateEnabled = true;
    start();
    await timers.advance(0);
    expect(bridge.active).toBe(2);
    expect(bridge.maxActive).toBeLessThanOrEqual(2);
    bridge.releaseGate();
    await timers.advance(2_000);
    expect(bridge.maxActive).toBeLessThanOrEqual(2);
    collector.stop();
  });

  it('does not start a second overlapping poll for a source whose first call is still open', async () => {
    const { timers, bridge, start, collector } = harness();
    bridge.hold('workers');
    start();
    await timers.advance(10_000);
    const workerCalls = bridge.readRequests.filter((request) => request.source === 'workers');
    expect(workerCalls).toHaveLength(1);
    bridge.releaseSource('workers');
    await timers.advance(3_000);
    expect(bridge.readRequests.filter((request) => request.source === 'workers').length).toBeGreaterThan(1);
    collector.stop();
  });

  it('backs off exponentially after a source failure', async () => {
    const { timers, bridge, start, collector } = harness();
    bridge.failFirstAgents = true;
    start();
    await timers.advance(0);
    expect(bridge.agentsCallCount()).toBe(1);
    await timers.advance(2_500);
    expect(bridge.agentsCallCount()).toBe(1);
    await timers.advance(2_500);
    expect(bridge.agentsCallCount()).toBe(2);
    collector.stop();
  });

  it('advances the Devin usage cursor through full incremental pages', async () => {
    const { timers, bridge, start, collector } = harness();
    bridge.sessions = [{
      id: 'session-1',
      workingDirectory: 'C:/repo/work',
      model: 'swe-2-1-max',
      title: 'worker',
      createdAtSec: 0,
      lastActivityAtSec: 1,
      firstUserDispatchIds: ['ctx_000000000001'],
    }];
    bridge.usageRows = Array.from({ length: 550 }, (_, index) => ({
      rowId: index + 101,
      sessionId: 'session-1',
      createdAtSec: index,
      model: 'swe-2-1-max',
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      toolNames: ['exec'],
    }));
    start();
    await timers.advance(1_700);
    expect(bridge.usageSinceAfter[0]).toBe(100);
    expect(bridge.usageSinceAfter).toContain(600);
    expect(bridge.totalsSessionIds).toContain('session-1');
    collector.stop();
  });

  it('invokes the host vizstate writer with assembled snapshots when available', async () => {
    const { timers, bridge, start, collector } = harness({ vizStateWrites: true });
    start();
    await timers.advance(1_000);
    expect(bridge.vizStateWrites.length).toBeGreaterThan(0);
    expect(bridge.vizStateWrites[0]).toMatchObject({ version: 1, mode: 'live' });
    collector.stop();
  });

  it('stop clears every pending timer', async () => {
    const { timers, start, collector } = harness();
    start();
    await timers.advance(1_000);
    expect(timers.count).toBeGreaterThan(0);
    collector.stop();
    expect(timers.count).toBe(0);
  });
});

describe('git worktree paths', () => {
  function gitPaths(bridge: TestBridge): string[] {
    return bridge.readRequests
      .filter((request) => request.source === 'gitStats')
      .map((request) => (request.source === 'gitStats' ? request.worktreePath : ''));
  }

  function lastSnapshot(messages: StreamMessage[]) {
    return [...messages].reverse().find((message) => message.kind === 'snapshot');
  }

  it('strips nested folder-context encoding from workspace paths before polling git', async () => {
    const { timers, bridge, start, collector } = harness();
    bridge.workerWorkspace = 'c56db91a-aedc-43fc-a7d0-aecba5e9804c::C:\\Users\\tomy\\Downloads\\hell-bass::workspace:e4518a25-1468-4f4e-88ee-2809e812aeb7';
    start();
    await timers.advance(2_000);
    const paths = gitPaths(bridge);
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expect(path).not.toContain('::');
      expect(path).toBe('C:\\Users\\tomy\\Downloads\\hell-bass');
    }
    collector.stop();
  });

  it('treats one failing worktree as n/a instead of failing the whole git source', async () => {
    const { timers, bridge, messages, start, collector } = harness();
    bridge.agentEntries = [{
      agent: 'devin',
      state: 'done',
      hostId: 'local',
      worktreeId: 'uuid::C:/dead/path',
    }];
    bridge.gitStatsErrorFor = (path) => path.includes('dead');
    start();
    await timers.advance(2_000);
    const paths = gitPaths(bridge);
    expect(paths).toContain('C:/repo/work');
    expect(paths).toContain('C:/dead/path');
    const snapshot = lastSnapshot(messages);
    expect(snapshot?.kind).toBe('snapshot');
    if (snapshot?.kind === 'snapshot') {
      expect(snapshot.state.sources.git.ok).toBe(true);
    }
    collector.stop();
  });

  it('fails the git source only when every worktree path fails', async () => {
    const { timers, bridge, messages, start, collector } = harness();
    bridge.gitStatsErrorFor = () => true;
    start();
    await timers.advance(2_000);
    const snapshot = lastSnapshot(messages);
    if (snapshot?.kind === 'snapshot') {
      expect(snapshot.state.sources.git.ok).toBe(false);
    }
    collector.stop();
  });
});

describe('partial provisioning degradation', () => {
  it('does not poll git or Devin when the machine probe marks them unavailable', async () => {
    const clock = new ManualClock();
    const timers = new ManualTimers(clock);
    const bridge = new TestBridge(clock);
    const messages: StreamMessage[] = [];
    const collector = createCollector({
      bridge,
      mode: 'live',
      clock,
      timers,
      random: () => 0,
      capabilities: { git: false, devin: false },
    });
    collector.start((message) => messages.push(message));
    await timers.advance(6_000);
    expect(bridge.readRequests.some((request) => request.source === 'gitStats')).toBe(false);
    expect(bridge.readRequests.some((request) => request.source === 'devinModels')).toBe(false);
    expect(bridge.usageSinceAfter).toEqual([]);
    const snapshot = [...messages].reverse().find((message) => message.kind === 'snapshot');
    if (snapshot?.kind === 'snapshot') {
      expect(snapshot.state.sources.git.ok).toBe(true);
      expect(snapshot.state.sources.git.lastError).toContain('n/a');
      expect(snapshot.state.sources.devin.ok).toBe(true);
      expect(snapshot.state.sources.devin.lastError).toContain('n/a');
    }
    collector.stop();
  });
});
