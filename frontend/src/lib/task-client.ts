import { tr, localizeLabels } from './language.ts';
import type { WorkspaceRun } from './api';
import { observationBackoff, observationFailure, retryObservation } from './run-observation.ts';

export const RUN_STATUS_LABEL: Record<string, string> = localizeLabels({
  queued: '等待执行', running: '运行中', completed: '已完成', failed: '失败',
  paused: '已暂停', waiting_approval: '等待确认', budget_exhausted: '预算已用完', cancelled: '已取消', interrupted: '已中断',
});

export function isRunActive(run: Pick<WorkspaceRun, 'status'>) {
  return ['queued', 'running', 'waiting_approval', 'paused', 'budget_exhausted'].includes(run.status);
}

export const TASK_KIND_LABEL: Record<string, string> = localizeLabels({
  agent: '对话任务', index: '项目索引', diagnosis: '系统诊断', evaluation: '模型测评', release_simulation: '发布演练',
});

export function taskKindLabel(run: Pick<WorkspaceRun, 'kind' | 'collaboration_mode'>) {
  const mode = run.collaboration_mode;
  return mode ? ({ code: tr("编程协作"), writing: tr("写作协作"), research: tr("研究协作") }[mode] ?? tr("协作任务")) : TASK_KIND_LABEL[run.kind] ?? tr("任务");
}

export function taskRecordPath(id: string) { return `/chat?task=${encodeURIComponent(id)}`; }

/** The persisted reference also exists for queued/interrupted tasks without a result. */
export function workspaceRunDestination(run: Pick<WorkspaceRun, 'kind' | 'result' | 'reference_id'>): string | null {
  if (run.kind !== 'evaluation' && run.kind !== 'release_simulation') return null;
  const result = run.result && typeof run.result === 'object' && !Array.isArray(run.result) ? run.result as Record<string, unknown> : {};
  const id = run.reference_id || result[run.kind === 'evaluation' ? 'evaluation_id' : 'release_id'];
  if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(id)) return null;
  return run.kind === 'evaluation' ? `/models/lab?evaluation=${encodeURIComponent(id)}` : `/models/releases/${encodeURIComponent(id)}`;
}

function observationAborted() {
  return new DOMException(tr("已停止观察任务；后台任务继续运行。"), 'AbortError');
}

function pause(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(observationAborted()); return; }
    const stop = () => { clearTimeout(timer); reject(observationAborted()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** A single observer, never a task owner. Aborting/unmounting must not cancel durable work. */
export async function waitForWorkspaceRun(
  id: string,
  getRun: (id: string) => Promise<WorkspaceRun>,
  options: { signal?: AbortSignal; intervalMs?: number; onUpdate?: (run: WorkspaceRun) => void } = {},
): Promise<WorkspaceRun> {
  let unchanged = 0;
  let failures = 0;
  let previous = '';
  while (true) {
    if (options.signal?.aborted) throw observationAborted();
    let run: WorkspaceRun;
    try {
      run = await getRun(id);
      failures = 0;
    } catch (error) {
      if (options.signal?.aborted) throw observationAborted();
      if (!retryObservation(failures, error)) {
        throw new Error(observationFailure(error));
      }
      await pause(observationBackoff(failures++, options.intervalMs), options.signal);
      continue;
    }
    if (options.signal?.aborted) throw observationAborted();
    if (run.id && run.id !== id) throw new Error(tr("读取到的任务与当前记录不匹配。"));
    options.onUpdate?.(run);
    if (!isRunActive(run)) {
      if (run.status !== 'completed') throw new Error(run.error || tr("任务{0}，可在侧栏查看详情。", RUN_STATUS_LABEL[run.status] || run.status));
      return run;
    }
    const marker = `${run.status}:${run.phase}:${run.updated_at}`;
    unchanged = marker === previous ? unchanged + 1 : 0;
    previous = marker;
    await pause(Math.min((options.intervalMs ?? 700) * (1 + unchanged), 4000), options.signal);
  }
}
