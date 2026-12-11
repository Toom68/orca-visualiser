import { describe, expect, it } from 'vitest';

import { redact } from './redact';

describe('redact', () => {
  it('redacts token and key shapes', () => {
    const examples = [
      'ghp_abcdefghijklmnopqrstuvwxyz123456',
      'gho_abcdefghijklmnopqrstuvwxyz123456',
      'ghu_abcdefghijklmnopqrstuvwxyz123456',
      'ghs_abcdefghijklmnopqrstuvwxyz123456',
      'ghr_abcdefghijklmnopqrstuvwxyz123456',
      'github_pat_11ABCDEFGHIJ_abcdefghijklmnopqrstuvwxyz1234567890',
      'sk-abcdefghijklmnopqrstuvwxyz123456',
      'sk-ant-abcdefghijklmnopqrstuvwxyz123456',
      'sk-proj-abcdefghijklmnopqrstuvwxyz123456',
      'xoxb-123456789012-abcdefghijklmnopqrst',
      'xoxa-123456789012-abcdefghijklmnopqrst',
      'xoxp-123456789012-abcdefghijklmnopqrst',
      'xoxr-123456789012-abcdefghijklmnopqrst',
      'xoxs-123456789012-abcdefghijklmnopqrst',
      'AKIA1234567890ABCDEF',
      'Bearer abcdefghijklmnopqrstuvwxyz1234567890',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTYifQ.signaturepart',
      'orca://pair?code=abcdef123456&host=downstairs',
      '0123456789abcdef0123456789abcdef',
      'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
    ];

    for (const secret of examples) {
      expect(redact(`before ${secret} after`), `expected ${secret} to be redacted`).toBe('before [redacted] after');
    }
  });

  it('redacts base64url runs of at least 40 chars with letters and digits', () => {
    const secret = 'ab12cd34ef56gh78ij90kl12mn34op48qrstuvxy12';
    expect(secret.length).toBeGreaterThanOrEqual(40);
    expect(redact(secret)).toBe('[redacted]');
    expect(redact(`${secret}==`)).toBe('[redacted]');
  });

  it('leaves paths, UUIDs, Orca ids, branch names, short hashes and prose intact', () => {
    const safeValues = [
      'C:\\Users\\tomy\\orca\\workspaces\\orca-visualiser\\ov-collector\\src\\collector\\redact.ts',
      'C:/Users/tomy/orca/workspaces/orca-visualiser/ov-collector/src/collector/redact.ts',
      '/home/ubuntu/orca/workspaces/orca-visualiser/ov-collector/src/collector/redact.ts',
      '17f9bec3-1a9d-49a0-86e0-8d0d15598f25',
      'run_91248c7282ea',
      'ctx_31248a8f6ccb',
      'task_9937a5c94257',
      'msg_4636e972f695',
      'feature/orca-visualiser-collector',
      'bugfix/windows-terminal-layout-2',
      'feature-long-running-collector-task-2026',
      `/tmp/${'z1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8z9y0'}/file.txt`,
      '8af65e3',
      'normal prose with spaces and punctuation, version 1.2.3',
    ];

    for (const safe of safeValues) {
      expect(redact(safe), `expected ${safe} to remain unchanged`).toBe(safe);
    }
  });

  it('redacts secrets inside larger text fields', () => {
    expect(redact('failed with Bearer abcdef1234567890abcdef\nnext line')).toBe('failed with [redacted]\nnext line');
  });
});
