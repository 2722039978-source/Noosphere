import { language, tr } from '../../lib/language.ts';
import { observeVisibility, workbenchHidden } from '@/lib/workbench-visibility';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, Bookmark, Cpu, FolderOpen, ListTodo, MessageSquare, Settings } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { ArchiveConsole } from './ArchiveConsole';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useBackend } from '@/hooks/useBackend';
import { api, errMessage, type ModelConfig, type Workspace } from '@/lib/api';
import { useExperienceStore } from '@/stores/experience-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { usePendingRuns } from '@/features/chat/approval-query';
import { chooseWorkspaceSession, sortRecentWorkspaces } from '@/features/chat/workspace-recency';
import { TASK_PAGE_SIZE, workspaceTaskPageQuery } from '@/features/chat/workspace-run-query';
import { selectSessionList, useChatPersistence, useChatStore } from '@/features/chat/chat-store';
import { isLocalModel } from '@/features/gateway/local-model-match';
import { useArchiveReturn } from '@/app/ArchiveReturn';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { useStartupHolding, useStartupRevealCount } from '@/app/startup-readiness';
import { stageWorkspaceHandoff } from '@/app/WorkspaceHandoff';
import { preloadWorkspace } from '@/app/workspace-loaders';
import { ArchivePoster } from './ArchiveFallback';
import { readArchiveLayout, saveArchiveLayout } from './archive-preference';
import { projectOpenedAt, rememberProjectOpened } from './project-open-history';
import { ARCHIVE_MOTION, ARCHIVE_VISIBLE_PROJECTS, ARCHIVE_ZOOM, type ArchiveLayout, type ProjectArchiveCard, type ProjectArchiveTransition } from './scene/project-archive';

function UnavailableArchive({ onFailure }: { onFailure: () => void }) {
  useEffect(onFailure, [onFailure]);
  return <></>;
}

const ArchiveCanvas = lazy(() => import('./ArchiveCanvas').catch(() => ({ default: UnavailableArchive })));
const ModelConnectionWizard = lazy(() => import('@/features/gateway/ModelConnectionWizard')
  .then(module => ({ default: module.ModelConnectionWizard })));
const dateFormats = {
  'zh-CN': new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' }),
  en: new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short' }),
};
const OPEN_TRANSFER_MS = ARCHIVE_MOTION.transferMs;
const OPEN_TOTAL_MS = OPEN_TRANSFER_MS + 200;

interface CardFacts {
  path: string;
  taskCount?: number;
  memoryCount?: number;
  pendingApprovalCount?: number;
  running?: boolean;
}

interface OpeningProject {
  id: string;
  kind: 'printing' | 'opening';
  startedAt: number;
  requestedAt: string;
  newlyCreated: boolean;
}

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

