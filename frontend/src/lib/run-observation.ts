import { tr } from './language.ts';
import type { RunEvent, WorkspaceRun } from './api';

interface RunSource {
  getWorkspaceRun(id: string): Promise<WorkspaceRun>;
  getRunEvents(id: string, after: number): Promise<{ events: RunEvent[] }>;
}
export interface RunSnapshot { run: WorkspaceRun; events: RunEvent[]; cursor: number; more: boolean }

class ObservationMismatch extends Error {}

export function retryObservation(failures: number, error: unknown) {
  return failures < 2 && !(error instanceof ObservationMismatch);
}

export function observationBackoff(failures: number, base = 650) {
  return Math.min(4000, base * 2 ** failures);
}

export function observationFailure(error: unknown) {
  const detail = error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error);
  return tr("任务观察已断开，后台任务未被取消。请打开任务记录重连。 {0}", detail);
}

export async function readRunSnapshot(source: RunSource, workspace: string, id: string, prior?: RunSnapshot,
  options: { drain?: boolean; signal?: AbortSignal } = {}): Promise<RunSnapshot> {
  const { signal, drain } = options;
  signal?.throwIfAborted();
  const run = await source.getWorkspaceRun(id);
  signal?.throwIfAborted();
  if (!run || run.workspace_id !== workspace || run.id !== id) throw new ObservationMismatch(tr("任务归属与当前工作区不符"));
  const previous = prior?.run.id === id && prior.run.workspace_id === workspace ? prior : undefined;
  let cursor = previous?.cursor ?? 0;
  const added: RunEvent[] = [];
  let more: boolean;
  do {
    const { events } = await source.getRunEvents(id, cursor);
    signal?.throwIfAborted();
    if (!Array.isArray(events) || events.some(e => !e || e.run_id !== id || !Number.isSafeInteger(e.seq) || e.seq < 1)) {
      throw new ObservationMismatch(tr("任务事件格式异常"));
    }
    const before = cursor;
    // SQLite assigns seq across the database, not per task. Replay and
    // boundary duplicates are legal. A gap never implies a missing event.
    for (const event of [...events].sort((a, b) => a.seq - b.seq)) {
      if (event.seq <= cursor) continue;
      added.push(event);
      cursor = event.seq;
    }
    more = events.length >= 200;
    if (more && cursor === before) throw new ObservationMismatch(tr("任务事件游标未推进，无法继续读取。"));
  } while (more && drain);
  return { run, events: added.length ? [...(previous?.events ?? []), ...added] : previous?.events ?? [], cursor, more };
}
