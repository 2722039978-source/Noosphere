import { tr, localizeLabels } from '../../lib/language.ts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { EmptyState, LoadingState } from '@/components/ui/feedback';
import { RunStatus } from '@/components/workbench/RunTimeline';
import { ViewHeader } from '@/components/workbench/ViewHeader';
import { usePendingRuns } from './approval-query';
import { appendTaskPage, readTaskPage, refreshTaskPage, TASK_PAGE_SIZE, workspaceTaskPageQuery, type TaskPage, type TaskSummary } from './workspace-run-query';
import { api, errMessage } from '@/lib/api';
import { isRunActive, RUN_STATUS_LABEL, taskKindLabel } from '@/lib/task-client';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { ChatPage } from './ChatPage';
import { useChatPersistence, useChatStore } from './chat-store';

export function TasksPage() {
  const { search } = useLocation();
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const projectPath = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId)?.project_path ?? '');
  return new URLSearchParams(search).get('task') ? <ChatPage /> :
    <TaskList key={JSON.stringify([workspaceId, projectPath])} workspaceId={workspaceId} projectPath={projectPath} />;
}

const taskFilters = localizeLabels([
  { id: 'all', label: '全部' },
  { id: 'active', label: '进行中' },
  { id: 'approval', label: '待审批' },
  { id: 'completed', label: '已完成' },
  { id: 'closed', label: '未完成' },
] as const);

type Filter = (typeof taskFilters)[number]['id'];
type LoadedPages = Partial<Record<Filter, TaskPage>>;

function historyKey(workspaceId: string, projectPath: string) {
  return ['workspace-task-history', workspaceId, projectPath, 'tasks-only'] as const;
}

