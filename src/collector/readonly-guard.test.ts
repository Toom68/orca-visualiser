import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const FORBIDDEN_SUBCOMMANDS = [
  'check',
  'send',
  'reply',
  'ask',
  'worker-start',
  'worker-stop',
  'worker-abandon',
  'worker-release',
  'worker-keep-open',
  'task-create',
  'task-update',
  'run-create',
  'run-use',
  'dispatch',
  'deny',
  'gate-create',
  'gate-resolve',
  'reset',
  'pair',
];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const alternatives = FORBIDDEN_SUBCOMMANDS.map(escapeRegExp).join('|');
const commandPatterns = [
  new RegExp(`["'\`][^"'\`\\n]*\\borca\\s+orchestration\\s+(?:${alternatives})(?=[\\s"'\`])`, 'i'),
  new RegExp(`\\borchestration\\b[\\s\\S]{0,120}?["'\`](?:${alternatives})["'\`]`, 'i'),
  new RegExp(`\\[[\\s\\S]{0,200}?["'\`]orchestration["'\`][\\s\\S]{0,80}?["'\`](?:${alternatives})["'\`]`, 'i'),
];

export function containsForbiddenOrcaCommand(source: string): boolean {
  return commandPatterns.some((pattern) => pattern.test(source));
}

function containsForbiddenImport(source: string): boolean {
  return /import\s+(?:type\s+)?(?:[^'";]+\s+from\s+)?["'](?:@tauri-apps\/plugin-shell|node:child_process|child_process)["']/.test(source);
}

function filesUnder(root: string): string[] {
  try {
    return readdirSync(root).flatMap((entry) => {
      const path = join(root, entry);
      return statSync(path).isDirectory() ? filesUnder(path) : [path];
    });
  } catch {
    return [];
  }
}

/**
 * The instrument has exactly one gated write path: the agent-lifecycle
 * commands in src-tauri/src/bridge/lifecycle.rs (park / resume / notify,
 * allowlisted and re-validated in Rust). That file is exempt from the
 * command-pattern scan; every other source file must stay mutation-free.
 */
const WRITE_PATH_EXEMPTIONS = [/bridge[/\\]lifecycle\.rs$/];

describe('read-only guard', () => {
  it('matches quoted orchestration command arguments, not ordinary prose', () => {
    expect(containsForbiddenOrcaCommand('const command = "orca orchestration send --to term_x";')).toBe(true);
    expect(containsForbiddenOrcaCommand('const argv = ["orca", "orchestration", "reply", "--id", "msg_x"];')).toBe(true);
    expect(containsForbiddenOrcaCommand('const copy = "You can check progress while the orchestration runs";')).toBe(false);
    expect(containsForbiddenOrcaCommand('const label = "send replies and ask questions";')).toBe(false);
  });

  it('does not allow orchestration mutation commands or shell process imports in app source', () => {
    const testDir = dirname(fileURLToPath(import.meta.url));
    const roots = [resolve(testDir, '..'), resolve(testDir, '../../src-tauri/src')];
    const files = roots.flatMap((root) => filesUnder(root)).filter((file) => basename(file) !== 'readonly-guard.test.ts');
    const commandViolations: string[] = [];
    const importViolations: string[] = [];

    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      if (!WRITE_PATH_EXEMPTIONS.some((pattern) => pattern.test(file)) && containsForbiddenOrcaCommand(source)) {
        commandViolations.push(file);
      }
      if ((file.endsWith('.ts') || file.endsWith('.tsx')) && containsForbiddenImport(source)) {
        importViolations.push(file);
      }
    }

    expect(commandViolations, `mutation command references: ${commandViolations.join(', ')}`).toEqual([]);
    expect(importViolations, `shell imports: ${importViolations.join(', ')}`).toEqual([]);
  });
});
