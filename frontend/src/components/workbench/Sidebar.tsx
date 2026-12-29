import { tr, localizeLabels } from '../../lib/language.ts';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, Bookmark, ChevronDown, Cpu, FolderOpen, ListTodo, MessageSquare, Files, Plus, Pencil, Settings, Trash2 } from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { Badge } from '@/components/ui/badge';
import { StatusDot } from '@/components/ui/status-dot';
import { usePendingRuns } from '@/features/chat/approval-query';
import { workspaceTaskPageQuery } from '@/features/chat/workspace-run-query';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { selectSessionList, useChatPersistence, useChatStore } from '@/features/chat/chat-store';
import { sessionWorkspaceId, sessionsInWorkspace } from '@/features/chat/chat-backup';
import { cancelGeneration, useGenerationStore } from '@/features/chat/chat-runtime';
import { sortRecentWorkspaces } from '@/features/chat/workspace-recency';
import { rememberProjectOpened } from '@/features/home/project-open-history';
import { useLocalEngines } from '@/features/gateway/local-engine';
import { localModelChoices, modelConnectionKey } from '@/features/gateway/local-model-match';
import { useBackend } from '@/hooks/useBackend';
import { selectedChatModel } from '@/lib/model-capabilities';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { SidebarItem } from './SidebarItem';
import { ProjectArchiveThumbnail } from './ProjectArchiveThumbnail';
import { chatModelReadiness, readinessLabels } from './ModelStatus';

const pendingDeletions = new Map<string, ReturnType<typeof setTimeout>>();
const deletionListeners = new Set<() => void>();
let deletionRevision = 0;
function changedDeletions() { deletionRevision++; for (const listener of deletionListeners) listener(); }
function subscribeDeletions(fn: () => void) { deletionListeners.add(fn); return () => { deletionListeners.delete(fn); }; }
function finishDelete(id: string, commit: boolean) {
  if (!pendingDeletions.has(id)) return;
  clearTimeout(pendingDeletions.get(id)); pendingDeletions.delete(id);
  if (commit) useChatStore.getState().removeSession(id);
  changedDeletions();
}
function commitPendingChatDeletes() { for (const id of pendingDeletions.keys()) finishDelete(id, true); }


const views = localizeLabels([
  { label: '对话', to: '/chat', icon: MessageSquare, end: true },
  { label: '任务', to: '/chat/tasks', icon: ListTodo },
  { label: '记忆', to: '/chat/memory', icon: Bookmark },
  { label: '资料', to: '/chat/sources', icon: Files },
]);

export function ProjectSwitcher({ onNavigate, className, thumbnail = false }: { onNavigate?: () => void; className?: string; thumbnail?: boolean }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const workspaces = useWorkspaceStore(state => state.workspaces);
  const activeId = useWorkspaceStore(state => state.activeId);
  const recentIds = useWorkspaceStore(state => state.recentProjectIds);
  const hydrated = useWorkspaceStore(state => state.hydrated);
  const sessions = useChatStore(selectSessionList);
  const workspace = workspaces.find(item => item.id === activeId);
  const ordered = useMemo(() => sortRecentWorkspaces(workspaces, sessions, activeId, recentIds), [workspaces, sessions, activeId, recentIds]);

  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="sm" className={cn('min-w-0 shrink justify-start gap-1.5 font-semibold', className)} disabled={!hydrated}
        aria-label={workspace ? tr("切换项目：") + workspace.name : tr("切换项目")}>
        {thumbnail && workspace && <ProjectArchiveThumbnail project={{ id: workspace.id, path: workspace.project_path }} className="size-6 shrink-0 rounded-control" />}
        <span className="min-w-0 flex-1 truncate text-left">{workspace?.name ?? tr("项目")}</span>
        <ChevronDown aria-hidden="true" />
      </Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" className="max-h-[65dvh] min-w-52 max-w-[calc(100vw-2rem)] overflow-y-auto">
      {ordered.map(item => <DropdownMenuItem key={item.id} title={item.project_path || item.name}
        aria-current={item.id === activeId ? 'true' : undefined}
        onSelect={() => {
          const store = useWorkspaceStore.getState();
          store.select(item.id);
          if (item.project_path) rememberProjectOpened(item.id);
          useChatStore.getState().restoreWorkspaceSession(item.id);
          onNavigate?.();
          navigate('/chat', { replace: pathname === '/chat' });
        }}>
        <ProjectArchiveThumbnail project={{ id: item.id, path: item.project_path }} className="h-6 w-9" />
        <span className="min-w-0">
          <span className={cn('block truncate', item.id === activeId && 'font-semibold')}>{item.name}</span>
          {item.project_path && <span aria-hidden="true" className="block max-w-52 truncate font-mono text-meta text-text-3">{item.project_path}</span>}
        </span>
      </DropdownMenuItem>)}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => { onNavigate?.(); navigate('/home'); }}>{tr("所有项目")}</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => { onNavigate?.(); useUiStore.getState().setProjectPickerOpen(true); }}>
        <FolderOpen aria-hidden="true" />{tr("打开目录")}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

