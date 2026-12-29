import { tr } from '../../lib/language.ts';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Bookmark, FileSearch, FolderOpen, MessageSquare } from 'lucide-react';
import { Link } from 'react-router-dom';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { Button } from '@/components/ui/button';
import { ModelStatus, type ModelReadiness } from '@/components/workbench/ModelStatus';
import { ProjectArchiveThumbnail } from '@/components/workbench/ProjectArchiveThumbnail';
import { api, type ModelConfig, type Workspace, type WorkspaceRun } from '@/lib/api';
import { useUiStore } from '@/stores/ui-store';
import { workspaceRunQuery } from './workspace-run-query';

function indexRunForProject(run: WorkspaceRun, project: Workspace) {
  return run.workspace_id === project.id && run.kind === 'index' && run.project?.path === project.project_path && run.status === 'completed';
}

function useBriefFacts(project: Workspace) {
  const { id, project_path: path, project_id: projectId } = project;
  const indexHistory = useQuery({ ...workspaceRunQuery(id), enabled: Boolean(path && projectId), retry: false });
  const latest = indexHistory.data?.find(run => indexRunForProject(run, project));
  const index = useQuery({
    queryKey: ['source-index-result', id, path, latest?.id],
    queryFn: () => api.getWorkspaceRun(latest!.id),
    enabled: Boolean(latest && projectId),
    retry: false,
  });
  const memory = useQuery({
    queryKey: ['notebook-memory-count', id, path],
    queryFn: async () => {
      const { memories } = await api.listKnowledge(id);
      return Array.isArray(memories) ? memories.filter(item => item.workspace_id === id && (item.source?.project_path ?? '') === path).length : null;
    },
    enabled: Boolean(path),
    retry: false,
  });
  const result = index.data && index.data.id === latest?.id && indexRunForProject(index.data, project)
    ? index.data.result as { project_id?: string; total_files?: number } | undefined : undefined;
  const fileCount = result?.project_id === projectId ? result?.total_files : undefined;
  return {
    files: typeof fileCount === 'number' && Number.isSafeInteger(fileCount) && fileCount >= 0 ? fileCount.toLocaleString()
      : !projectId ? tr("尚未索引") : indexHistory.isFetching || index.isFetching ? tr("读取中") : tr("未提供"),
    memories: typeof memory.data === 'number' ? memory.data.toLocaleString() : memory.isFetching ? tr("读取中") : tr("未提供"),
  };
}

export function ProjectBrief({ project, model, readiness, suggestion, onDraft }: {
  project: Workspace;
  model?: ModelConfig;
  readiness: ModelReadiness;
  suggestion?: string;
  onDraft: (text: string) => void;
}) {
  const facts = useBriefFacts(project);
  const prompt = suggestion || tr("帮我梳理项目结构");
  const bound = Boolean(project.project_path);
  return <section aria-label={tr("项目简报")} className="ns-card ns-dossier-frame w-full rounded-float border border-border-seam" data-project-brief>
    <header className="flex items-center gap-3.5 p-4 sm:px-5 sm:py-4">
      <ProjectArchiveThumbnail project={{ id: project.id, path: project.project_path }} className="h-10 w-14 shrink-0 rounded-control sm:h-11 sm:w-16" />
      <div className="min-w-0 flex-1">
        <span aria-hidden="true" className="block font-mono text-meta tracking-[0.08em] text-amber-ink uppercase">WORKSPACE BRIEF</span>
        <h1 className="truncate text-view font-bold tracking-[-0.03em] text-text-1" title={project.name}>
          {project.name}<span aria-hidden="true" className="ns-brand-dot">.</span>
        </h1>
        <p className="truncate font-mono text-meta text-text-3" title={project.project_path}>{project.project_path || tr("尚未绑定项目目录")}</p>
      </div>
    </header>
    <dl className="grid gap-2 border-y border-border-hairline bg-surface-well/45 px-4 py-3 min-[475px]:grid-cols-[1fr_1.6fr_1fr] sm:px-5">
      {bound && <div className="flex min-w-0 items-baseline gap-2 min-[475px]:block">
        <dt className="font-mono text-meta tracking-[0.04em] text-text-3">{tr("已索引文件")}</dt>
        <dd className="font-mono text-ui font-semibold text-optics-ink">{facts.files}</dd>
      </div>}
      <div className="flex min-w-0 items-baseline gap-2 min-[475px]:block">
        <dt className="font-mono text-meta tracking-[0.04em] text-text-3">{tr("当前模型")}</dt>
        <dd className="min-w-0"><ModelStatus className="justify-start" model={model} readiness={readiness} showVram={false} /></dd>
      </div>
      {bound && <div className="flex min-w-0 items-baseline gap-2 min-[475px]:block">
        <dt className="font-mono text-meta tracking-[0.04em] text-text-3">{tr("项目记忆")}</dt>
        <dd className="font-mono text-ui font-semibold text-amber-ink">{facts.memories}</dd>
      </div>}
    </dl>
    <div className="flex flex-wrap gap-2 px-4 py-3 sm:px-5">
      {bound ? <>
        <Button variant="outline" size="sm" type="button" onClick={() => onDraft(prompt)}><MessageSquare aria-hidden="true" />{prompt}</Button>
        <Button variant="outline" size="sm" asChild><Link to={NOTEBOOK_ROUTES.sources}><FileSearch aria-hidden="true" />{tr("查找项目资料")}</Link></Button>
        <Button variant="outline" size="sm" asChild><Link to={NOTEBOOK_ROUTES.memory}><Bookmark aria-hidden="true" />{tr("查看项目记忆")}</Link></Button>
      </> : <>
        <Button variant="outline" size="sm" type="button" onClick={() => useUiStore.getState().setProjectPickerOpen(true)}><FolderOpen aria-hidden="true" />{tr("打开目录")}</Button>
        <Button variant="outline" size="sm" asChild><Link to={NOTEBOOK_ROUTES.localModels}>{tr("模型空间")}<ArrowUpRight aria-hidden="true" /></Link></Button>
      </>}
    </div>
  </section>;
}
