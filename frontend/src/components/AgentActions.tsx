import { tr } from '../lib/language.ts';
import { useEffect, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { ApprovalCard, type ApprovalDecision } from '@/components/workbench/ApprovalCard';
import { useChatStore } from '@/features/chat/chat-store';
import { api, errMessage, type AgentAction } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace-store';

function checkScope(action: AgentAction, workspaceId: string, runId: string, projectPath?: string) {
  const current = useWorkspaceStore.getState();
  const currentWorkspace = current.workspaces.find(workspace => workspace.id === workspaceId);
  if (!current.hydrated || current.activeId !== workspaceId || action.workspace_id !== workspaceId ||
      action.run_id !== runId || (projectPath !== undefined && action.project_path !== projectPath) ||
      !currentWorkspace || currentWorkspace.project_path !== action.project_path) {
    throw new Error(tr("当前项目与原提案不一致，请打开原项目后再处理。"));
  }
  if (action.restored_history) throw new Error(tr("备份中的历史操作仅供查看，请生成新的提案。"));
}

export function AgentActions({ workspaceId, runId, taskActive = false, projectPath }: {
  workspaceId: string;
  runId: string;
  taskActive?: boolean;
  projectPath?: string;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const activeId = useWorkspaceStore(state => state.activeId);
  const activePath = useWorkspaceStore(state => state.workspaces.find(workspace => workspace.id === state.activeId)?.project_path);
  const activeWorkspace = workspaceReady && activeId === workspaceId;
  const queryKey = ['workspace-run-actions', workspaceId, runId] as const;
  const countKey = ['workspace-approval-count', workspaceId] as const;
  const seenPending = useRef<{ identity: string; signature: string }>();
  const response = useQuery({
    queryKey,
    queryFn: async () => {
      const { actions } = await api.listAgentActions(workspaceId, runId);
      if (!Array.isArray(actions) || actions.some(action => action.workspace_id !== workspaceId || action.run_id !== runId)) {
        throw new Error(tr("操作记录归属不匹配。"));
      }
      return actions;
    },
    enabled: activeWorkspace,
    staleTime: 1200,
    retry: false,
    refetchInterval: query => taskActive || query.state.data?.some(action =>
      !action.restored_history && ['running', 'applying', 'rolling_back'].includes(action.status)) ? 1500 : false,
  });

  useEffect(() => {
    if (!activeWorkspace || !response.data) return;
    const identity = JSON.stringify([workspaceId, runId, activePath]);
    const signature = JSON.stringify(response.data.filter(action => action.project_path === activePath && !action.restored_history && action.status === 'pending')
      .map(action => action.id).sort());
    if (seenPending.current?.identity === identity && seenPending.current.signature !== signature) {
      void queryClient.invalidateQueries({ queryKey: ['workspace-tasks', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['workspace-approval-count', workspaceId] });
    }
    seenPending.current = { identity, signature };
  }, [activePath, activeWorkspace, queryClient, response.data, runId, workspaceId]);

  function reviewedProposal(action: AgentAction) {
    checkScope(action, workspaceId, runId, projectPath);
    const current = queryClient.getQueryData<AgentAction[]>(queryKey)?.find(item => item.id === action.id);
    const reviewFields = [
      'status', 'kind', 'reason', 'path', 'command', 'service', 'previous', 'target',
      'existed', 'before', 'after', 'before_hash', 'after_hash', 'blocked_reason',
    ] as const;
    if (!current || reviewFields.some(field => current[field] !== action[field])) {
      throw new Error(tr("提案内容已变化，请重新核对再操作。"));
    }
    checkScope(current, workspaceId, runId, projectPath);
    return current;
  }

  async function decide(action: AgentAction, decision: ApprovalDecision) {
    const current = reviewedProposal(action);
    if (decision === 'approve' && current.blocked_reason) throw new Error(current.blocked_reason);
    try {
      const result = await api.decideAgentAction(workspaceId, action.id, decision);
      if (result.workspace_id !== workspaceId || result.run_id !== runId || result.id !== action.id || result.project_path !== action.project_path) {
        throw new Error(tr("操作结果归属不匹配，请重新读取。"));
      }
      queryClient.setQueryData<AgentAction[]>(queryKey, previous => previous?.map(item => item.id === result.id ? result : item));
    } finally {
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ['workspace-tasks', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: countKey });
    }
  }

  function prepareRevision(action: AgentAction, adjustment: string) {
    const current = reviewedProposal(action);
    if (current.status !== 'pending' || !adjustment.trim()) throw new Error(tr("原提案已变化，请重新核对。"));
    const id = useChatStore.getState().newSession();
    if (!id) throw new Error(tr("对话还在读取，请稍后重试。"));
    const taskGoal = [
      tr('请根据下面的调整要求重新提出操作方案。'),
      action.reason ? tr('原提案意图：') + action.reason : '',
      action.path && action.kind === 'file' ? tr('原提案文件：') + action.path : '',
      action.path && action.kind === 'test' ? tr('原提案执行目录：') + action.path : '',
      action.service ? tr('原提案服务：') + action.service : '',
      action.command ? tr('原提案命令：') + action.command : '',
      tr('调整要求：') + adjustment,
    ].filter(Boolean).join('\n');
    navigate('/chat/tasks?task=new', { state: { taskGoal, taskSessionId: id } });
  }

  if (!activeWorkspace) return null;
  const actions = (response.data ?? []).filter(action => projectPath === undefined || action.project_path === projectPath);
  if (!actions.length && !response.isError) return null;
  const edits = actions.filter(action => action.kind === 'file' && !action.restored_history && action.path);

  return <section className="grid gap-3" aria-label={tr("Agent 操作审批")}>
    <h3 className="text-ui font-semibold">{tr("审批")}</h3>
    {response.isError && <div role="alert" className="flex flex-wrap items-center gap-2 text-label text-signal">
      {errMessage(response.error)}
      <Button size="sm" type="button" variant="outline" onClick={() => void response.refetch()}>{tr("重新读取操作")}</Button>
    </div>}
    {actions.map(action => (
      <ApprovalCard key={action.id} action={action}
        edits={edits.filter(edit => edit.project_path === action.project_path)}
        inScope={activePath === action.project_path}
        onDecision={decision => decide(action, decision)}
        onModify={adjustment => prepareRevision(action, adjustment)} />
    ))}
  </section>;
}
