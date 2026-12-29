import { tr } from '../../lib/language.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Database } from 'lucide-react';
import { Link } from 'react-router-dom';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { Button } from '@/components/ui/button';
import { StatusDot } from '@/components/ui/status-dot';
import { EmptyState } from '@/components/workbench/EmptyState';
import { ViewHeader } from '@/components/workbench/ViewHeader';
import { workspaceRunQuery } from '@/features/chat/workspace-run-query';
import { api, errMessage, type Workspace, type WorkspaceRun } from '@/lib/api';
import { isRunActive, waitForWorkspaceRun } from '@/lib/task-client';
import { useUiStore } from '@/stores/ui-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { ProjectAnalysisTools } from './ProjectAnalysisTools';
import { SourcesSearch } from './SourcesSearch';
import { projectSourceKey } from './source-queries';
import { sourceScopeCurrent, type SourceScope } from './source-scope';

interface IndexResult {
  project_id?: string;
  total_files?: number;
  total_lines?: number;
  total_entities?: number;
  indexed_chunks?: number;
  languages?: Record<string, number>;
  revision?: string;
  delta?: { updated_records: number; reused_records: number; deleted_records: number; embedded_chunks: number; graph_rebuilt: boolean; graph_ms: number };
}

function indexRunInScope(run: WorkspaceRun, scope: SourceScope) {
  return run.workspace_id === scope.workspaceId && run.kind === 'index' && run.project?.path === scope.projectPath;
}

function IndexMetrics({ result, busy }: { result?: IndexResult; busy: boolean }) {
  if (!result) return null;
  const counts = [
    [tr("文件"), result.total_files],
    [tr("代码行"), result.total_lines],
    [tr("符号"), result.total_entities],
    [tr("内容片段"), result.indexed_chunks],
  ] as const;
  const delta = result.delta;
  return <div className="space-y-2">
    {busy && counts.some(([, count]) => Number.isFinite(count)) && <p className="text-label text-text-3">{tr("上次保存的索引")}</p>}
    <dl aria-label={tr("已保存的索引统计")} className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {counts.map(([label, count]) => Number.isFinite(count) && <div key={label} className="ns-well grid min-w-0 gap-1 rounded-control border border-border-seam px-3 py-2.5">
        <dt className="text-label text-text-2">{label}</dt><dd className="wrap-anywhere font-mono tabular-nums text-view text-text-1">{count?.toLocaleString()}</dd>
      </div>)}
    </dl>
    {((result.languages && Object.keys(result.languages).length > 0) || delta || result.revision) &&
      <details className="text-label text-text-2">
        <summary className="w-fit cursor-pointer rounded-control py-1 font-medium">{tr("索引详情")}</summary>
        <div className="space-y-2 pt-1">
          {result.languages && <p>{Object.entries(result.languages).map(([language, count]) =>
            <span key={language} className="mr-3 inline-block">{language} <code>{count}</code></span>)}</p>}
          {delta && <p>{tr("更新")} <code>{delta.updated_records}</code> {tr("· 复用")} <code>{delta.reused_records}</code> {tr("· 删除")} <code>{delta.deleted_records}</code> {tr("· 重新计算向量")} <code>{delta.embedded_chunks}</code>
            {delta.graph_rebuilt ? <> {tr("· 构建索引用时")} <code>{delta.graph_ms} ms</code></> : (" " + tr("· 沿用已有关系"))}</p>}
          {result.revision && <p>{tr("版本")} <code>{result.revision.slice(0, 12)}</code></p>}
        </div>
      </details>}
  </div>;
}

