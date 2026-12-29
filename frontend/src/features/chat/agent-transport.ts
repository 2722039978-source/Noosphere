import { tr } from '../../lib/language.ts';
import type { AgentAuthorization, ChatAttachmentTurn, WorkspaceRun, RunEvent as TaskEvent } from '@/lib/api';
import type { RunEvent } from './stream-runner';
import { observationBackoff, observationFailure, readRunSnapshot, retryObservation, type RunSnapshot } from '../../lib/run-observation.ts';
import { isRunActive } from '../../lib/task-client.ts';

interface Client {
  submit(workspaceId: string, goal: string, modelId: string, sessionId: string, reviewedActions?: boolean, displayGoal?: string, attachmentTurn?: ChatAttachmentTurn, authorization?: AgentAuthorization, requestId?: string): Promise<WorkspaceRun>;
  get(id: string): Promise<WorkspaceRun>;
  events(id: string, after: number): Promise<{ events: TaskEvent[] }>;
  cancel(id: string): Promise<unknown>;
}
interface Patch { agentEngine?: 2; agentRunId?: string; agentProgress?: string }
interface Entry {
  registration: Promise<WorkspaceRun>;
  observer: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  cancellation?: Promise<void>;
}

/** Acknowledges after durable registration; observation never delays cancellation. */
export function createAgentTransport(client: Client, callbacks: { update?(id: string, patch: Patch): void; cancelError(id: string, error: unknown): void }, interval = 850) {
  const entries = new Map<string, Entry>();
  const source = { getWorkspaceRun: client.get, getRunEvents: client.events };
  async function cancel(id: string) {
    const entry = entries.get(id); if (!entry) return;
    entry.observer.abort();
    clearTimeout(entry.timer);
    entry.cancellation ??= entry.registration.then(async run => {
      await client.cancel(run.id);
      entries.delete(id);
    }).catch(error => {
      // Preserve the exact run binding for a user-requested retry.
      entry.cancellation = undefined;
      throw error;
    });
    return entry.cancellation;
  }
  return {
    has: (id: string) => entries.has(id), cancel,
    async start(id: string, workspaceId: string, sessionId: string, modelId: string, goal: string, receive: (event: RunEvent) => void, onUpdate: (patch: Patch) => void = patch => callbacks.update?.(id, patch), reviewedActions = false, displayGoal?: string, attachmentTurn?: ChatAttachmentTurn, authorization?: AgentAuthorization) {
      if (entries.has(id)) throw new Error(tr("此任务正在登记或执行。"));
      const registration = client.submit(workspaceId, goal, modelId, sessionId, reviewedActions, displayGoal, attachmentTurn, authorization, id)
        .then(run => {
          if (run.workspace_id !== workspaceId || !run.id || (run.session_id && run.session_id !== sessionId)) {
            throw new Error(tr("提交的任务与原工作区或会话不匹配。"));
          }
          return run;
        });
      const entry: Entry = { registration, observer: new AbortController() };
      entries.set(id, entry);
      const run = await registration.catch(error => { entries.delete(id); throw error; });
      const { signal } = entry.observer;
      if (run.engine_version === 2) {
        onUpdate({ agentRunId: run.id, agentEngine: 2, agentProgress: tr("任务已登记") });
        // The task record owns observation from here. A stop during registration still wins.
        if (signal.aborted) return;
        entry.timer = setTimeout(() => {
          if (signal.aborted) return;
          entries.delete(id);
          receive({ request_id: id, done: true, registered: true });
        }, 0);
        return;
      }
      onUpdate({ agentRunId: run.id, agentProgress: tr("Agent 已提交，正在等待执行。") });
      if (signal.aborted) return;
      let snapshot: RunSnapshot | undefined;
      let failures = 0;
      const observe = async () => {
        if (signal.aborted) return;
        try {
          const before = snapshot?.cursor ?? 0;
          snapshot = await readRunSnapshot(source, workspaceId, run.id, snapshot, { drain: true, signal });
          if (signal.aborted) return;
          const { run: latest, events } = snapshot;
          if (failures || snapshot.cursor !== before) {
            onUpdate({ agentProgress: events[events.length - 1]?.message || (latest.status === 'queued' ? tr("Agent 正在等待执行。") : tr("Agent 正在执行任务。")) });
          }
          failures = 0;
          if (!isRunActive(latest)) {
            entries.delete(id);
            const result = latest.result as { answer?: unknown } | null;
            const answer = typeof result?.answer === 'string' ? result.answer : undefined;
            receive({ request_id: id, done: true, status: latest.status === 'completed' ? 'completed' : latest.status === 'cancelled' ? 'cancelled' : 'failed', content: answer,
              error: latest.status === 'failed' || latest.status === 'interrupted' ? latest.error || tr("Agent 执行中断，可查看任务记录。") : undefined });
            return;
          }
          entry.timer = setTimeout(() => void observe(), interval);
        } catch (error) {
          if (signal.aborted || entries.get(id) !== entry) return;
          if (retryObservation(failures, error)) {
            onUpdate({ agentProgress: tr("任务状态暂时无法读取，正在重连…") });
            entry.timer = setTimeout(() => void observe(), observationBackoff(failures++, interval));
            return;
          }
          entries.delete(id);
          onUpdate({ agentProgress: tr("任务观察已断开") });
          receive({ request_id: id, done: true, status: 'disconnected', error: observationFailure(error) });
        }
      };
      // Registration is the ACK boundary consumed by the common chat runner.
      entry.timer = setTimeout(() => void observe(), 0);
    },
  };
}
