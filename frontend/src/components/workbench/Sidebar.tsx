import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/components/ui/toast';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bookmark, ChevronDown, FolderOpen, ListTodo, MessageSquare, Files, Plus, Pencil, Trash2 } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { workspaceApprovalQuery } from '@/features/chat/approval-query';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useChatPersistence, useChatStore } from '@/features/chat/chat-store';
import { sessionWorkspaceId, sessionsInWorkspace } from '@/features/chat/chat-backup';
import { cancelGeneration, useGenerationStore } from '@/features/chat/chat-runtime';
import { sortRecentWorkspaces } from '@/features/chat/workspace-recency';
import { rememberProjectOpened } from '@/features/home/project-open-history';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { SidebarItem } from './SidebarItem';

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


const views = [
  { label: '对话', to: '/chat', icon: MessageSquare, end: true },
  { label: '任务', to: '/chat/tasks', icon: ListTodo },
  { label: '记忆', to: '/chat/memory', icon: Bookmark },
  { label: '资料', to: '/chat/sources', icon: Files },
];

export function ProjectSwitcher({ onNavigate, className }: { onNavigate?: () => void; className?: string }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const workspaces = useWorkspaceStore(state => state.workspaces);
  const activeId = useWorkspaceStore(state => state.activeId);
  const recentIds = useWorkspaceStore(state => state.recentProjectIds);
  const hydrated = useWorkspaceStore(state => state.hydrated);
  const sessions = useChatStore(state => state.sessions);
  const workspace = workspaces.find(item => item.id === activeId);
  const ordered = useMemo(() => sortRecentWorkspaces(workspaces, sessions, activeId, recentIds), [workspaces, sessions, activeId, recentIds]);

  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" className={cn('min-w-0 justify-start font-semibold', className)} disabled={!hydrated}
        aria-label={workspace ? '切换项目：' + workspace.name : '切换项目'}>
        <span className="min-w-0 flex-1 truncate text-left">{workspace?.name ?? '项目'}</span>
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
        <span className={item.id === activeId ? 'font-semibold' : undefined}>{item.name}</span>
      </DropdownMenuItem>)}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => { onNavigate?.(); navigate('/home'); }}>所有项目</DropdownMenuItem>
      <DropdownMenuItem onSelect={() => { onNavigate?.(); useUiStore.getState().setProjectPickerOpen(true); }}>
        <FolderOpen aria-hidden="true" />打开目录
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>;
}

