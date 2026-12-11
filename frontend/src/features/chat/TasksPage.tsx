import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState, LoadingState } from '@/components/ui/feedback';
import { RunStatus } from '@/components/workbench/RunTimeline';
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

const taskFilters = [
  { id: 'all', label: '全部' },
  { id: 'active', label: '进行中' },
  { id: 'approval', label: '待审批' },
  { id: 'completed', label: '已完成' },
  { id: 'closed', label: '未完成' },
] as const;

function TaskList() {
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const projectPath = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId)?.project_path ?? '');
  const chatReady = useChatPersistence(state => state.ready);
  const [filter, setFilter] = useState<(typeof taskFilters)[number]['id']>('all');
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
  const groups = { all: runs, active: [] as typeof runs, approval: [] as typeof runs, completed: [] as typeof runs, closed: [] as typeof runs };
  for (const run of runs) {
    const group = pending.has(run.id) || run.status === 'waiting_approval' ? 'approval'
      : isRunActive(run) ? 'active' : run.status === 'completed' ? 'completed' : 'closed';
    groups[group].push(run);
  }
  const visible = groups[filter];
  return <>
    <ViewHeader title="任务" actions={<Button type="button" size="sm" disabled={!chatReady || !workspaceReady} onClick={() => {
      if (useChatStore.getState().newSession()) navigate('/chat/tasks?task=new');
    }}><Plus aria-hidden="true" />新建任务</Button>} />
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid max-w-4xl gap-4 px-4 py-5 sm:px-6">
        <div role="group" aria-label="任务状态筛选" className="ns-well flex w-fit max-w-full flex-wrap gap-1 rounded-control border border-border-seam p-1">
          {taskFilters.map(({ id, label }) => <Button key={id} type="button" size="sm" variant="ghost"
            aria-pressed={filter === id} onClick={() => setFilter(id)}
            className="gap-1.5 aria-pressed:ns-key aria-pressed:bg-surface-card aria-pressed:text-amber-ink">
            {label}{query.data && <span className="font-mono tabular-nums text-meta text-text-3">{groups[id].length}</span>}
          </Button>)}
        </div>
        {query.isError && <p role="alert" className="ns-shell flex flex-wrap items-center gap-3 rounded-panel border border-signal-edge px-4 py-3 text-signal">{errMessage(query.error)}
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>重试读取任务</Button></p>}
        {query.isPending && <LoadingState label="正在读取任务…" />}
        {query.isSuccess && !runs.length && <EmptyState title="还没有任务" description="新建任务，或从对话把问题转成任务。" />}
        {runs.length > 0 && !visible.length && <EmptyState title="此状态暂无任务" />}
        {visible.length > 0 && <ul aria-label="任务记录" className="grid gap-2">
          {visible.map(run => {
            const awaiting = pending.has(run.id);
            return <li key={run.id}><Link to={'/chat/tasks?task=' + encodeURIComponent(run.id)}
              className="ns-card flex min-w-0 items-center gap-3 rounded-panel border border-border-seam px-3 py-3 hover:border-amber-edge sm:px-4">
              <span className="grid min-w-0 flex-1 gap-1">
                <span className="wrap-anywhere font-semibold">{run.title || TASK_KIND_LABEL[run.kind] || '任务'}</span>
                <span className="text-label text-text-3">{TASK_KIND_LABEL[run.kind] ?? '任务'}</span>
              </span>
              <span className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                {awaiting && <Badge variant="pending">待审批</Badge>}
                <RunStatus status={run.status} label={run.status === 'completed' && awaiting ? '已生成提案' : RUN_STATUS_LABEL[run.status] ?? run.status} />
              </span>
              <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 text-text-3" />
            </Link></li>;
          })}
        </ul>}
      </div>
    </div>
  </>;
}
