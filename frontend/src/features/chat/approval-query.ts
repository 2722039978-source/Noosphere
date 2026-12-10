import { api } from '@/lib/api';

interface PendingRun {
  id: string;
  pending: number;
}

const RUN_LIST_LIMIT = 100;
const READ_BATCH_SIZE = 5;

export function workspaceApprovalQuery(workspaceId: string, projectPath: string) {
  return {
    queryKey: ['workspace-approval-count', workspaceId, projectPath] as const,
    queryFn: async ({ signal }: { signal: AbortSignal }): Promise<PendingRun[] | null> => {
      const { runs } = await api.listWorkspaceRuns(workspaceId, true);
      // The API returns at most 100 tasks and has no older-page cursor.
      if (!Array.isArray(runs) || runs.length >= RUN_LIST_LIMIT ||
          runs.some(run => run.workspace_id !== workspaceId)) return null;

      const agentRuns = runs.filter(run => run.kind === 'agent' && (!run.project || run.project.path === projectPath));
      const pending: PendingRun[] = [];
      for (let offset = 0; offset < agentRuns.length; offset += READ_BATCH_SIZE) {
        if (signal.aborted) return null;
        const batch = agentRuns.slice(offset, offset + READ_BATCH_SIZE);
        const responses = await Promise.all(batch.map(run => api.listAgentActions(workspaceId, run.id)));
        for (const [index, { actions }] of responses.entries()) {
          const id = batch[index].id;
          if (!Array.isArray(actions) || actions.some(action => action.workspace_id !== workspaceId || action.run_id !== id)) return null;
          const count = actions.filter(action => action.project_path === projectPath && action.status === 'pending' && !action.restored_history).length;
          if (count) pending.push({ id, pending: count });
        }
      }
      return pending;
    },
    staleTime: 1800,
    retry: false,
  };
}