function RecentProject({ workspace, ordinal, title, chatReady, threadCount, openedAt, selected, onWall, reportFacts, onSelect, onOpen, onMove, onHover, onFocus }: {
  workspace: Workspace;
  ordinal: number;
  title: string | undefined;
  chatReady: boolean;
  threadCount?: number;
  openedAt: string | undefined;
  selected: boolean;
  onWall: boolean;
  reportFacts: (id: string, facts: CardFacts) => void;
  onSelect: () => void;
  onOpen: () => void;
  onMove: (key: string) => void;
  onHover: (id?: string) => void;
  onFocus: (id?: string) => void;
}) {
  const row = useRef<HTMLLIElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!row.current || visible) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setVisible(true);
    });
    observer.observe(row.current);
    return () => observer.disconnect();
  }, [visible]);

  const enabled = visible || onWall;
  const memory = useQuery({
    queryKey: ['notebook-memory-count', workspace.id, workspace.project_path],
    queryFn: async () => {
      const result = await api.countKnowledge(workspace.id);
      if ('count' in result) {
        return result.workspace_id === workspace.id && result.project_path === workspace.project_path &&
          Number.isSafeInteger(result.count) && result.count >= 0 ? result.count : null;
      }
      const { memories } = result;
      if (!Array.isArray(memories)) return null;
      return memories.filter(memory => memory.workspace_id === workspace.id &&
        (memory.source?.project_path ?? '') === workspace.project_path).length;
    },
    enabled,
    retry: false,
  });
  const tasks = useQuery({
    ...workspaceTaskPageQuery(workspace.id),
    enabled,
    retry: false,
    refetchInterval: onWall ? 6500 : false,
  });
  const path = workspace.project_path;
  const page = enabled && !tasks.isError ? tasks.data : undefined;
  const approvals = usePendingRuns(workspace.id, path, page?.approvalsComplete ? page.activity : page?.runs, onWall, page?.approvalsComplete);
  const pending = approvals?.length;
  const memoryCount = memory.data ?? undefined;
  const taskCount = page && !page.nextCursor && (page.activity || page.runs.length < TASK_PAGE_SIZE) &&
    page.runs.every(run => run.project) ? page.runs.filter(run => run.project?.path === path).length : undefined;
  const running = (page?.activity ?? page?.runs)?.some(run => run.project?.path === path && run.status === 'running');

  useEffect(() => {
    reportFacts(workspace.id, { path, taskCount, memoryCount, pendingApprovalCount: pending, running });
  }, [workspace.id, path, taskCount, memoryCount, pending, running, reportFacts]);

  return (
    <li ref={row}>
      <Button variant="ghost" type="button" data-project-row={workspace.id} title={workspace.name}
        data-project-signal={pending ? 'approval' : running ? 'running' : undefined}
        aria-pressed={selected} onClick={onSelect} onDoubleClick={onOpen}
        onPointerEnter={() => onHover(workspace.id)} onPointerLeave={() => onHover()}
        onFocus={() => onFocus(workspace.id)} onBlur={() => onFocus()}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            onOpen();
          } else if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            onMove(event.key);
          }
        }}
        className="ns-recent-project">
        <span aria-hidden="true" className="ns-row-index">{String(ordinal).padStart(2, '0')}</span>
        <span className="ns-row-info">
          <span className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
            <span className="ns-row-title min-w-0 flex-1 truncate font-semibold">{workspace.name}</span>
            {!!pending && <Badge variant="pending">{pending} {tr("待审批任务")}</Badge>}
            {!pending && running && <Badge variant="info">{tr("运行中")}</Badge>}
            {selected && <ArrowUpRight aria-hidden="true" />}
          </span>
          <code className="ns-row-path truncate" title={workspace.project_path}>{workspace.project_path}</code>
          <span className="ns-row-counts">
            {[{ Icon: MessageSquare, label: tr("对话"), value: threadCount }, { Icon: ListTodo, label: tr("任务"), value: taskCount },
              { Icon: Bookmark, label: tr("记忆"), value: memoryCount }].map(({ Icon, label, value }) =>
              <span key={label} title={label}>
                <Icon aria-hidden="true" /><span className="sr-only">{label} </span>{value ?? '—'}
              </span>)}
            {openedAt && <time className="ml-auto font-mono" dateTime={openedAt} aria-label={(tr("最后打开") + " ") + dateFormats[language()].format(new Date(openedAt))}>{dateFormats[language()].format(new Date(openedAt))}</time>}
          </span>
          <span className={selected && title ? 'truncate text-label' : 'sr-only'}
            title={title}>{title ? (tr("上次对话 ·") + " ") + title : chatReady ? tr("暂无对话") : tr("上次对话 · —")}</span>
        </span>
      </Button>
    </li>
  );
}

