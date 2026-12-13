import { api, type WorkspaceRun } from '@/lib/api';

export type TaskSummary = WorkspaceRun & { pendingByPath?: Record<string, number> };

export function workspaceRunQuery(workspaceId: string) {
  return {
    queryKey: ['workspace-tasks', workspaceId] as const,
    queryFn: async (): Promise<TaskSummary[]> => {
      const { runs, pending_approvals } = await api.listWorkspaceRuns(workspaceId, true);
      if (!Array.isArray(runs)) throw new Error('无法读取任务记录。');
      if (runs.some(run => run.workspace_id !== workspaceId)) throw new Error('任务记录归属不匹配。');
      return runs.filter(run => run.kind !== 'chat').map(run => ({
        ...run,
        pendingByPath: pending_approvals == null ? undefined : pending_approvals[run.id] ?? {},
      }));
    },
  };
}
