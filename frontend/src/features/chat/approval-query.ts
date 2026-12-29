import { useQuery } from '@tanstack/react-query';
import { TASK_PAGE_SIZE, type TaskSummary } from './workspace-run-query';
import { api } from '@/lib/api';

interface PendingRun {
  id: string;
  pending: number;
}

const READ_BATCH_SIZE = 5;

export function usePendingRuns(workspaceId: string, projectPath: string, runs: TaskSummary[] | undefined, poll: boolean, complete = false) {
  const agents = runs?.filter(run => run.kind === 'agent' && !['cancelled', 'failed', 'interrupted'].includes(run.status)
    && (!run.project || run.project.path === projectPath));
  // Older backends only have per-run action lists. Avoid a second task-list
  // request, and never load full proposals just to show a badge on v1.3+.
  const legacy = agents?.some(run => run.engine_version !== 2 && run.pendingByPath === undefined);
  const fallback = useQuery({
    enabled: Boolean(projectPath && legacy && runs && runs.length < TASK_PAGE_SIZE),
    refetchInterval: poll && legacy ? 6500 : false,
    queryKey: ['workspace-approval-count', workspaceId, projectPath, legacy ? agents?.map(run => run.id) : undefined] as const,
    queryFn: async ({ signal }): Promise<PendingRun[] | null> => {
      const agentRuns = agents?.filter(run => run.engine_version !== 2 && run.pendingByPath === undefined) ?? [];
      const pending: PendingRun[] = [];
      for (let offset = 0; offset < agentRuns.length; offset += READ_BATCH_SIZE) {
        if (signal.aborted) return null;
        const batch = agentRuns.slice(offset, offset + READ_BATCH_SIZE);
        const responses = await Promise.all(batch.map(run => api.listAgentActions(workspaceId, run.id)));
        for (const [index, { actions }] of responses.entries()) {
          const id = batch[index].id;
          if (!Array.isArray(actions) || actions.some(action => action.workspace_id !== workspaceId || action.run_id !== id)) return null;
          const count = actions.filter(action => action.project_path === projectPath && action.status === 'pending'
            && !action.restored_history && !action.blocked_reason).length;
          if (count) pending.push({ id, pending: count });
        }
      }
      return pending;
    },
    staleTime: 1800,
    retry: false,
  });
  if (!runs || !agents || (!projectPath && !complete)) return;
  // At the page limit the badge cannot claim an exact workspace total.
  if (!complete && runs.length >= TASK_PAGE_SIZE) return;
  if (legacy && (fallback.isError || !fallback.data)) return;
  const pending: PendingRun[] = [];
  const oldCounts = new Map(fallback.data?.map(item => [item.id, item.pending]));
  for (const run of agents) {
    const count = (run.pendingByPath === undefined ? oldCounts.get(run.id) : run.pendingByPath[projectPath]) ?? 0;
    if (!Number.isSafeInteger(count) || count < 0) return;
    // A v2 approval pauses the task itself and need not have a legacy proposal.
    if (count || (run.status === 'waiting_approval' && run.project?.path === projectPath)) {
      pending.push({ id: run.id, pending: count || 1 });
    }
  }
  return pending;
}
