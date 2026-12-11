import type { Stall } from '../shared/contract';

export const STALL_AFTER_MS = 60_000;

export interface WorkerStallObservation {
  key: string;
  state: string | null;
  stage: string | null;
  liveness: string | null;
  settled: boolean;
  agentState: string | null;
  hasUnhandledMail: boolean;
  nowMs: number;
}

export interface StallObservationRecord {
  startingSinceMs: number | null;
  unverifiableMailSinceMs: number | null;
  mailSinceMs: number | null;
}

export function emptyStallRecord(): StallObservationRecord {
  return {
    startingSinceMs: null,
    unverifiableMailSinceMs: null,
    mailSinceMs: null,
  };
}

function lower(value: string | null): string {
  return (value ?? '').toLowerCase();
}

export function isStartingState(state: string | null, stage: string | null): boolean {
  return lower(state) === 'starting' || lower(stage) === 'awaiting_agent';
}

function isIdleAgentState(state: string | null): boolean {
  const normalized = lower(state);
  return normalized === 'done' || normalized === 'idle';
}

function minutes(ms: number): number {
  return Math.max(1, Math.floor(ms / 60_000));
}

export function evaluateWorkerStall(
  previous: StallObservationRecord | null | undefined,
  input: WorkerStallObservation,
): { record: StallObservationRecord; stall: Stall | null } {
  const prior = previous ?? emptyStallRecord();
  const record: StallObservationRecord = {
    startingSinceMs: prior.startingSinceMs,
    unverifiableMailSinceMs: prior.unverifiableMailSinceMs,
    mailSinceMs: prior.mailSinceMs,
  };

  if (input.settled) {
    return { record: emptyStallRecord(), stall: null };
  }

  const starting = isStartingState(input.state, input.stage);
  if (starting) {
    record.startingSinceMs = record.startingSinceMs ?? input.nowMs;
  } else {
    record.startingSinceMs = null;
  }

  if (input.hasUnhandledMail) {
    record.mailSinceMs = record.mailSinceMs ?? input.nowMs;
  } else {
    record.mailSinceMs = null;
  }

  const unverifiableWithMail = lower(input.liveness) === 'unverifiable' && input.hasUnhandledMail;
  if (unverifiableWithMail) {
    record.unverifiableMailSinceMs = record.unverifiableMailSinceMs ?? input.nowMs;
  } else {
    record.unverifiableMailSinceMs = null;
  }

  if (starting && record.startingSinceMs !== null && input.nowMs - record.startingSinceMs > STALL_AFTER_MS) {
    return {
      record,
      stall: {
        kind: 'stuck_starting',
        sinceMs: record.startingSinceMs,
        detail: `starting for ${minutes(input.nowMs - record.startingSinceMs)} min`,
      },
    };
  }

  if (unverifiableWithMail && record.unverifiableMailSinceMs !== null) {
    return {
      record,
      stall: {
        kind: 'unverifiable_with_mail',
        sinceMs: record.unverifiableMailSinceMs,
        detail: 'liveness unverifiable, mail queued',
      },
    };
  }

  if (
    input.hasUnhandledMail &&
    isIdleAgentState(input.agentState) &&
    record.mailSinceMs !== null &&
    input.nowMs - record.mailSinceMs > STALL_AFTER_MS
  ) {
    return {
      record,
      stall: {
        kind: 'mail_undelivered',
        sinceMs: record.mailSinceMs,
        detail: `mail queued ${minutes(input.nowMs - record.mailSinceMs)} min, agent idle`,
      },
    };
  }

  return { record, stall: null };
}

export class StallTracker {
  private readonly records = new Map<string, StallObservationRecord>();

  evaluate(input: WorkerStallObservation): Stall | null {
    const result = evaluateWorkerStall(this.records.get(input.key), input);
    this.records.set(input.key, result.record);
    return result.stall;
  }

  forgetMissing(keys: Iterable<string>): void {
    const live = new Set(keys);
    for (const key of [...this.records.keys()]) {
      if (!live.has(key)) {
        this.records.delete(key);
      }
    }
  }

  reset(): void {
    this.records.clear();
  }
}
