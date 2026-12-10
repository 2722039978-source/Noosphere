import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState, LoadingState } from '@/components/ui/feedback';
import { ViewHeader } from '@/components/workbench/ViewHeader';
import { workspaceApprovalQuery } from './approval-query';
import { workspaceRunQuery } from './workspace-run-query';
import { errMessage } from '@/lib/api';
import { isRunActive, RUN_STATUS_LABEL, TASK_KIND_LABEL } from '@/lib/task-client';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { ChatPage } from './ChatPage';
import { useChatPersistence, useChatStore } from './chat-store';

export function TasksPage() {
  const { search } = useLocation();
  return new URLSearchParams(search).get('task') ? <ChatPage /> : <TaskList />;
}

function TaskList() {
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const projectPath = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId)?.project_path ?? '');
  const chatReady = useChatPersistence(state => state.ready);
  const navigate = useNavigate();
  const query = useQuery({
    ...workspaceRunQuery(workspaceId),
    enabled: workspaceReady,
    staleTime: 1200,
    refetchInterval: state => state.state.data?.some(isRunActive) ? 1400 : 6500,
  });
  const approvals = useQuery({
    ...workspaceApprovalQuery(workspaceId, projectPath),
    enabled: workspaceReady && Boolean(projectPath),
    refetchInterval: 6500,
  });
  const pending = new Set(approvals.isError ? [] : approvals.data?.map(run => run.id));
  const runs = query.data ?? [];
  return <>
    <ViewHeader title="任务" actions={<Button type="button" size="sm" disabled={!chatReady || !workspaceReady} onClick={() => {
      if (useChatStore.getState().newSession()) navigate('/chat/tasks?task=new');
    }}><Plus aria-hidden="true" />新建任务</Button>} />
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[720px] px-4 pt-3 sm:px-6">
        {query.isError && <p role="alert" className="flex flex-wrap items-center gap-3 py-3 text-signal">{errMessage(query.error)}
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>重试读取任务</Button></p>}
        {query.isPending && <LoadingState label="正在读取任务…" />}
        {query.isSuccess && !runs.length && <EmptyState title="还没有任务" description="新建任务，或从对话把问题转成任务。" />}
        {Boolean(runs.length) && <ul aria-label="任务记录" className="divide-y divide-border-soft">
          {runs.map(run => <li key={run.id}><Link to={'/chat/tasks?task=' + encodeURIComponent(run.id)}
            className="flex min-w-0 items-center justify-between gap-3 rounded-control px-3 py-3 hover:bg-secondary">
            <span className="min-w-0 flex-1"><span className="block break-words font-medium">{run.title || TASK_KIND_LABEL[run.kind] || '任务'}</span>
              <span className="text-label text-text-3">{TASK_KIND_LABEL[run.kind] ?? '任务'}</span></span>
            <span className="flex shrink-0 flex-wrap items-center justify-end gap-2 text-label">
              {pending.has(run.id) && <Badge variant="pending">待审批</Badge>}
              <span className={run.status === 'failed' ? 'text-signal' : 'text-text-2'}>{run.status === 'completed' && pending.has(run.id) ? '已生成提案' : RUN_STATUS_LABEL[run.status] ?? run.status}</span>
            </span>
          </Link></li>)}
        </ul>}
      </div>
    </div>
  </>;
}