function FirstProjectSteps({ model, apiModels, checkingModel, modelError, onRetry, onUse }: {
  model: ModelConfig | undefined;
  apiModels: ModelConfig[];
  checkingModel: boolean;
  modelError: string | null;
  onRetry: () => void;
  onUse: (model: ModelConfig) => Promise<void>;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const choosingApi = useMutation({ mutationFn: onUse });
  return (
    <ol className="flex flex-col gap-4 text-ui" aria-label={tr("首次使用")}>
      <li className="flex flex-col gap-2 border-b border-border-soft pb-4">
        <h2 className="font-semibold">{tr("1. 选择或启动模型")}</h2>
        {model ? <p className="text-text-2">{tr("已选择")} {model.name || model.model_name}</p> : (
          <>
            {modelError ? <p role="alert" className="text-label text-signal">{modelError}</p>
              : <p className="text-text-2">{checkingModel ? tr("正在读取模型…") : tr("选择本机模型，或配置 API 连接。")}</p>}
            <div className="flex flex-wrap gap-2">
              <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
                <DialogTrigger asChild><Button variant="outline" size="sm" type="button" disabled={choosingApi.isPending}>{tr("选择本机模型")}</Button></DialogTrigger>
                <DialogContent className="max-w-3xl">
                  <DialogTitle>{tr("选择本机模型")}</DialogTitle>
                  <DialogDescription>{tr("选择要用于新项目的默认模型。")}</DialogDescription>
                  <Suspense fallback={<p role="status" className="text-text-2">{tr("正在查找本机模型…")}</p>}>
                    <ModelConnectionWizard onUse={async choice => {
                      await onUse(choice);
                      setDialogOpen(false);
                    }} />
                  </Suspense>
                </DialogContent>
              </Dialog>
              <Button variant="link" size="sm" asChild><Link to={NOTEBOOK_ROUTES.apiConnections}>{tr("配置 API")}</Link></Button>
              {modelError && <Button variant="ghost" size="sm" type="button" onClick={onRetry}>{tr("重试读取模型")}</Button>}
            </div>
            {apiModels.length > 0 && (
              <Select value="" disabled={choosingApi.isPending} onValueChange={id => {
                const choice = apiModels.find(item => item.id === id);
                if (choice) choosingApi.mutate(choice);
              }}>
                <SelectTrigger aria-label={tr("选择已配置的 API 模型")} className="max-w-full">
                  <SelectValue placeholder={choosingApi.isPending ? tr("正在选择 API 模型…") : tr("选择已配置的 API 模型")} />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {apiModels.map(choice => <SelectItem key={choice.id} value={choice.id}>{choice.name || choice.model_name}</SelectItem>)}
                  </SelectGroup>
                </SelectContent>
              </Select>
            )}
            {choosingApi.isError && <p role="alert" className="text-label text-signal">{errMessage(choosingApi.error)}</p>}
          </>
        )}
      </li>
      <li className="flex flex-col gap-2">
        <h2 className="font-semibold">{tr("2. 打开目录")}</h2>
        <p className="text-text-2">{model ? tr("选一个本机目录，开始记录项目对话。") : tr("选好模型后，打开要处理的本机目录。")}</p>
      </li>
    </ol>
  );
}

export function HomePage() {
  const navigate = useNavigate();
  const returning = useArchiveReturn();
  const { health, models, modelsReady, modelsError, loadModels } = useBackend();
  const workspaces = useWorkspaceStore(state => state.workspaces);
  const activeId = useWorkspaceStore(state => state.activeId);
  const recentIds = useWorkspaceStore(state => state.recentProjectIds);
  const lastChats = useWorkspaceStore(state => state.lastChatByWorkspace);
  const hydrated = useWorkspaceStore(state => state.hydrated);
  const sessions = useChatStore(selectSessionList);
  const chatReady = useChatPersistence(state => state.ready);
  const graphics = useExperienceStore(state => state.graphics);
  const motionDisabled = useExperienceStore(state => state.motion === 'off');
  const wide = useMedia('(min-width: 64rem)');
  const reduced = useMedia('(prefers-reduced-motion: reduce)') || motionDisabled;
  const [allowCanvas, setAllowCanvas] = useState(false);
  const [sceneReady, setSceneReady] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [failed, setFailed] = useState(false);
  const [autoLow, setAutoLow] = useState(false);
  const [pickedId, setPickedId] = useState<string>();
  const [hoveredId, setHoveredId] = useState<string>();
  const [focusedId, setFocusedId] = useState<string>();
  const [inspecting, setInspecting] = useState(false);
  const [layout, setLayout] = useState(readArchiveLayout);
  const changeLayout = (next: ArchiveLayout) => {
    setLayout(next);
    saveArchiveLayout(next);
  };
  const lastWheelZoom = useRef(-Infinity);
  const [zoomIndex, setZoomIndex] = useState(0);
  const [resetView, setResetView] = useState(0);
  const zoom = useCallback((delta: number) => setZoomIndex(index =>
    Math.max(0, Math.min(ARCHIVE_ZOOM.length - 1, index + delta))), []);
  const reset = useCallback(() => {
    setZoomIndex(0);
    setResetView(value => value + 1);
  }, []);
  const startupRevealCount = useStartupRevealCount();
  const startupHolding = useStartupHolding();
  const [pickedModel, setPickedModel] = useState<ModelConfig>();
  const [openedAt] = useState(projectOpenedAt);
  const [cardFacts, setCardFacts] = useState<Record<string, CardFacts>>({});
  const [openStep, setOpenStep] = useState<OpeningProject>();
  const [returnPlayback, setReturnPlayback] = useState<{ key: string; startedAt: number }>();
  const [returnedKey, setReturnedKey] = useState<string>();
  const indexPanel = useRef<HTMLElement>(null);
  const getIndexInset = useCallback(() => indexPanel.current ? indexPanel.current.offsetWidth + 32 : 0, []);
  const projectList = useRef<HTMLUListElement>(null);
  const openingLock = useRef(false);
  const lastFrame = useRef<string>();
  const focusedReturn = useRef<string>();
  const enableCanvas = wide && graphics !== 'off';

  useEffect(() => {
    if (!enableCanvas) {
      setInspecting(false);
      setAllowCanvas(false);
      setPreparing(false);
      setSceneReady(false);
      setFailed(false);
      return;
    }
    if (startupHolding || allowCanvas) return;
    // Keep a minimized launch off the GPU, and let a quick project open skip
    // the scene import, model decoding and shader warmup altogether.
    let timer: number | undefined;
    const schedule = () => {
      clearTimeout(timer);
      if (!workbenchHidden()) timer = window.setTimeout(() => setAllowCanvas(true), 240);
    };
    schedule();
    const stopVisibility = observeVisibility(schedule);
    return () => {
      clearTimeout(timer);
      stopVisibility();
    };
  }, [enableCanvas, startupHolding, allowCanvas]);

  const workspaceRead = useQuery({
    queryKey: ['launch-workspaces'],
    queryFn: async () => {
      await useWorkspaceStore.getState().refresh();
      return true;
    },
    enabled: health === 'online' && !hydrated,
    retry: false,
  });
  const detectedDirectory = useQuery({
    queryKey: ['launch-directory'],
    queryFn: api.projectLaunchCandidate,
    enabled: hydrated && health === 'online',
    staleTime: Infinity,
    retry: false,
  });
  const projects = useMemo(() => {
    const recent = sortRecentWorkspaces(workspaces.filter(workspace => workspace.project_path.trim()), sessions, activeId, recentIds);
    return recent.sort((left, right) => {
      if (openStep?.newlyCreated && left.id !== right.id) {
        if (left.id === openStep.id) return -1;
        if (right.id === openStep.id) return 1;
      }
      return (Date.parse(openedAt[right.id] ?? '') || 0) - (Date.parse(openedAt[left.id] ?? '') || 0);
    });
  }, [workspaces, sessions, activeId, recentIds, openedAt, openStep?.id, openStep?.newlyCreated]);
  const selected = projects.find(workspace => workspace.id === (pickedId ?? returning?.projectId)) ?? projects[0];
  const model = pickedModel ?? models.find(item => item.is_default && item.enabled !== false);
  const firstProject = hydrated && !projects.length;
  const highQuality = graphics === 'high' || graphics === 'auto' && !autoLow;
  const mountCanvas = enableCanvas && allowCanvas && hydrated && !failed;
  const canTravel = mountCanvas && sceneReady && highQuality && !reduced && !workbenchHidden();
  const selectedIndex = selected ? projects.indexOf(selected) : -1;
  const pageStart = Math.floor(Math.max(selectedIndex, 0) / ARCHIVE_VISIBLE_PROJECTS) * ARCHIVE_VISIBLE_PROJECTS;
  const currentWallProjects = useMemo(() => projects.slice(pageStart, pageStart + ARCHIVE_VISIBLE_PROJECTS), [projects, pageStart]);
  const returnToWall = !openStep && returning && returning.key !== returnedKey && wide &&
    highQuality && !reduced && !failed && selected?.id === returning.projectId &&
    currentWallProjects.some(workspace => workspace.id === returning.projectId) ? returning : undefined;

  const threadCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const session of sessions) {
      if (!session.messages.length) continue;
      const id = session.workspaceId ?? 'local';
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [sessions]);
  const wallProjects = useMemo(() => currentWallProjects.map((workspace, index): ProjectArchiveCard => {
    const facts = cardFacts[workspace.id]?.path === workspace.project_path ? cardFacts[workspace.id] : undefined;
    return {
      id: workspace.id,
      ordinal: pageStart + index + 1,
      name: workspace.name,
      path: workspace.project_path,
      threadCount: chatReady ? threadCounts.get(workspace.id) ?? 0 : undefined,
      taskCount: facts?.taskCount,
      memoryCount: facts?.memoryCount,
      pendingApprovalCount: facts?.pendingApprovalCount,
      running: facts?.running,
      lastOpenedAt: openStep?.id === workspace.id ? openStep.requestedAt : openedAt[workspace.id],
    };
  }), [currentWallProjects, pageStart, cardFacts, openedAt, openStep, chatReady, threadCounts]);

  const reportFacts = useCallback((id: string, next: CardFacts) => setCardFacts(current => {
    const old = current[id];
    if (old?.path === next.path && old.taskCount === next.taskCount && old.memoryCount === next.memoryCount &&
      old.pendingApprovalCount === next.pendingApprovalCount && old.running === next.running) return current;
    return { ...current, [id]: next };
  }), []);

  const focusProject = useCallback((id: string) => {
    const row = [...(projectList.current?.querySelectorAll<HTMLButtonElement>('[data-project-row]') ?? [])]
      .find(element => element.dataset.projectRow === id);
    row?.focus();
    return Boolean(row);
  }, []);

  useEffect(() => {
    if (returning && focusedReturn.current !== returning.key && focusProject(returning.projectId)) {
      focusedReturn.current = returning.key;
    }
  }, [returning, projects, focusProject]);

  useEffect(() => {
    if (!returnToWall || !canTravel || returnPlayback?.key === returnToWall.key) return;
    setReturnPlayback({ key: returnToWall.key, startedAt: performance.now() / 1000 });
  }, [canTravel, returnToWall, returnPlayback?.key]);

  useEffect(() => {
    if (!returnPlayback) return;
    const timer = window.setTimeout(() => setReturnedKey(returnPlayback.key), ARCHIVE_MOTION.returnMs);
    return () => window.clearTimeout(timer);
  }, [returnPlayback]);

  const completeOpen = useCallback((id: string, frame?: string, deadline?: number) => {
    const store = useWorkspaceStore.getState();
    if (!store.workspaces.some(workspace => workspace.id === id && workspace.project_path)) {
      openingLock.current = false;
      setOpenStep(undefined);
      return;
    }
    store.select(id);
    rememberProjectOpened(id);
    useChatStore.getState().restoreWorkspaceSession(id);
    navigate(NOTEBOOK_ROUTES.chat, { state: { archiveHandoff: stageWorkspaceHandoff(frame, deadline) } });
  }, [navigate]);

  const enterWorkspace = useCallback((id: string, newlyCreated = false) => {
    if (openingLock.current) return;
    openingLock.current = true;
    if (newlyCreated) setInspecting(false);
    lastFrame.current = undefined;
    setPickedId(id);
    void preloadWorkspace().catch(() => undefined);
    if (!canTravel || !newlyCreated && !wallProjects.some(card => card.id === id)) {
      completeOpen(id);
      return;
    }
    setOpenStep({
      id,
      kind: newlyCreated ? 'printing' : 'opening',
      startedAt: performance.now() / 1000,
      requestedAt: new Date().toISOString(),
      newlyCreated,
    });
  }, [canTravel, completeOpen, wallProjects]);

  useEffect(() => {
    if (!openStep) return;
    if (!canTravel) {
      completeOpen(openStep.id);
      return;
    }
    const duration = openStep.kind === 'printing' ? ARCHIVE_MOTION.printMs : OPEN_TRANSFER_MS;
    const remaining = Math.max(0, openStep.startedAt * 1000 + duration - performance.now());
    const timer = window.setTimeout(() => {
      if (openStep.kind === 'printing') {
        setOpenStep({ ...openStep, kind: 'opening', startedAt: performance.now() / 1000 });
      } else completeOpen(openStep.id, lastFrame.current, openStep.startedAt * 1000 + OPEN_TOTAL_MS);
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [openStep, canTravel, completeOpen]);

  const opening = useMutation({
    mutationFn: async (detectedPath?: string) => {
      const folder = detectedPath ?? await api.pickProjectFolder();
      if (!folder) return null;
      const known = new Set(useWorkspaceStore.getState().workspaces.filter(workspace => workspace.project_path).map(item => item.id));
      const workspace = await useWorkspaceStore.getState().openProject(folder);
      return { workspace, newlyCreated: !known.has(workspace.id) };
    },
  });

  function openDirectory(path?: string) {
    opening.mutate(path, { onSuccess: result => { if (result) enterWorkspace(result.workspace.id, result.newlyCreated); } });
  }

  async function chooseModel(next: ModelConfig) {
    await api.selectModel({ scope: 'global', workspace_id: useWorkspaceStore.getState().activeId, session_id: '', model_id: next.id });
    setPickedModel(next);
    await loadModels();
  }

  useEffect(() => {
    if (!inspecting) setZoomIndex(0);
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey ||
        document.querySelector('[role="dialog"], [role="menu"]')) return;
      // Project rows handle their own keys. Supply the same shortcuts when
      // the canvas or the page itself has focus, leaving other controls alone.
      if (!inspecting) {
        if (!selected || openingLock.current || startupHolding ||
          event.target !== document.body && !(event.target instanceof HTMLCanvasElement)) return;
        if (event.key === 'Enter') enterWorkspace(selected.id);
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          const next = Math.min(projects.length - 1, Math.max(0, selectedIndex + (event.key === 'ArrowUp' ? -1 : 1)));
          setPickedId(projects[next].id);
          focusProject(projects[next].id);
          event.preventDefault();
        }
        return;
      }
      if (event.key === 'Escape') setInspecting(false);
      if (event.key === '+' || event.key === '=') zoom(1);
      if (event.key === '-') zoom(-1);
      if (event.key === '0') reset();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspecting, reset, zoom, selected, selectedIndex, projects, focusProject, startupHolding, enterWorkspace]);

  function selectProject(id: string, focus = false) {
    if (openingLock.current) return;
    setInspecting(false);
    setPickedId(id);
    if (focus) focusProject(id);
  }

  function moveSelection(index: number, key: string) {
    const nextIndex = key === 'Home' ? 0 : key === 'End' ? projects.length - 1 :
      Math.min(Math.max(0, index + (key === 'ArrowUp' ? -1 : 1)), projects.length - 1);
    const next = projects[nextIndex];
    if (next) selectProject(next.id, true);
  }

  const transition: ProjectArchiveTransition | undefined = openStep ? {
    kind: openStep.kind, id: openStep.id, startedAt: openStep.startedAt,
  } : returnToWall ? {
    kind: 'returning', id: returnToWall.projectId,
    startedAt: returnPlayback?.key === returnToWall.key ? returnPlayback.startedAt : undefined,
  } : undefined;
  const wallState = failed || graphics === 'off' ? 'fallback' : mountCanvas && sceneReady ? 'ready' : 'pending';
  const candidate = typeof detectedDirectory.data === 'string' && detectedDirectory.data.trim()
    && !projects.some(workspace => workspace.project_path === detectedDirectory.data) ? detectedDirectory.data : undefined;
  const openDisabled = !hydrated || opening.isPending || !!openStep || firstProject && !model;

  return (
    <main aria-labelledby="startup-projects-heading" data-archive-transition={transition?.kind ?? 'idle'}
      data-archive-layout={layout} data-surface-quality={highQuality ? 'high' : 'low'} data-inspecting={inspecting} data-zoomed={inspecting && zoomIndex > 0}
      className="ns-project-board ns-paper relative grid min-h-0 flex-1">
      <section ref={indexPanel} className="ns-project-index z-10 flex min-h-0 min-w-0 flex-col">
        <header className="ns-archive-masthead">
          <h1 id="startup-projects-heading">{tr("项目")}<span aria-hidden="true" className="ns-brand-dot">.</span></h1>
          <div>
            <span aria-hidden="true">PROJECT ARCHIVE</span>
            <span aria-label={projects.length + (" " + tr("个项目"))}>{String(projects.length).padStart(2, '0')}</span>
          </div>
        </header>
        <div className="ns-archive-scroll min-h-0 flex-1 overflow-y-auto">
          {!hydrated && (workspaceRead.isError && !workspaceRead.isFetching ? (
            <div className="flex flex-col items-start gap-2">
              <p role="alert" className="text-label text-signal">{errMessage(workspaceRead.error)}</p>
              <Button variant="outline" size="sm" type="button" onClick={() => { void workspaceRead.refetch(); }}>{tr("重试读取项目")}</Button>
            </div>
          ) : <p role="status" className="text-text-2">{health === 'offline' || health === 'error' ? tr("暂时无法读取本机项目。") : tr("正在读取本机项目…")}</p>)}
          {firstProject && <FirstProjectSteps model={model} apiModels={models.filter(item => item.enabled !== false && !isLocalModel(item))}
            checkingModel={health === 'checking' || health === 'online' && !modelsReady}
            modelError={modelsError} onRetry={() => { void loadModels(); }} onUse={chooseModel} />}
          {projects.length > 0 && (
            <ul ref={projectList} aria-label={tr("最近项目")} className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
              {projects.map((workspace, index) => (
                <RecentProject key={workspace.id} workspace={workspace} ordinal={index + 1} chatReady={chatReady}
                  threadCount={chatReady ? threadCounts.get(workspace.id) ?? 0 : undefined}
                  openedAt={openStep?.id === workspace.id ? openStep.requestedAt : openedAt[workspace.id]}
                  title={chatReady ? chooseWorkspaceSession(sessions, workspace.id, lastChats[workspace.id] ?? null, null)?.title : undefined}
                  selected={selected?.id === workspace.id} onWall={mountCanvas && sceneReady && index >= pageStart && index < pageStart + ARCHIVE_VISIBLE_PROJECTS}
                  reportFacts={reportFacts} onSelect={() => selectProject(workspace.id)}
                  onOpen={() => enterWorkspace(workspace.id)} onMove={key => moveSelection(index, key)}
                  onHover={setHoveredId} onFocus={setFocusedId} />
              ))}
            </ul>
          )}
        </div>
        <footer className="ns-archive-footer grid min-w-0 shrink-0 gap-2.5">
          {opening.isError && <p role="alert" className="text-label text-signal">{errMessage(opening.error)}</p>}
          {selected ? (
            <button type="button" disabled={!!openStep} onClick={() => enterWorkspace(selected.id)}
              className="ns-open-workspace group flex h-10 w-full items-stretch overflow-hidden rounded-control bg-primary text-primary-foreground transition-[opacity,transform] duration-(--motion-fast) ease-(--motion-ease) hover:opacity-95 active:scale-[0.985] disabled:pointer-events-none disabled:opacity-50">
              <span className="flex min-w-0 flex-1 items-center gap-2 px-3.5 text-ui font-semibold">
                <span className="truncate">{tr("进入工作区")}</span>
              </span>
              <span aria-hidden="true" className="grid w-10 shrink-0 place-items-center bg-amber text-text-1 transition-colors duration-(--motion-fast) group-hover:bg-primary-hover">
                <ArrowRight className="size-4 stroke-[2] transition-transform duration-(--motion-fast) ease-(--motion-ease) group-hover:translate-x-0.5" />
              </span>
            </button>
          ) : (
            <Button type="button" onClick={() => openDirectory()} disabled={openDisabled} className="w-full justify-between px-3.5">
              <span className="inline-flex items-center gap-2"><FolderOpen aria-hidden="true" />{opening.isPending ? tr("正在打开目录…") : tr("打开目录")}</span>
              <ArrowRight aria-hidden="true" />
            </Button>
          )}
          {candidate && <Button variant="outline" type="button" disabled={openDisabled} onClick={() => openDirectory(candidate)}
            className="h-auto w-full flex-col items-start gap-1 px-3 py-2 text-left">
            <span>{tr("打开检测到的目录")}</span><span className="w-full truncate font-mono text-meta text-text-3" title={candidate}>{candidate}</span>
          </Button>}
          <nav className="flex flex-wrap items-center gap-1.5" aria-label={tr("应用入口")}>
            {selected && <Button variant="outline" size="sm" type="button" onClick={() => openDirectory()} disabled={openDisabled}>
              <FolderOpen aria-hidden="true" />{opening.isPending ? tr("正在打开目录…") : tr("打开目录")}
            </Button>}
            <Button variant="ghost" size="sm" asChild><Link to={NOTEBOOK_ROUTES.localModels}><Cpu aria-hidden="true" />{tr("模型")}</Link></Button>
            <Button variant="ghost" size="sm" asChild><Link to={NOTEBOOK_ROUTES.settings}><Settings aria-hidden="true" />{tr("设置")}</Link></Button>
          </nav>
        </footer>
      </section>
      <div className="ns-project-wall absolute inset-0 hidden min-h-0 min-w-0 lg:block"
        aria-hidden="true" data-project-wall="" data-state={wallState}
        onWheel={event => {
          if (!inspecting || event.ctrlKey || event.metaKey || !event.deltaY) return;
          const time = performance.now();
          if (time - lastWheelZoom.current < 125) return;
          lastWheelZoom.current = time;
          zoom(-Math.sign(event.deltaY));
        }}>
        <div className="ns-plot-guides"><i /><i /></div>
        {mountCanvas && <Suspense fallback={null}>
          <ArchiveCanvas layout={layout} projects={wallProjects} selectedId={selected?.id} hoveredId={hoveredId ?? focusedId}
            inspecting={inspecting} zoom={inspecting ? ARCHIVE_ZOOM[zoomIndex] : undefined} resetView={resetView}
            motionDisabled={motionDisabled} paused={startupHolding} entranceSignal={startupRevealCount} getIndexInset={getIndexInset} captureThumbnails
            transition={transition} adaptive={graphics === 'auto'} highQuality={highQuality}
            onSelect={id => selectProject(id, true)} onHover={id => setHoveredId(id ?? undefined)} onOpen={enterWorkspace}
            onFailure={() => { setInspecting(false); setSceneReady(false); setFailed(true); }} onAutoQuality={() => setAutoLow(true)}
            onPreparing={() => setPreparing(true)} onReady={() => setSceneReady(true)} onOpeningFrame={frame => { lastFrame.current = frame; }} />
        </Suspense>}
        {wide && <ArchivePoster layout={layout} ready={wallState === 'ready'} returning={!!returnToWall}
          animate={highQuality && !reduced && !inspecting && !openStep} />}
      </div>
      <ArchiveConsole layout={layout} onLayout={changeLayout} projects={projects} index={selectedIndex} card={wallProjects[selectedIndex - pageStart]}
        state={wallState} preparing={preparing} autoLow={autoLow} inspecting={inspecting} disabled={!!openStep}
        onSelect={id => selectProject(id, true)} onOpen={enterWorkspace}
        zoomIndex={zoomIndex} onZoom={zoom} onReset={reset} onToggleInspect={() => setInspecting(value => !value)} />
    </main>
  );
}
