import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTRACT_VERSION, type ShellUpdate, type StreamMessage, type VizEvent, type VizState } from '../shared/contract';
import { createStressSource } from './stress-source';

const collect = (opts: Parameters<typeof createStressSource>[0], ms: number) => {
  const source = createStressSource(opts);
  const snapshots: VizState[] = [];
  const events: VizEvent[] = [];
  let hello = 0;
  source.start((msg: StreamMessage) => {
    if (msg.kind === 'snapshot') snapshots.push(msg.state);
    else if (msg.kind === 'events') events.push(...msg.events);
    else hello++;
  });
  vi.advanceTimersByTime(ms);
  source.stop();
  return { source, snapshots, events, hello };
};

describe('stress source', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-11T12:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports the stress mode and the contract version', () => {
    const { source, snapshots, hello } = collect({ seed: 7 }, 1000);
    expect(source.mode).toBe('stress');
    expect(hello).toBe(1);
    expect(snapshots.length).toBeGreaterThan(1);
    for (const s of snapshots) {
      expect(s.version).toBe(CONTRACT_VERSION);
      expect(s.mode).toBe('stress');
    }
  });

  it('produces the requested number of workers and branches with varied models', () => {
    const { snapshots } = collect({ agents: 15, branches: 24, seed: 3 }, 500);
    const s = snapshots[snapshots.length - 1]!;
    const workers = s.agents.filter((a) => a.role === 'worker');
    expect(workers).toHaveLength(15);
    expect(s.agents.some((a) => a.role === 'agent')).toBe(true);
    expect(s.branches).toHaveLength(24);
    expect(new Set(workers.map((w) => w.model)).size).toBeGreaterThan(3);
    expect(s.branches.some((b) => b.linesAdded === null)).toBe(true);
    expect(s.coordinator?.role).toBe('coordinator');
    expect(s.runs.length).toBeGreaterThan(1);
  });

  it('keeps at least one stall alive and emits all event kinds over time', () => {
    const { snapshots, events } = collect({ seed: 11 }, 20000);
    expect(snapshots.every((s) => s.agents.some((a) => a.stall !== null))).toBe(true);
    const types = new Set(events.map((e) => e.type));
    for (const t of ['message_sent', 'tool_call', 'commit', 'state_changed', 'stall_detected'] as const) expect(types.has(t)).toBe(true);
    const seqs = events.map((e) => e.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    const rate = events.filter((e) => e.type === 'message_sent').length / 20;
    expect(rate).toBeGreaterThan(1.5);
    expect(rate).toBeLessThan(6);
  });

  it('moves the RAM series forward and records markers', () => {
    const { snapshots } = collect({ seed: 5 }, 10000);
    const first = snapshots[0]!;
    const last = snapshots[snapshots.length - 1]!;
    expect(last.ramSeries.length).toBeGreaterThan(100);
    expect(last.ramSeries[last.ramSeries.length - 1]!.atMs).toBeGreaterThan(first.ramSeries[first.ramSeries.length - 1]!.atMs);
    expect(last.markers.length).toBeGreaterThan(0);
  });

  it('is deterministic for a seed and switches runs when pinned', () => {
    const a = collect({ seed: 42 }, 1000).snapshots[0]!;
    const b = collect({ seed: 42 }, 1000).snapshots[0]!;
    expect(a.agents.map((x) => x.currentTaskTitle)).toEqual(b.agents.map((x) => x.currentTaskTitle));

    const source = createStressSource({ seed: 42 });
    let latest: VizState | null = null;
    source.start((msg) => {
      if (msg.kind === 'snapshot') latest = msg.state;
    });
    const firstRun = (latest as VizState | null)?.run?.id;
    source.setPinnedRun('run_stress_b2');
    expect((latest as VizState | null)?.run?.id).toBe('run_stress_b2');
    expect(firstRun).not.toBe('run_stress_b2');
    source.stop();
  });

  it('flags failing sources only when asked', () => {
    const ok = collect({ seed: 1 }, 500).snapshots[0]!;
    expect(Object.values(ok.sources).every((s) => s.ok)).toBe(true);
    const bad = collect({ seed: 1, failSources: ['git'] }, 500).snapshots[0]!;
    expect(bad.sources.git.ok).toBe(false);
    expect(bad.sources.agents.ok).toBe(true);
  });

  it('emits live shell updates for the selected worker only', () => {
    const source = createStressSource({ seed: 5, agents: 4 });
    const shells: ShellUpdate[] = [];
    let workerId = '';
    source.start((msg: StreamMessage) => {
      if (msg.kind === 'snapshot') workerId = msg.state.agents.find((a) => a.role === 'worker')!.id;
      if (msg.kind === 'shell') shells.push(msg.shell);
    });
    vi.advanceTimersByTime(3000);
    source.setSelectedAgent!(workerId);
    vi.advanceTimersByTime(4000);
    source.stop();
    expect(workerId).not.toBe('');
    expect(shells.length).toBeGreaterThan(0);
    expect(shells.every((s) => s.agentId === workerId)).toBe(true);
    expect(shells[shells.length - 1]!.lines.length).toBeGreaterThan(0);
    expect(shells[shells.length - 1]!.status).toBe('running');
  });

  it('puts a second host on the wheel: remote satellites carry host identity and honest degradation', () => {
    const { snapshots } = collect({ seed: 5 }, 2000);
    const s = snapshots[snapshots.length - 1]!;
    expect(s.hosts.map((h) => h.id)).toEqual(['local', 'env-downstairs', 'env-attic']);

    const local = s.hosts[0]!;
    expect(local.local).toBe(true);
    expect(local.state).toBe('live');
    expect(local.ram).not.toBeNull();

    const attic = s.hosts[2]!;
    expect(attic.state).toBe('unreachable');
    expect(attic.ram).toBeNull();
    expect(attic.series).toEqual([]);

    const remote = s.agents.filter((a) => a.hostId === 'env-downstairs');
    expect(remote.length).toBe(3);
    for (const node of remote) {
      expect(node.host).toBe('downstairs');
      expect(node.role).toBe('agent');
      // Remote memory is a real reading; spend/tokens stay n/a — never local guesses.
      expect(node.memoryBytes).not.toBeNull();
      expect(node.spendUsd).toBeNull();
      expect(node.tokens).toBeNull();
    }
  });

  it('cycles the remote host between live and stale while keeping its RAM lane honest', () => {
    const { snapshots } = collect({ seed: 5 }, 150_000);
    const states = snapshots.map((s) => s.hosts.find((h) => h.id === 'env-downstairs')!.state);
    expect(states).toContain('live');
    expect(states).toContain('stale');

    const stale = snapshots.find((s) => s.hosts[1]!.state === 'stale')!;
    const host = stale.hosts[1]!;
    // Last-known readings stay co-visible but are marked — never faked live.
    expect(host.detail).toBe('host unreachable');
    expect(host.lastOkMs).not.toBeNull();
    expect(host.lastOkMs!).toBeLessThan(stale.generatedAtMs);
  });

  it('reports no terminal honestly for satellites and unknown ids', () => {
    const source = createStressSource({ seed: 5, agents: 4 });
    const shells: ShellUpdate[] = [];
    let satId = '';
    source.start((msg: StreamMessage) => {
      if (msg.kind === 'snapshot') satId = msg.state.agents.find((a) => a.role === 'agent')!.id;
      if (msg.kind === 'shell') shells.push(msg.shell);
    });
    vi.advanceTimersByTime(1000);
    source.setSelectedAgent!(satId);
    source.setSelectedAgent!('worker_does_not_exist');
    vi.advanceTimersByTime(250);
    source.stop();
    const sat = shells.find((s) => s.agentId === satId);
    expect(sat?.status).toBe('none');
    const missing = shells.find((s) => s.agentId === 'worker_does_not_exist');
    expect(missing?.status).toBe('none');
  });
});
