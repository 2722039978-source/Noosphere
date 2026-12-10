import { api } from '@/lib/api';

export function workspaceRunQuery(workspaceId: string) {
  return {
    queryKey: ['workspace-tasks', workspaceId] as const,
    queryFn: async () => {
      const { runs } = await api.listWorkspaceRuns(workspaceId, true);
      if (!Array.isArray(runs)) throw new Error('无法读取任务记录。');
      return runs.filter(run => run.workspace_id === workspaceId && run.kind !== 'chat');
    },
  };
}