function SourceIndex({ scope, name }: { scope: SourceScope; name: string }) {
  const client = useQueryClient();
  const controller = useRef<AbortController>();
  const taskQuery = workspaceRunQuery(scope.workspaceId);
  const history = useQuery({
    ...taskQuery,
    refetchInterval: query => (query.state.data?.activity ?? query.state.data?.runs)?.some(run => indexRunInScope(run, scope) && isRunActive(run)) ? 1000 : false,
  });
  const runs = history.data?.filter(run => indexRunInScope(run, scope)) ?? [];
  const active = runs.find(isRunActive);
  const latest = runs.find(run => run.status === 'completed');
  const latestDetails = useQuery({
    queryKey: ['source-index-result', scope.workspaceId, scope.projectPath, latest?.id],
    enabled: !!latest && !!scope.projectId,
    queryFn: () => api.getWorkspaceRun(latest!.id),
    retry: false,
  });
  const index = useMutation({
    mutationFn: async () => {
      if (!sourceScopeCurrent(scope, false)) return;
      const signal = (controller.current = new AbortController()).signal;
      try {
        const submitted = await api.submitWorkspaceRun(scope.workspaceId, 'index', tr("索引 · {0}", name), {});
        if (!submitted.id || !indexRunInScope(submitted, scope)) throw new Error(tr("索引任务与当前项目目录不一致。"));
        void client.invalidateQueries({ queryKey: taskQuery.queryKey });
        const completed = await waitForWorkspaceRun(submitted.id, async id => {
          const run = await api.getWorkspaceRun(id);
          if (!indexRunInScope(run, scope) || run.id !== submitted.id) throw new Error(tr("索引任务与当前项目目录不一致。"));
          return run;
        }, { signal });
        if (sourceScopeCurrent(scope, false)) await useWorkspaceStore.getState().refresh();
        void client.invalidateQueries({ queryKey: projectSourceKey(scope.workspaceId) });
        return completed.result as IndexResult | undefined;
      } finally {
        void client.invalidateQueries({ queryKey: taskQuery.queryKey });
      }
    },
  });
  useEffect(() => () => controller.current?.abort(), []);
  const observed = useRef<string>();
  useEffect(() => {
    if (active) observed.current = active.id;
    else if (observed.current && history.data && !index.isPending) {
      const ended = history.data.find(run => run.id === observed.current);
      observed.current = undefined;
      if (ended?.status === 'completed' && sourceScopeCurrent(scope, false)) {
        void useWorkspaceStore.getState().refresh().catch(() => {});
        void client.invalidateQueries({ queryKey: projectSourceKey(scope.workspaceId) });
      }
    }
  }, [active, client, history.data, index.isPending, scope]);
  const busy = index.isPending || !!active;
  const saved = latestDetails.data && indexRunInScope(latestDetails.data, scope) ? latestDetails.data.result as IndexResult | undefined : undefined;
  const result = index.data?.project_id === scope.projectId ? index.data : saved?.project_id === scope.projectId ? saved : undefined;
  const failed = !busy && runs[0]?.status === 'failed';
  const phase = active?.phase === 'indexed' ? tr("索引已保存，正在结束任务。") : active?.phase === 'indexing'
    ? tr("正在解析项目并更新索引。") : active?.status === 'queued' ? tr("正在等待索引任务执行。") : tr("索引进行中。");
  return <section aria-labelledby="codelens-index-title" className="ns-card min-w-0 space-y-3 rounded-panel border border-border-seam p-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <h2 id="codelens-index-title" className="flex items-center gap-2 text-view font-semibold"><Database aria-hidden="true" className="size-4 text-optics-ink" />{tr("项目索引")}</h2>
        <p className="break-all font-mono text-label text-text-3" title={scope.projectPath}>{scope.projectPath}</p>
      </div>
      <Button type="button" variant={scope.projectId ? 'secondary' : 'default'} disabled={busy} onClick={() => index.mutate()}>
        {busy ? tr("索引中…") : scope.projectId ? tr("更新索引") : tr("建立索引")}
      </Button>
    </div>
    <div className="ns-shell flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-control border border-border-seam px-3 py-2">
      <p aria-label={tr("索引状态")} role="status" className="flex min-w-0 items-center gap-2 text-label text-text-2">
        <StatusDot status={busy ? 'warn' : failed || index.error ? 'err' : scope.projectId ? 'ok' : 'idle'} />
        {busy ? phase : scope.projectId ? tr("已建立索引。") : tr("尚未建立索引。")}
      </p>
      {active && <Button asChild size="sm" variant="ghost"><Link to={NOTEBOOK_ROUTES.tasks + '?task=' + encodeURIComponent(active.id)}>{tr("查看索引任务")}</Link></Button>}
    </div>
    {(index.error || (failed && runs[0].error)) &&
      <p role="alert" className="break-words text-label text-err">{index.error ? errMessage(index.error) : runs[0].error}</p>}
    <IndexMetrics result={result} busy={busy} />
  </section>;
}

function ProjectSources({ workspace }: { workspace: Workspace }) {
  const scope = useMemo(() => ({ workspaceId: workspace.id, projectPath: workspace.project_path, projectId: workspace.project_id }),
    [workspace.id, workspace.project_path, workspace.project_id]);
  const [selection, setSelection] = useState<{ path: string }>();
  return <>
    <SourceIndex scope={scope} name={workspace.name} />
    <SourcesSearch key={scope.projectId} scope={scope} onAnalyze={path => setSelection({ path })} />
    <ProjectAnalysisTools scope={scope} selection={selection} />
  </>;
}

export function CodeLensPage() {
  const workspace = useWorkspaceStore(state => state.hydrated ? state.workspaces.find(item => item.id === state.activeId) : undefined);
  return <div className="min-h-0 flex-1 overflow-y-auto" data-workspace-page="codelens">
    <div id="codelens-start" className="mx-auto max-w-4xl">
      <ViewHeader title={tr("资料")} />
      <div className="space-y-6 px-4 py-6 sm:px-6">
        {!workspace ? <p role="status" className="text-label text-text-3">{tr("正在读取项目…")}</p> : workspace.project_path
          ? <ProjectSources key={JSON.stringify([workspace.id, workspace.project_path])} workspace={workspace} />
          : <EmptyState title={tr("还未打开项目目录")} description={tr("打开目录后，可以搜索项目文件并建立索引。")}
            action={<Button type="button" onClick={() => useUiStore.getState().setProjectPickerOpen(true)}>{tr("打开目录")}</Button>} />}
      </div>
    </div>
  </div>;
}