function TaskList({ workspaceId, projectPath }: { workspaceId: string; projectPath: string }) {
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const chatReady = useChatPersistence(state => state.ready);
  const cache = useQueryClient();
  const [filter, setFilter] = useState<Filter>('all');
  const [loaded, setLoaded] = useState<LoadedPages>(() => cache.getQueryData<LoadedPages>(historyKey(workspaceId, projectPath)) ?? {});
  const [pageError, setPageError] = useState<{ scope: Filter; message: string }>();
  const [loading, setLoading] = useState<Filter>();
  const sending = useRef(false);
  const navigate = useNavigate();
  const query = useQuery({
    ...workspaceTaskPageQuery(workspaceId),
    enabled: workspaceReady,
    staleTime: 1200,
    refetchInterval: state => (state.state.data?.activity ?? state.state.data?.runs)
      ?.some(run => run.status === 'queued' || run.status === 'running') ? 1400 : 6500,
  });
  const page = query.data && refreshTaskPage(query.data, loaded[filter]);
  const approvalRows = page?.approvalsComplete ? page.activity : page?.runs;
  const approvals = usePendingRuns(workspaceId, projectPath, workspaceReady && !query.isError ? approvalRows : undefined,
    true, page?.approvalsComplete);
  const pending = new Set(approvals?.map(run => run.id));
  const runs = page?.runs ?? [];
  const wasTruncated = !query.data?.activity && !query.data?.nextCursor && (query.data?.runs.length ?? 0) >= TASK_PAGE_SIZE;
  const awaiting = (run: TaskSummary) => pending.has(run.id) || (!['cancelled', 'failed', 'interrupted'].includes(run.status)
    && (run.pendingByPath?.[projectPath] ?? 0) > 0);
  const complete = (id: Filter) => Boolean(id === 'active' ? page?.activity : id === 'approval' && page?.approvalsComplete);
  const canLoadEarlier = Boolean(page?.nextCursor && !complete(filter));
  const groups = { all: runs, active: [] as typeof runs, approval: [] as typeof runs, completed: [] as typeof runs, closed: [] as typeof runs };
  for (const run of runs) {
    const group = awaiting(run) || run.status === 'waiting_approval' ? 'approval'
      : isRunActive(run) ? 'active' : run.status === 'completed' ? 'completed' : 'closed';
    groups[group].push(run);
  }
  if (page?.activity) {
    const pendingReview = (run: TaskSummary) => awaiting(run) || run.status === 'waiting_approval';
    const waiting = page.activity.filter(pendingReview);
    if (page.approvalsComplete) groups.approval = waiting;
    else {
      const listed = new Set(groups.approval.map(run => run.id));
      groups.approval.push(...waiting.filter(run => !listed.has(run.id)));
    }
    groups.active = page.activity.filter(run => isRunActive(run) && !pendingReview(run));
  }
  const visible = groups[filter];
  function countLabel(id: Filter) {
    const count = groups[id].length;
    if (complete(id) || (!page?.nextCursor && !wasTruncated)) return String(count);
    return count ? count + '+' : '…';
  }

  async function loadEarlier() {
    if (!page?.nextCursor || sending.current) return;
    sending.current = true;
    setLoading(filter);
    setPageError(undefined);
    try {
      const next = await readTaskPage(workspaceId, page.nextCursor);
      const merged = appendTaskPage(page, next);
      setLoaded(previous => ({ ...previous, [filter]: merged }));
    } catch (error) {
      setPageError({ scope: filter, message: errMessage(error) });
    } finally { sending.current = false; setLoading(undefined); }
  }

  // Retain user-loaded pages across navigation to a task and back. The
  // per-project cache is independent of the polled head and expires normally.
  useEffect(() => {
    if (Object.keys(loaded).length) cache.setQueryData(historyKey(workspaceId, projectPath), loaded);
  }, [cache, workspaceId, projectPath, loaded]);

  useEffect(() => {
    const head = query.data;
    if (!head) return;
    setLoaded(previous => {
      const keys = Object.keys(previous) as Filter[];
      if (!keys.length) return previous;
      const merged = { ...previous };
      for (const key of keys) merged[key] = refreshTaskPage(head, previous[key]);
      return merged;
    });
  }, [query.data]);

  // Only re-read an older active task when it leaves the live summary. The
  // first page is the only paginated query that runs on a timer.
  useEffect(() => {
    const head = query.data, prior = loaded[filter];
    if (!head?.activity || !prior) return;
    const seen = new Set([...head.runs, ...head.activity].map(run => run.id));
    const settled = prior.runs.filter(run => isRunActive(run) && !seen.has(run.id));
    if (!settled.length) return;
    let disposed = false;
    void (async () => {
      // A head and its retained pages can update in the same render cycle.
      await Promise.resolve();
      const changed = new Map<string, TaskSummary>();
      for (const { id } of settled) {
        if (disposed) return;
        const { result: _, goal, collaboration, ...summary } = await api.getWorkspaceRun(id);
        if (summary.id !== id || summary.workspace_id !== workspaceId) throw new Error(tr("旧任务归属不匹配。"));
        if (!isRunActive(summary)) changed.set(id, { ...summary, result: null, pendingByPath: {} });
      }
      if (disposed || !changed.size) return;
      const runs = prior.runs.map(item => changed.get(item.id) ?? item);
      setLoaded(previous => previous[filter] === prior ? { ...previous, [filter]: { ...prior, runs } } : previous);
    })().catch(error => { if (!disposed) setPageError({ scope: filter, message: errMessage(error) }); });
    return () => { disposed = true; };
  }, [filter, loaded, query.data, workspaceId]);

  return <>
    <ViewHeader title={tr("任务")} actions={<Button type="button" size="sm" disabled={!chatReady || !workspaceReady} onClick={() => {
      if (useChatStore.getState().newSession()) navigate('/chat/tasks?task=new');
    }}><Plus aria-hidden="true" />{tr("新建任务")}</Button>} />
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto grid max-w-4xl gap-4 px-4 py-5 sm:px-6">
        <div role="group" aria-label={tr("任务状态筛选")} className="ns-well flex w-fit max-w-full flex-wrap gap-1 rounded-control border border-border-seam p-1">
          {taskFilters.map(({ id, label }) => <Button key={id} type="button" size="sm" variant="ghost"
            aria-pressed={filter === id} onClick={() => setFilter(id)}
            className="gap-1.5 aria-pressed:ns-key aria-pressed:bg-surface-card aria-pressed:text-amber-ink">
            {label}{query.data && <span className="font-mono tabular-nums text-meta text-text-3">
              {countLabel(id)}
            </span>}
          </Button>)}
        </div>
        {query.isError && <p role="alert" className="ns-shell flex flex-wrap items-center gap-3 rounded-panel border border-signal-edge px-4 py-3 text-signal">{errMessage(query.error)}
          <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>{tr("重试读取任务")}</Button></p>}
        {query.isPending && <LoadingState label={tr("正在读取任务…")} />}
        {query.isSuccess && !runs.length && <EmptyState title={tr("还没有任务")} description={tr("新建任务，或从对话把问题转成任务。")} />}
        {runs.length > 0 && !visible.length && <EmptyState title={canLoadEarlier || wasTruncated ? tr("当前已加载的记录中没有此状态的任务") : tr("此状态暂无任务")} />}
        {visible.length > 0 && <ul aria-label={tr("任务记录")} className="grid gap-2">
          {visible.map(run => {
            const needsApproval = awaiting(run);
            return <li key={run.id}><Link to={'/chat/tasks?task=' + encodeURIComponent(run.id)}
              className="ns-card flex min-w-0 items-center gap-3 rounded-panel border border-border-seam px-3 py-3 hover:border-amber-edge sm:px-4">
              <span className="grid min-w-0 flex-1 gap-1">
                <span className="wrap-anywhere font-semibold">{run.title || taskKindLabel(run)}</span>
                <span className="text-label text-text-3">{taskKindLabel(run)}</span>
              </span>
              <span className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
                {needsApproval && run.status !== 'waiting_approval' && <Badge variant="pending">{tr("待审批")}</Badge>}
                <RunStatus status={run.status} label={run.status === 'completed' && needsApproval ? tr("已生成提案") : RUN_STATUS_LABEL[run.status] ?? run.status} />
              </span>
              <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 text-text-3" />
            </Link></li>;
          })}
        </ul>}
        {pageError?.scope === filter && <p role="alert" className="text-label text-signal">{pageError.message}</p>}
        {canLoadEarlier && <Button type="button" variant="outline" size="sm" className="mx-auto"
          disabled={!!loading} onClick={() => void loadEarlier()}>
          {loading === filter ? tr("正在读取…") : pageError?.scope === filter ? tr("重试读取更早任务") : tr("加载更早任务")}
        </Button>}
        {wasTruncated && <p className="text-label text-text-3">{tr("当前版本仅返回最近的任务，统计可能不完整。")}</p>}
      </div>
    </div>
  </>;
}
