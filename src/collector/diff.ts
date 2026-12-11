import { PERSON_NODE_ID, type AgentNode, type FeedTag, type ToolCounts, type VizEvent, type VizState } from '../shared/contract';

let sequence = 0;

export function resetDiffSequenceForTests(): void {
  sequence = 0;
}

function nextSeq(): number {
  sequence += 1;
  return sequence;
}

function shorten(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 3)}...` : value;
}

function label(node: AgentNode): string {
  return shorten(node.currentTaskTitle ?? node.title ?? node.id, 72);
}

function makeEvent(nowMs: number, event: Omit<VizEvent, 'seq' | 'atMs'>): VizEvent {
  return {
    ...event,
    seq: nextSeq(),
    atMs: nowMs,
  };
}

function completed(status: string): boolean {
  return ['completed', 'complete', 'done', 'succeeded'].includes(status.toLowerCase());
}

function failed(status: string): boolean {
  return ['failed', 'error', 'cancelled', 'abandoned', 'stopped'].includes(status.toLowerCase());
}

function tagForMessage(type: string): FeedTag {
  if (type === 'question') {
    return 'ASK';
  }
  if (type === 'reply') {
    return 'REPLY';
  }
  if (type === 'worker_done') {
    return 'DONE';
  }
  if (type === 'escalation') {
    return 'FAIL';
  }
  return 'SEND';
}

function toolDelta(prev: ToolCounts | null, next: ToolCounts | null): ToolCounts {
  const zero = { edit: 0, exec: 0, search: 0, other: 0 };
  const before = prev ?? zero;
  const after = next ?? zero;
  return {
    edit: Math.max(0, after.edit - before.edit),
    exec: Math.max(0, after.exec - before.exec),
    search: Math.max(0, after.search - before.search),
    other: Math.max(0, after.other - before.other),
  };
}

export function diffStates(prev: VizState | null, next: VizState, nowMs: number): VizEvent[] {
  if (!prev) {
    const workers = next.agents.filter((node) => node.role === 'worker').length;
    const text = next.run
      ? `attached to ${next.run.id}: ${workers} worker${workers === 1 ? '' : 's'}`
      : 'attached: no active run';
    return [
      makeEvent(nowMs, {
        id: `attached:${next.run?.id ?? 'none'}:${workers}`,
        type: 'state_changed',
        tag: 'STATE',
        agentId: next.coordinator?.id ?? null,
        targetId: next.run?.id ?? null,
        text,
      }),
    ];
  }

  const events: VizEvent[] = [];
  const prevNodes = new Map(prev.agents.map((node) => [node.id, node]));
  const nextNodes = new Map(next.agents.map((node) => [node.id, node]));

  for (const node of next.agents) {
    if (!prevNodes.has(node.id) && (node.role === 'worker' || node.role === 'agent')) {
      events.push(makeEvent(nowMs, {
        id: `start:${node.id}:${node.startedAtMs ?? nowMs}`,
        type: 'agent_started',
        tag: 'START',
        agentId: node.id,
        targetId: null,
        text: `${label(node)} started`,
      }));
    }
  }

  for (const node of prev.agents) {
    if (!nextNodes.has(node.id) && (node.role === 'worker' || node.role === 'agent')) {
      events.push(makeEvent(nowMs, {
        id: `stop:${node.id}:${nowMs}`,
        type: 'agent_stopped',
        tag: 'STATE',
        agentId: node.id,
        targetId: null,
        text: `${label(node)} left`,
      }));
    }
  }

  for (const node of next.agents) {
    const before = prevNodes.get(node.id);
    if (!before || before.state === node.state) {
      continue;
    }
    const tag: FeedTag = node.state === 'done' ? 'DONE' : node.state === 'failed' ? 'FAIL' : 'STATE';
    events.push(makeEvent(nowMs, {
      id: `state:${node.id}:${before.state}->${node.state}:${nowMs}`,
      type: 'state_changed',
      tag,
      agentId: node.id,
      targetId: null,
      text: `${label(node)} ${before.state} -> ${node.state}`,
    }));
  }

  const prevTasks = new Map(prev.tasks.map((task) => [task.id, task]));
  for (const task of next.tasks) {
    const before = prevTasks.get(task.id);
    const wasCompleted = before ? completed(before.status) : false;
    const wasFailed = before ? failed(before.status) : false;
    if (!wasCompleted && completed(task.status)) {
      events.push(makeEvent(nowMs, {
        id: `task-done:${task.id}:${nowMs}`,
        type: 'task_done',
        tag: 'DONE',
        agentId: task.agentId,
        targetId: null,
        taskId: task.id,
        text: `task done: ${shorten(task.title, 88)}`,
      }));
    } else if (!wasFailed && failed(task.status)) {
      events.push(makeEvent(nowMs, {
        id: `task-failed:${task.id}:${nowMs}`,
        type: 'task_failed',
        tag: 'FAIL',
        agentId: task.agentId,
        targetId: null,
        taskId: task.id,
        text: `task failed: ${shorten(task.title, 88)}`,
      }));
    }
  }

  const prevMessageIds = new Set(prev.messages.map((message) => message.id));
  const newMessages = next.messages.filter((message) => !prevMessageIds.has(message.id)).reverse();
  for (const message of newMessages) {
    const tag = tagForMessage(message.type);
    events.push(makeEvent(nowMs, {
      id: `message:${message.id}`,
      type: 'message_sent',
      tag,
      agentId: message.fromId,
      targetId: message.toId,
      messageId: message.id,
      messageType: message.type,
      text: shorten(message.subject || message.preview, 96),
    }));
    if (message.type === 'worker_done') {
      events.push(makeEvent(nowMs, {
        id: `report:${message.id}`,
        type: 'report',
        tag: 'DONE',
        agentId: message.fromId,
        targetId: message.toId,
        messageId: message.id,
        text: `report: ${shorten(message.subject, 88)}`,
      }));
    }
  }

  const previousPersonIds = new Set((prev.personActivity ?? []).map((activity) => activity.id));
  for (const activity of next.personActivity ?? []) {
    if (previousPersonIds.has(activity.id)) continue;
    const endpoint = activity.agentId ?? next.coordinator?.id ?? null;
    const user = activity.role === 'user';
    events.push(makeEvent(activity.atMs, {
      id: activity.id,
      type: 'person_message',
      tag: user ? 'SEND' : 'REPLY',
      agentId: user ? PERSON_NODE_ID : endpoint,
      targetId: user ? endpoint : PERSON_NODE_ID,
      sessionId: activity.sessionId,
      text: user ? 'prompt sent' : 'reply completed',
    }));
  }

  for (const node of next.agents) {
    const before = prevNodes.get(node.id);
    if (!before) {
      continue;
    }
    if (!before.stall && node.stall) {
      events.push(makeEvent(nowMs, {
        id: `stall:${node.id}:${node.stall.kind}:${node.stall.sinceMs}`,
        type: 'stall_detected',
        tag: 'STALL',
        agentId: node.id,
        targetId: null,
        text: `stall: ${node.stall.detail}`,
      }));
    } else if (before.stall && !node.stall) {
      events.push(makeEvent(nowMs, {
        id: `stall-clear:${node.id}:${before.stall.kind}:${nowMs}`,
        type: 'stall_cleared',
        tag: 'STALL',
        agentId: node.id,
        targetId: null,
        text: `stall cleared: ${label(node)}`,
      }));
    } else if (before.stall && node.stall && before.stall.kind !== node.stall.kind) {
      events.push(makeEvent(nowMs, {
        id: `stall-clear:${node.id}:${before.stall.kind}:${nowMs}`,
        type: 'stall_cleared',
        tag: 'STALL',
        agentId: node.id,
        targetId: null,
        text: `stall cleared: ${before.stall.detail}`,
      }));
      events.push(makeEvent(nowMs, {
        id: `stall:${node.id}:${node.stall.kind}:${node.stall.sinceMs}`,
        type: 'stall_detected',
        tag: 'STALL',
        agentId: node.id,
        targetId: null,
        text: `stall: ${node.stall.detail}`,
      }));
    }
  }

  const prevBranches = new Map(prev.branches.map((branch) => [branch.id, branch]));
  for (const branch of next.branches) {
    const before = prevBranches.get(branch.id);
    if (!before || !branch.lastCommit) {
      continue;
    }
    const hashChanged = before.lastCommit?.hash !== branch.lastCommit.hash;
    const countIncreased = branch.commits !== null && before.commits !== null && branch.commits > before.commits;
    if (hashChanged || countIncreased) {
      events.push(makeEvent(nowMs, {
        id: `commit:${branch.id}:${branch.lastCommit.hash}`,
        type: 'commit',
        tag: 'COMMIT',
        agentId: branch.agentIds[0] ?? null,
        targetId: null,
        branchId: branch.id,
        text: `${shorten(branch.name, 32)}: ${shorten(branch.lastCommit.subject, 64)}`,
      }));
    }
  }

  for (const node of next.agents) {
    const before = prevNodes.get(node.id);
    if (!before || !node.tools) {
      continue;
    }
    const delta = toolDelta(before.tools, node.tools);
    const parts = (Object.entries(delta) as Array<[keyof ToolCounts, number]>).filter(([, count]) => count > 0);
    if (parts.length === 0) {
      continue;
    }
    parts.sort((left, right) => right[1] - left[1]);
    const dominant = parts[0]?.[0] ?? 'other';
    const beforeTotal = before.tools ? before.tools.edit + before.tools.exec + before.tools.search + before.tools.other : 0;
    const afterTotal = node.tools.edit + node.tools.exec + node.tools.search + node.tools.other;
    events.push(makeEvent(nowMs, {
      id: `tool:${node.id}:${beforeTotal}:${afterTotal}`,
      type: 'tool_call',
      tag: 'TOOL',
      agentId: node.id,
      targetId: null,
      toolKind: dominant,
      text: parts.map(([kind, count]) => `${kind} x${count}`).join(' · '),
    }));
  }

  return events;
}
