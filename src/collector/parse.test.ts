import { describe, expect, it } from 'vitest';

import agentsFixture from '../../fixtures/orca-agent-list.json';
import inboxFixture from '../../fixtures/orca-inbox.json';
import memoryFixture from '../../fixtures/orca-diagnostics-memory.json';
import runsFixture from '../../fixtures/orca-run-list.json';
import tasksFixture from '../../fixtures/orca-task-list.json';
import workersFixture from '../../fixtures/orca-worker-list.json';
import {
  ParseError,
  parseAgentsSource,
  parseGitStatsSource,
  parseInboxSource,
  parseMemorySource,
  parseRunsSource,
  parseTasksSource,
  parseWorkersSource,
} from './parse';

describe('parse', () => {
  it('parses every Orca fixture', () => {
    expect(parseAgentsSource(agentsFixture).length).toBeGreaterThan(0);
    expect(parseRunsSource(runsFixture)[0]?.id).toBe('run_91248c7282ea');
    expect(parseWorkersSource(workersFixture)).toHaveLength(8);
    expect(parseTasksSource(tasksFixture)).toHaveLength(8);
    expect(parseInboxSource(inboxFixture)[0]?.id).toBe('msg_4636e972f695');
    expect(parseMemorySource(memoryFixture).host.totalMemory).toBe(17077026816);
  });

  it('parses fixture JSON text as well as objects', () => {
    expect(parseWorkersSource(JSON.stringify(workersFixture))).toHaveLength(8);
  });

  it('turns an error envelope into ParseError with the Orca error code', () => {
    const input = JSON.stringify({ ok: false, error: { code: 'runtime_unavailable', message: 'runtime busy' } });
    expect(() => parseAgentsSource(input)).toThrowError(ParseError);
    try {
      parseAgentsSource(input);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ParseError);
      expect((error as ParseError).code).toBe('runtime_unavailable');
    }
  });

  it('turns garbage input into ParseError', () => {
    expect(() => parseRunsSource('not json')).toThrowError(ParseError);
    expect(() => parseInboxSource('{"ok":true')).toThrowError(ParseError);
  });

  it('parses plain git stats JSON', () => {
    const parsed = parseGitStatsSource(JSON.stringify({
      branch: 'main',
      mergeBase: 'abc',
      shortstatCommitted: '2 files changed, 10 insertions(+), 3 deletions(-)',
      shortstatWorking: '1 file changed, 4 insertions(+)',
      commitCount: 2,
      log: 'hash\x1fsubject\x1f123',
    }));
    expect(parsed.branch).toBe('main');
    expect(parsed.commitCount).toBe(2);
  });
});
