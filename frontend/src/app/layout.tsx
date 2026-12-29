import { tr, localizeLabels } from '../lib/language.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Cpu, FolderOpen, Menu, MessageSquare, PanelRight, Settings } from 'lucide-react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { isTauri } from '@tauri-apps/api/core';
import { ProjectPickerDialog } from '@/components/workbench/ProjectPickerDialog';
import { SourceEvidence } from '@/components/CodeLensEvidence';
import { desktopInspectorSlot, desktopNavigationSlot } from '@/components/DesktopTitleBar';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { AppShell } from '@/components/workbench/AppShell';
import { Inspector, InspectorContext, type Inspection } from '@/components/workbench/Inspector';
import { Sidebar } from '@/components/workbench/Sidebar';
import { SidebarItem } from '@/components/workbench/SidebarItem';
import { isSourceLocation } from '@/features/codelens/source-tree';
import { useChatStore } from '@/features/chat/chat-store';
import { rememberProjectOpened } from '@/features/home/project-open-history';
import type { SourceLocation } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useUiStore, type RouteId } from '@/stores/ui-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { MODEL_NAV_ITEMS, NOTEBOOK_ROUTES } from './notebook-routes';

const settingSections = localizeLabels([
  { hash: '#chat-backup', label: '会话备份' },
  { hash: '#app-update', label: '软件更新' },
  { hash: '#app-info', label: '应用信息' },
]);

function ToolSidebar({ model, drawer = false, onNavigate }: { model: boolean; drawer?: boolean; onNavigate?: () => void }) {
  const { hash } = useLocation();
  const navigation = <nav aria-label={tr("主导航")} className={drawer ? 'grid gap-1 border-t border-border-soft p-3'
    : 'row-span-2 flex flex-col items-center gap-2 overflow-y-auto border-r border-border-hairline py-3'}>
    <SidebarItem iconOnly={!drawer} icon={<FolderOpen aria-hidden="true" />} to={NOTEBOOK_ROUTES.home} onNavigate={onNavigate}>{tr("项目")}</SidebarItem>
    <SidebarItem iconOnly={!drawer} icon={<MessageSquare aria-hidden="true" />} to={NOTEBOOK_ROUTES.chat} onNavigate={onNavigate}>{tr("对话")}</SidebarItem>
    <div className={drawer ? undefined : 'mt-auto pt-2'}>
      {model ? <SidebarItem iconOnly={!drawer} icon={<Settings aria-hidden="true" />} to={NOTEBOOK_ROUTES.settings} onNavigate={onNavigate}>{tr("设置")}</SidebarItem>
        : <SidebarItem iconOnly={!drawer} icon={<Cpu aria-hidden="true" />} to={NOTEBOOK_ROUTES.localModels} onNavigate={onNavigate}>{tr("模型")}</SidebarItem>}
    </div>
  </nav>;
  return <aside aria-label={model ? tr("模型") : tr("设置")} className={cn('ns-shell ns-paper ns-navigation h-full min-h-0 shrink-0', drawer ? 'flex w-full flex-col'
    : 'hidden w-[248px] grid-cols-[56px_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] border-r border-border-seam lg:grid')}>
    {!drawer && navigation}
    <h2 className="border-b border-border-soft px-5 py-4 text-view font-semibold">{model ? tr("模型") : tr("设置")}</h2>
    <div className="min-h-0 flex-1 overflow-y-auto p-3">
      <nav aria-label={model ? tr("模型导航") : tr("设置导航")} className="grid gap-1">
        {model ? MODEL_NAV_ITEMS.map(item => <SidebarItem key={item.to} to={item.to} onNavigate={onNavigate}>{item.label}</SidebarItem>) : <>
          <SidebarItem to="/settings" end onNavigate={onNavigate}>{tr("应用设置")}</SidebarItem>
          {settingSections.map(section => <Link key={section.hash} to={{ pathname: NOTEBOOK_ROUTES.settings, hash: section.hash }}
            aria-current={hash === section.hash ? 'location' : undefined} onClick={onNavigate}
            className="rounded-control px-3 py-2 text-ui text-text-2 transition-[background-color,color,transform] duration-(--motion-fast) ease-(--motion-ease) hover:bg-secondary hover:text-text-1 active:scale-[0.985] aria-[current=location]:bg-secondary aria-[current=location]:font-medium aria-[current=location]:text-text-1">{section.label}</Link>)}
        </>}
      </nav>
    </div>
    {drawer && navigation}
  </aside>;
}