function WorkspaceModelFooter({ workspaceId, projectPath, taskRunning, drawer, onNavigate }: { workspaceId: string; projectPath: string; taskRunning?: boolean; drawer: boolean; onNavigate?: () => void }) {
  const { models, modelsReady, health } = useBackend();
  const workspaceModel = useWorkspaceStore(state => state.workspaces.find(item => item.id === workspaceId)?.default_model_id);
  const sessionModel = useChatStore(state => state.sessions.find(item => item.id === state.activeId && sessionWorkspaceId(item) === workspaceId)?.modelId ?? '');
  const generating = useGenerationStore(state => state.active?.workspaceId === workspaceId);
  const running = generating || taskRunning;
  const { engines, isPending } = useLocalEngines(projectPath, modelsReady);
  const model = selectedChatModel(models, sessionModel, workspaceModel);
  const choice = model && localModelChoices([model], engines, model.id).find(item => item.key === modelConnectionKey(model));
  const readiness = chatModelReadiness({ model, choice, modelsReady, scanning: isPending, health });
  const dot = readiness === 'ready' ? 'ok' : readiness === 'offline' ? 'err' : readiness === 'starting' || running ? 'warn' : 'idle';

  return <div className={cn('flex items-center gap-1.5 border-t border-border-seam px-3 py-2.5', !drawer && 'col-start-2 px-2')}>
    <Link to={NOTEBOOK_ROUTES.localModels} onClick={onNavigate} aria-label={tr("模型")} aria-description={[model?.name || model?.model_name, running ? tr("运行中") : model ? readinessLabels[readiness] : tr("未选择模型")].filter(Boolean).join(' · ')}
      className="ns-well group flex min-w-0 flex-1 items-center gap-2 rounded-control border border-border-hairline px-2.5 py-2 hover:border-border-active">
      <Cpu aria-hidden="true" className="size-4 shrink-0 text-text-2" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-label font-semibold" title={model?.name || model?.model_name}>{model?.name || model?.model_name || tr("模型空间")}</span>
        <span className="flex items-center gap-1.5 truncate text-meta text-text-3"><StatusDot status={dot} className="size-1.5" />
          {running ? tr("运行中") : model || !modelsReady ? readinessLabels[readiness] : tr("未选择模型")}</span>
      </span>
      <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 text-text-3 group-hover:text-text-1" />
    </Link>
    {drawer && <Button asChild size="icon-sm" variant="ghost"><Link to={NOTEBOOK_ROUTES.settings} aria-label={tr("设置")} title={tr("设置")} onClick={onNavigate}><Settings aria-hidden="true" /></Link></Button>}
  </div>;
}

