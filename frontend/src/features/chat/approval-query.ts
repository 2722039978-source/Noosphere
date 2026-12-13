import { useQuery } from '@tanstack/react-query';
import type { TaskSummary } from './workspace-run-query';
import { api } from '@/lib/api';

interface PendingRun {
  id: string;
  pending: number;
}

const RUN_LIST_LIMIT = 100;
const READ_BATCH_SIZE = 5;

export function usePendingRuns(workspaceId: string, projectPath: string, runs: TaskSummary[] | undefined, poll: boolean) {
  const agents = runs?.filter(run => run.kind === 'agent' && (!run.project || run.project.path === projectPath));
  // Older backends only have per-run action lists. Avoid a second task-list
  // request, and never load full proposals just to show a badge on v1.3+.
  const legacy = agents?.some(run => run.pendingByPath === undefined);
  const fallback = useQuery({
    enabled: Boolean(projectPath && legacy && runs && runs.length < RUN_LIST_LIMIT),
    refetchInterval: poll && legacy ? 6500 : false,
    queryKey: ['workspace-approval-count', workspaceId, projectPath, legacy ? agents?.map(run => run.id) : undefined] as const,
    queryFn: async ({ signal }): Promise<PendingRun[] | null> => {
      const agentRuns = agents ?? [];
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
  });
  if (!runs || !agents || !projectPath) return;
  // At the page limit the badge cannot claim an exact workspace total.
  if (runs.length >= RUN_LIST_LIMIT) return;
  if (legacy && (fallback.isError || !fallback.data)) return;
  const pending: PendingRun[] = [];
  const oldCounts = new Map(fallback.data?.map(item => [item.id, item.pending]));
  for (const run of agents) {
    const count = (legacy ? oldCounts.get(run.id) : run.pendingByPath?.[projectPath]) ?? 0;
    if (!Number.isSafeInteger(count) || count < 0) return;
    // A v2 approval pauses the task itself and need not have a legacy proposal.
    if (count || (run.status === 'waiting_approval' && run.project?.path === projectPath)) {
      pending.push({ id: run.id, pending: count || 1 });
    }
  }
  return pending;
}