function readSourceSelection(
  state: { sourceSelection?: { workspaceId?: string; projectPath?: string; location?: SourceLocation } } | null,
  workspaceId: string,
  projectPath: string,
) {
  const selection = state?.sourceSelection;
  const source = selection?.location;
  if (!projectPath || selection?.workspaceId !== workspaceId || selection.projectPath !== projectPath ||
      !isSourceLocation(source)) return undefined;
  return { ...source, end_line: Math.min(source.end_line, source.start_line + 199) };
}

export function AppLayout({ area }: { area: 'project' | 'models' | 'settings' }) {
  const location = useLocation();
  const navigate = useNavigate();
  const projectOpen = useUiStore(state => state.projectPickerOpen);
  const setProjectOpen = useUiStore(state => state.setProjectPickerOpen);
  const setRoute = useUiStore(state => state.setRoute);
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);
  const [toolbarSlots, setToolbarSlots] = useState<{ navigation: HTMLElement | null; inspector: HTMLElement | null }>();
  const [openedInspection, setOpenedInspection] = useState<{ scope: string; view: Inspection }>();
  const projectPath = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId)?.project_path ?? '');
  const sessionId = useChatStore(state => state.activeId);
  const mobileTrigger = useRef<HTMLButtonElement>(null);
  const inspectorTrigger = useRef<HTMLButtonElement>(null);
  const priorFocus = useRef<HTMLElement | null>(null);
  const { pathname } = location;
  const project = area === 'project';
  const model = area === 'models';
  const threadView = pathname === NOTEBOOK_ROUTES.chat || pathname === NOTEBOOK_ROUTES.tasks && new URLSearchParams(location.search).get('task') === 'new';
  const source = workspaceReady && pathname === NOTEBOOK_ROUTES.sources ? readSourceSelection(location.state, workspaceId, projectPath) : undefined;
  const inspectorScope = JSON.stringify([
    workspaceId, projectPath, pathname, location.search, threadView ? sessionId : null, source ? location.key : null,
  ]);
  const panelName = project ? tr("项目与会话") : model ? tr("模型导航") : tr("设置导航");

  useEffect(() => {
    setToolbarSlots({ navigation: document.getElementById(desktopNavigationSlot), inspector: document.getElementById(desktopInspectorSlot) });
  }, []);

  const restoreInspectorFocus = useCallback(() => {
    const element = priorFocus.current;
    if (element?.isConnected && element !== document.body) element.focus();
    else if (inspectorTrigger.current?.isConnected) inspectorTrigger.current.focus();
  }, []);

  const openInspector = useCallback(() => {
    priorFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setInspectorOpen(true);
    setFocusRequest(value => value + 1);
  }, []);

  const closeInspector = useCallback(() => {
    setInspectorOpen(false);
    restoreInspectorFocus();
  }, [restoreInspectorFocus]);

  const openInspection = useCallback((view: Inspection, trigger?: HTMLElement) => {
    openInspector();
    if (trigger) priorFocus.current = trigger;
    setOpenedInspection({ scope: inspectorScope, view });
  }, [inspectorScope, openInspector]);
  const inspectorController = useMemo(() => ({ openInspection }), [openInspection]);

  useEffect(() => {
    setOpenedInspection(current => current?.scope === inspectorScope ? current : undefined);
  }, [inspectorScope]);

  useEffect(() => {
    if (!source) return;
    openInspector();
  }, [location.key, source?.file, openInspector]);

  useEffect(() => {
    const route: RouteId = pathname === NOTEBOOK_ROUTES.memory ? 'nebula' : pathname === NOTEBOOK_ROUTES.sources ? 'codelens'
      : pathname === NOTEBOOK_ROUTES.runtimeStatus ? 'devops' : model ? 'gateway' : project ? 'assistant' : 'settings';
    setRoute(route);
    setMobileNavOpen(false);
    if (!project) setInspectorOpen(false);
  }, [pathname, model, project, setRoute]);

  useEffect(() => {
    if (!project) return;
    const shortcuts = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.shiftKey || event.altKey || event.ctrlKey === event.metaKey) return;
      if (event.key !== '\\' && event.code !== 'Backslash') return;
      const modal = document.activeElement?.closest('[role=dialog]');
      if (modal && !modal.hasAttribute('data-inspector-dialog')) return;
      event.preventDefault();
      if (inspectorOpen) closeInspector();
      else openInspector();
    };
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, [project, inspectorOpen, closeInspector, openInspector]);

  useEffect(() => {
    if (!workspaceReady || !isTauri()) return;
    const shortcuts = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.shiftKey || event.altKey || event.ctrlKey === event.metaKey || event.key.toLowerCase() !== 'o') return;
      event.preventDefault();
      setProjectOpen(true);
    };
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, [workspaceReady, setProjectOpen]);

  const closeMobile = () => setMobileNavOpen(false);
  const toolbar = <>
    {toolbarSlots?.navigation && createPortal(<Button ref={mobileTrigger} variant="ghost" size="icon-sm" className="size-7 lg:hidden"
      aria-label={tr("打开") + panelName} title={panelName} onClick={() => setMobileNavOpen(true)}>
      <Menu aria-hidden="true" />
    </Button>, toolbarSlots.navigation)}
    {project && toolbarSlots?.inspector && createPortal(
      <Button ref={inspectorTrigger} variant="ghost" size="sm" className="size-7 px-0 lg:w-auto lg:px-1.5" aria-pressed={inspectorOpen} aria-keyshortcuts="Control+Backslash"
        title={tr("检查器 · Ctrl+\\")}
        aria-label={inspectorOpen ? tr("收起检查器") : tr("打开检查器")} onClick={inspectorOpen ? closeInspector : openInspector}>
        <PanelRight aria-hidden="true" /><Kbd aria-hidden="true" className="hidden lg:inline-flex">Ctrl+\</Kbd>
      </Button>, toolbarSlots.inspector)}
    <Dialog open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
      {mobileNavOpen && <DialogContent className="inset-y-0 top-0 left-0 flex h-dvh max-h-none w-full max-w-[280px] translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-y-0 border-l-0 p-0 lg:hidden"
        onCloseAutoFocus={event => { event.preventDefault(); mobileTrigger.current?.focus(); }}>
        <DialogTitle className="sr-only">{panelName}</DialogTitle>
        <DialogDescription className="sr-only">{tr("选择要打开的页面。")}</DialogDescription>
        {project ? <Sidebar drawer onNavigate={closeMobile} /> : <ToolSidebar drawer model={model} onNavigate={closeMobile} />}
      </DialogContent>}
    </Dialog>
  </>;

  return <InspectorContext.Provider value={inspectorController}><AppShell
    sidebar={project ? <Sidebar /> : <ToolSidebar model={model} />}
    toolbar={toolbar}
    inspector={project && <Inspector open={inspectorOpen} focusRequest={focusRequest} onClose={closeInspector} restoreFocus={restoreInspectorFocus} inspection={openedInspection?.scope === inspectorScope ? openedInspection.view : source ? {
      title: source.file,
      description: tr("第 {0} 至 {1} 行", source.start_line, source.end_line),
      projectDirectory: projectPath,
      content: <SourceEvidence key={location.key + workspaceId} workspaceId={workspaceId} location={source} focusCited />,
    } : undefined} />}
  >
    <Outlet />
    <ProjectPickerDialog open={projectOpen} onOpenChange={setProjectOpen} onProjectSaved={() => {
      const state = useWorkspaceStore.getState();
      if (state.workspaces.find(item => item.id === state.activeId)?.project_path) rememberProjectOpened(state.activeId);
      navigate(NOTEBOOK_ROUTES.chat, { replace: pathname === NOTEBOOK_ROUTES.chat });
    }} />
  </AppShell></InspectorContext.Provider>;
}