export function Sidebar({ onNavigate, drawer = false }: { onNavigate?: () => void; drawer?: boolean }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const projectPath = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId)?.project_path ?? '');
  const approvals = useQuery({
    ...workspaceApprovalQuery(workspaceId, projectPath),
    enabled: workspaceReady && Boolean(projectPath),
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
    toast(`已移除「${session.title}」`, 'info', { label: '撤销', duration: 5000, onClick: () => {
      if (!pendingDeletions.has(id)) return;
      finishDelete(id, false);
      if (wasActive && useChatStore.getState().activeId === after) useChatStore.getState().setActive(id);
    } });
  }
  const pendingRuns = approvals.isError ? undefined : approvals.data?.length;
  const ready = useChatPersistence(state => state.ready);
  const activeId = useChatStore(state => state.activeId);
  const allSessions = useChatStore(state => state.sessions);
  const running = useGenerationStore(state => state.active?.workspaceId === workspaceId ? state.active.sessionId : null);
  const sessions = useMemo(() => sessionsInWorkspace(allSessions, workspaceId)
    .filter(session => !pendingDeletions.has(session.id) && (session.messages.length || session.id === activeId)).sort((left, right) => right.updatedAt - left.updatedAt),
  [allSessions, workspaceId, activeId, revision]);

  function showThread(id: string) {
    useChatStore.getState().setActive(id);
    onNavigate?.();
    navigate('/chat', { replace: pathname === '/chat' });
  }

  return <aside aria-label="项目与会话" className={cn('h-full min-h-0 shrink-0 flex-col bg-bg-panel', drawer ? 'flex w-full' : 'hidden w-60 border-r border-border-soft lg:flex')}>
    <div className="border-b border-border-soft p-3">
      <ProjectSwitcher className="w-full" onNavigate={onNavigate} />
    </div>
    <nav aria-label="主导航" className="flex min-h-0 flex-1 flex-col">
      <div className="grid gap-1 p-3">
        {views.map(({ label, to, icon: Icon, end }) => <SidebarItem key={to} to={to} end={end} icon={<Icon aria-hidden="true" />} onNavigate={onNavigate}
          accessory={to === '/chat/tasks' && Boolean(pendingRuns) && <Badge variant="pending" className="px-1.5 py-0" aria-label={pendingRuns + ' 个待审批任务'}>{pendingRuns}</Badge>}>{label}</SidebarItem>)}
      </div>
      <section aria-label="最近对话" className="flex min-h-0 flex-1 flex-col border-t border-border-soft px-3">
        <div className="flex items-center justify-between gap-2 pt-2 pb-1 pl-2">
          <h2 className="text-label font-medium text-text-2">最近对话</h2>
          <Button variant="ghost" size="icon-sm" type="button" disabled={!ready || !workspaceReady} aria-label="新建对话" title="新建对话"
            onClick={() => { const id = useChatStore.getState().newSession(); if (id) showThread(id); }}><Plus aria-hidden="true" /></Button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto pb-3">
          {ready && !sessions.length && <p className="px-2 py-1 text-label text-text-3">还没有对话。</p>}
          {sessions.map(session => <div key={session.id} className="group flex items-center gap-1 rounded-control hover:bg-secondary focus-within:bg-secondary">
            <button type="button" aria-label={'打开会话 ' + session.title} aria-current={pathname === '/chat' && session.id === activeId ? 'true' : undefined}
              title={session.title} className="flex min-h-8 min-w-0 flex-1 items-center gap-1 rounded-control px-2 text-left text-ui text-text-2 aria-current:font-medium aria-current:text-text-1"
              onClick={() => showThread(session.id)}>
              <span className="min-w-0 flex-1 truncate">{session.title}</span>
              {running === session.id && <span className="shrink-0 text-meta text-text-3">运行中</span>}
            </button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={'重命名会话 ' + session.title}
              className="lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100"
              onClick={() => {setRename({id:session.id,title:session.title}); setInvalidTitle(false);}}><Pencil aria-hidden="true" /></Button>
            <Button type="button" variant="ghost" size="icon-sm" aria-label={'删除会话 ' + session.title}
              className="lg:opacity-0 lg:group-hover:opacity-100 lg:group-focus-within:opacity-100"
              onClick={() => requestDelete(session.id)}><Trash2 aria-hidden="true" /></Button>
          </div>)}
        </div>
      </section>
      <div className="grid gap-1 border-t border-border-soft p-3">
        <SidebarItem to="/models/local" onNavigate={onNavigate}>模型</SidebarItem>
        <SidebarItem to="/settings" onNavigate={onNavigate}>设置</SidebarItem>
      </div>
    </nav>
    <Dialog open={!!rename} onOpenChange={open => { if (!open) setRename(undefined); }}>
      {rename && <DialogContent><DialogTitle>重命名会话</DialogTitle><DialogDescription>请输入 1–120 个字符。</DialogDescription>
        <form onSubmit={event => {event.preventDefault(); if (useChatStore.getState().renameSession(rename.id, rename.title)) setRename(undefined); else setInvalidTitle(true);}}>
          <Input autoFocus aria-label="会话标题" aria-invalid={invalidTitle} value={rename.title} onChange={event => {setRename({...rename,title:event.target.value});setInvalidTitle(false);}} />
          {invalidTitle && <p role="alert">请输入 1–120 个字符。</p>}
          <DialogFooter><Button type="button" variant="outline" onClick={()=>setRename(undefined)}>取消</Button><Button type="submit">保存会话标题</Button></DialogFooter>
        </form></DialogContent>}
    </Dialog>
    <Dialog open={!!confirmDelete} onOpenChange={open => { if (!open) setConfirmDelete(undefined); }}>
      {confirmDelete && <DialogContent><DialogTitle>停止生成并删除会话？</DialogTitle><DialogDescription>当前会话正在生成回复。删除后有五秒可以撤销。</DialogDescription>
        <DialogFooter><Button type="button" variant="outline" onClick={()=>setConfirmDelete(undefined)}>取消</Button><Button type="button" onClick={()=>{
          if (useGenerationStore.getState().active?.sessionId === confirmDelete) void cancelGeneration();
          queueDelete(confirmDelete); setConfirmDelete(undefined);
        }}>停止并删除</Button></DialogFooter></DialogContent>}
    </Dialog>
  </aside>;
}
