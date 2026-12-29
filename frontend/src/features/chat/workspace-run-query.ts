import { tr } from '../../lib/language.ts';
import { api, type WorkspaceRun, type WorkspaceRunList } from '@/lib/api';

export type TaskSummary = WorkspaceRun & { pendingByPath?: Record<string, number> };
export interface TaskPage {
  workspaceId: string;
  runs: TaskSummary[];
  nextCursor?: string;
  activity?: TaskSummary[];
  approvalsComplete: boolean;
}

export const TASK_PAGE_SIZE = 100;

function summaries(workspaceId: string, { runs, pending_approvals }: WorkspaceRunList): TaskSummary[] {
  if (!Array.isArray(runs)) throw new Error(tr("无法读取任务记录。"));
  if (runs.some(run => !run?.id || run.workspace_id !== workspaceId)) throw new Error(tr("任务记录归属不匹配。"));
  return orderedUnique(runs.filter(run => run.kind !== 'chat').map(run => ({
    ...run,
    pendingByPath: pending_approvals == null ? undefined : pending_approvals[run.id] ?? {},
  })), []);
}

export async function readTaskPage(workspaceId: string, cursor?: string): Promise<TaskPage> {
  const page = await api.listWorkspaceRuns(workspaceId, true, TASK_PAGE_SIZE, cursor, !cursor);
  const next = page.next_cursor;
  if (next !== undefined && (typeof next !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(next) ||
    next === cursor || page.runs?.[page.runs.length - 1]?.id !== next)) {
    throw new Error(tr("任务分页游标无效，请刷新后重试。"));
  }
  return {
    workspaceId, runs: summaries(workspaceId, page), nextCursor: next,
    activity: page.activity ? summaries(workspaceId, page.activity) : undefined,
    approvalsComplete: page.activity?.pending_approvals != null,
  };
}

// Keep the server's stable rowid ordering for identical created_at values.
function orderedUnique(first: TaskSummary[], rest: TaskSummary[]) {
  const seen = new Set<string>();
  return [...first, ...rest].filter(run => {
    if (seen.has(run.id)) return false;
    seen.add(run.id);
    return true;
  });
}

export function appendTaskPage(current: TaskPage, next: TaskPage): TaskPage {
  if (current.workspaceId !== next.workspaceId) throw new Error(tr("无法合并不同工作区的任务。"));
  return { ...current, runs: orderedUnique(current.runs, next.runs), nextCursor: next.nextCursor };
}

export function refreshTaskPage(head: TaskPage, loaded?: TaskPage): TaskPage {
  if (!loaded || loaded.workspaceId !== head.workspaceId || !head.nextCursor) return head;
  // If the head was wholly replaced, start a new cursor chain. Never silently
  // present the old tail as contiguous when a whole page or more was inserted.
  const firstIds = new Set(head.runs.map(run => run.id));
  if (!loaded.runs.some(run => firstIds.has(run.id))) return head;
  const active = new Map(head.activity?.map(run => [run.id, run]));
  const tail = loaded.runs.map(run => active.get(run.id) ??
    (head.approvalsComplete && run.pendingByPath && Object.keys(run.pendingByPath).length ? { ...run, pendingByPath: {} } : run));
  return { ...head, runs: orderedUnique(head.runs, tail), nextCursor: loaded.nextCursor };
}

export function workspaceTaskPageQuery(workspaceId: string) {
  return {
    queryKey: ['workspace-tasks', workspaceId, 'tasks-only'] as const,
    queryFn: () => readTaskPage(workspaceId),
    // A waiting approval may have appeared while the workbench was hidden.
    // All observers share this key and one in-flight head request.
    refetchOnWindowFocus: 'always' as const,
  };
}

// Recent-task consumers still receive an array and share the same head
// request. Browsing older history never increases their polling cost.
function recentTasks(page: TaskPage) { return orderedUnique(page.runs, page.activity ?? []); }
export function workspaceRunQuery(workspaceId: string) {
  return { ...workspaceTaskPageQuery(workspaceId), select: recentTasks };
}