export function Sidebar({ onNavigate, drawer = false }: { onNavigate?: () => void; drawer?: boolean }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const projectPath = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId)?.project_path ?? '');
  const runs = useQuery({
    ...workspaceTaskPageQuery(workspaceId),
    enabled: workspaceReady && Boolean(workspaceId),
    refetchInterval: 6500,
  });
  const { toast } = useToast();
  const [confirmDelete, setConfirmDelete] = useState<string>();
  const [rename, setRename] = useState<{id:string; title:string}>();
  const [invalidTitle, setInvalidTitle] = useState(false);
  const revision = useSyncExternalStore(subscribeDeletions, () => deletionRevision);
  useEffect(() => {
    window.addEventListener('pagehide', commitPendingChatDeletes);
    return () => window.removeEventListener('pagehide', commitPendingChatDeletes);
  }, []);
  function requestDelete(id: string) {
    if (useGenerationStore.getState().active?.sessionId === id) setConfirmDelete(id);
    else queueDelete(id);
  }
  function queueDelete(id: string) {
    const chat = useChatStore.getState();
    const session = chat.sessions.find(s => s.id === id);
    if (!session || pendingDeletions.has(id)) return;
    pendingDeletions.set(id, setTimeout(() => finishDelete(id, true), 5000));
    const wasActive = chat.activeId === id;
    if (wasActive) {
      const next = chat.sessions.find(s => sessionWorkspaceId(s) === sessionWorkspaceId(session) && !pendingDeletions.has(s.id));
      if (next) chat.setActive(next.id);
      else { useChatStore.setState({ activeId: null }); useWorkspaceStore.getState().rememberChat(sessionWorkspaceId(session), null); }
    }
    const after = useChatStore.getState().activeId;
    changedDeletions();
    toast(tr("已移除「{0}」", session.title), 'info', { label: tr("撤销"), duration: 5000, onClick: () => {
      if (!pendingDeletions.has(id)) return;
      finishDelete(id, false);
      if (wasActive && useChatStore.getState().activeId === after) useChatStore.getState().setActive(id);
    } });
  }
  const page = workspaceReady && !runs.isError ? runs.data : undefined;
  const pendingRuns = usePendingRuns(workspaceId, projectPath, page?.approvalsComplete ? page.activity : page?.runs, true, page?.approvalsComplete)?.length;
  const taskRunning = (page?.activity ?? page?.runs)?.some(run => run.project?.path === projectPath && run.status === 'running');
  const ready = useChatPersistence(state => state.ready);
  const activeId = useChatStore(state => state.activeId);
  const allSessions = useChatStore(selectSessionList);
  const running = useGenerationStore(state => state.active?.workspaceId === workspaceId ? state.active.sessionId : null);
  const sessions = useMemo(() => sessionsInWorkspace(allSessions, workspaceId)
    .filter(session => !pendingDeletions.has(session.id) && (session.messages.length || session.id === activeId)).sort((left, right) => right.updatedAt - left.updatedAt),
  [allSessions, workspaceId, activeId, revision]);

  function showThread(id: string) {
    useChatStore.getState().setActive(id);
    onNavigate?.();
    navigate('/chat', { replace: pathname === '/chat' });
  }

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const groups = [
    { name: tr("今天"), sessions: sessions.filter(session => session.updatedAt >= today) },
    { name: tr("更早"), sessions: sessions.filter(session => session.updatedAt < today) },
  ];

  return <aside aria-label={tr("项目与会话")} className={cn('ns-shell ns-paper ns-navigation h-full min-h-0 shrink-0 flex-col', drawer ? 'flex w-full' : 'hidden w-[248px] border-r border-border-seam lg:flex')}>
    {drawer && <div className="border-b border-border-seam px-3 py-2 pr-11"><ProjectSwitcher className="w-full" thumbnail onNavigate={onNavigate} /></div>}
    <nav aria-label={tr("主导航")} className={cn('min-h-0 flex-1', drawer ? 'flex flex-col' : 'grid grid-cols-[56px_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto]')}>
      <div className={drawer ? 'grid gap-1 p-3' : 'row-span-2 flex flex-col items-center gap-2 overflow-y-auto border-r border-border-hairline py-3'}>
        {views.map(({ label, to, icon: Icon, end }) => {
          const count = to === NOTEBOOK_ROUTES.tasks ? pendingRuns : undefined;
          const description = count ? count + (" " + tr("个待审批任务")) : undefined;
          return <SidebarItem key={to} to={to} end={end} iconOnly={!drawer} icon={<Icon aria-hidden="true" />}
            description={description} onNavigate={onNavigate} accessory={count ? <Badge variant={drawer ? 'pending' : 'destructive'}
              className={drawer ? 'px-1.5 py-0' : 'absolute -top-1 -right-1 h-4 min-w-4 rounded-pill px-1 py-0 text-[10px]'}
              aria-label={description}>{count > 99 && !drawer ? '99+' : count}</Badge> : null}>{label}</SidebarItem>;
        })}
        {!drawer && <div className="mt-auto pt-2">
          <SidebarItem to={NOTEBOOK_ROUTES.settings} iconOnly icon={<Settings aria-hidden="true" />}>{tr("设置")}</SidebarItem>
        </div>}
      </div>
      <section aria-label={tr("最近对话")} className={cn('flex min-h-0 flex-1 flex-col', drawer ? 'border-t border-border-seam px-3' : 'px-2 pt-1')}>
        <div className="flex items-center justify-between gap-2 pt-2 pb-1 pl-2">
          <h2 className="text-label font-medium text-text-2">{tr("最近对话")}</h2>
          <Button variant="ghost" size="icon-sm" type="button" disabled={!ready || !workspaceReady} aria-label={tr("新建对话")} title={tr("新建对话")}
            onClick={() => { const id = useChatStore.getState().newSession(); if (id) showThread(id); }}><Plus aria-hidden="true" /></Button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pb-3">
          {ready && !sessions.length && <p className="px-2 py-1 text-label text-text-3">{tr("还没有对话。")}</p>}
          {groups.filter(group => group.sessions.length > 0).map(group => <div key={group.name}>
            <h3 className="px-2 py-1 text-meta text-text-3">{group.name}</h3>
            <ul aria-label={group.name} className="space-y-0.5">{group.sessions.map(session => <li key={session.id} className={cn('group relative flex items-center rounded-control transition-colors duration-(--motion-fast) hover:bg-secondary focus-within:bg-secondary', pathname === '/chat' && session.id === activeId && 'ns-lightguide ns-active-wash')}>
            <button type="button" aria-label={(tr("打开会话") + " ") + session.title} aria-current={pathname === '/chat' && session.id === activeId ? 'true' : undefined}
              title={session.title} className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-control px-2 text-left text-ui text-text-2 aria-current:font-medium aria-current:text-text-1 lg:group-hover:pr-16 lg:group-focus-within:pr-16"
              onClick={() => showThread(session.id)}>
              <span className="min-w-0 flex-1 truncate">{session.title}</span>
              {running === session.id && <><StatusDot status="warn" className="size-1.5" /><span className="sr-only">{tr("运行中")}</span></>}
            </button>
            <div className="flex shrink-0 pr-0.5 lg:absolute lg:right-0 lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100">
              <Button type="button" variant="ghost" size="icon-sm" aria-label={(tr("重命名会话") + " ") + session.title}
                onClick={() => {setRename({id:session.id,title:session.title}); setInvalidTitle(false);}}><Pencil aria-hidden="true" /></Button>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={(tr("删除会话") + " ") + session.title}
                onClick={() => requestDelete(session.id)}><Trash2 aria-hidden="true" /></Button>
            </div>
          </li>)}</ul></div>)}
        </div>
      </section>
      <WorkspaceModelFooter taskRunning={taskRunning} workspaceId={workspaceId} projectPath={projectPath} drawer={drawer} onNavigate={onNavigate} />
    </nav>
    <Dialog open={!!rename} onOpenChange={open => { if (!open) setRename(undefined); }}>
      {rename && <DialogContent><DialogTitle>{tr("重命名会话")}</DialogTitle><DialogDescription>{tr("请输入 1–120 个字符。")}</DialogDescription>
        <form onSubmit={event => {event.preventDefault(); if (useChatStore.getState().renameSession(rename.id, rename.title)) setRename(undefined); else setInvalidTitle(true);}}>
          <Input autoFocus aria-label={tr("会话标题")} aria-invalid={invalidTitle} value={rename.title} onChange={event => {setRename({...rename,title:event.target.value});setInvalidTitle(false);}} />
          {invalidTitle && <p role="alert">{tr("请输入 1–120 个字符。")}</p>}
          <DialogFooter><Button type="button" variant="outline" onClick={()=>setRename(undefined)}>{tr("取消")}</Button><Button type="submit">{tr("保存会话标题")}</Button></DialogFooter>
        </form></DialogContent>}
    </Dialog>
    <Dialog open={!!confirmDelete} onOpenChange={open => { if (!open) setConfirmDelete(undefined); }}>
      {confirmDelete && <DialogContent><DialogTitle>{tr("停止生成并删除会话？")}</DialogTitle><DialogDescription>{tr("当前会话正在生成回复。删除后有五秒可以撤销。")}</DialogDescription>
        <DialogFooter><Button type="button" variant="outline" onClick={()=>setConfirmDelete(undefined)}>{tr("取消")}</Button><Button type="button" onClick={()=>{
          if (useGenerationStore.getState().active?.sessionId === confirmDelete) void cancelGeneration();
          queueDelete(confirmDelete); setConfirmDelete(undefined);
        }}>{tr("停止并删除")}</Button></DialogFooter></DialogContent>}
    </Dialog>
  </aside>;
}
