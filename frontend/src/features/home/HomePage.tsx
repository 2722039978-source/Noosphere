import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, Bookmark, ChevronLeft, ChevronRight, Cpu, Focus, FolderOpen, Gauge, ListTodo, MessageSquare, Settings, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useBackend } from '@/hooks/useBackend';
import { api, errMessage, type ModelConfig, type Workspace } from '@/lib/api';
import { useExperienceStore, type GraphicsMode } from '@/stores/experience-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { workspaceApprovalQuery } from '@/features/chat/approval-query';
import { chooseWorkspaceSession, sortRecentWorkspaces } from '@/features/chat/workspace-recency';
import { workspaceRunQuery } from '@/features/chat/workspace-run-query';
import { useChatPersistence, useChatStore } from '@/features/chat/chat-store';
import { isLocalModel } from '@/features/gateway/local-model-match';
import { useArchiveReturn } from '@/app/ArchiveReturn';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { useStartupHolding, useStartupRevealCount } from '@/app/startup-readiness';
import { stageWorkspaceHandoff } from '@/app/WorkspaceHandoff';
import { preloadWorkspace } from '@/app/workspace-loaders';
import { ArchiveFallback } from './ArchiveFallback';
import { projectOpenedAt, rememberProjectOpened } from './project-open-history';
import { ARCHIVE_MOTION, ARCHIVE_VISIBLE_PROJECTS, type ProjectArchiveCard, type ProjectArchiveTransition } from './scene/project-archive';

function UnavailableArchive({ onFailure }: { onFailure: () => void }) {
  useEffect(onFailure, [onFailure]);
  return <></>;
}

const ArchiveCanvas = lazy(() => import('./ArchiveCanvas').catch(() => ({ default: UnavailableArchive })));
const ModelConnectionWizard = lazy(() => import('@/features/gateway/ModelConnectionWizard')
  .then(module => ({ default: module.ModelConnectionWizard })));
const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });
const OPEN_TRANSFER_MS = ARCHIVE_MOTION.transferMs;
const OPEN_TOTAL_MS = OPEN_TRANSFER_MS + 200;
const TASK_LIST_LIMIT = 100;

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

function RecentProject({ workspace, title, chatReady, threadCount, openedAt, selected, onWall, reportFacts, onSelect, onOpen, onMove, onHover, onFocus }: {
  workspace: Workspace;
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
      const { memories } = await api.listKnowledge(workspace.id);
      if (!Array.isArray(memories)) return null;
      return memories.filter(memory => memory.workspace_id === workspace.id &&
        (memory.source?.project_path ?? '') === workspace.project_path).length;
    },
    enabled,
    retry: false,
  });
  const approvals = useQuery({
    ...workspaceApprovalQuery(workspace.id, workspace.project_path),
    enabled,
    refetchInterval: onWall ? 8000 : false,
  });
  const tasks = useQuery({
    ...workspaceRunQuery(workspace.id),
    enabled,
    retry: false,
    refetchInterval: onWall ? 6500 : false,
  });
  const path = workspace.project_path;
  const pending = approvals.isError ? undefined : approvals.data?.length;
  const memoryCount = memory.data ?? undefined;
  const scopedRuns = tasks.data?.filter(run => run.project?.path === path);
  const taskCount = tasks.data && tasks.data.length < TASK_LIST_LIMIT &&
    tasks.data.every(run => run.project) ? scopedRuns?.length : undefined;
  const running = scopedRuns?.some(run => run.status === 'running');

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
        className="ns-recent-project ns-lightguide grid h-auto w-full min-w-0 justify-stretch gap-2 whitespace-normal rounded-card border border-border-hairline bg-surface-shell/85 px-3.5 py-3 text-left font-normal transition-[background-color,border-color,box-shadow,transform] duration-(--motion-fast) ease-(--motion-ease) hover:border-border-active hover:bg-surface-card active:scale-[0.988] aria-pressed:ns-card aria-pressed:ns-active-wash aria-pressed:border-amber-edge aria-pressed:no-underline">
        <span className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
          <span className="min-w-0 flex-1 truncate font-semibold">{workspace.name}</span>
          {!!pending && <Badge variant="pending">{pending} 待审批任务</Badge>}
          {!pending && running && <Badge variant="info">运行中</Badge>}
        </span>
        <code className="ns-well max-w-full justify-self-start truncate rounded-control px-2 py-0.5 text-meta text-text-2" title={workspace.project_path}>{workspace.project_path}</code>
        <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-meta text-text-2">
          {[{ Icon: MessageSquare, label: '对话', value: threadCount }, { Icon: ListTodo, label: '任务', value: taskCount },
            { Icon: Bookmark, label: '记忆', value: memoryCount }].map(({ Icon, label, value }) =>
            <Badge key={label} variant="outline" title={label} className="bg-surface-card font-mono">
              <Icon aria-hidden="true" /><span className="sr-only">{label} </span>{value ?? '—'}
            </Badge>)}
          {openedAt && <time className="ml-auto font-mono text-text-3" dateTime={openedAt} aria-label={'最后打开 ' + dateFormat.format(new Date(openedAt))}>{dateFormat.format(new Date(openedAt))}</time>}
        </span>
        <span className={selected && title ? 'truncate text-meta text-text-3' : 'sr-only'}
          title={title}>{title ? '上次对话 · ' + title : chatReady ? '暂无对话' : '上次对话 · —'}</span>
      </Button>
    </li>
  );
}

const graphicsOptions: ReadonlyArray<{ mode: GraphicsMode; label: string }> = [
  { mode: 'auto', label: '自动' }, { mode: 'high', label: '高画质' },
  { mode: 'low', label: '低画质' }, { mode: 'off', label: '静态图' },
];

function SpecimenConsole({ projects, selected, facts, inspecting, disabled, onSelect, onOpen, onToggleInspect }: {
  projects: readonly Workspace[];
  selected?: Workspace;
  facts?: CardFacts;
  inspecting: boolean;
  disabled: boolean;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onToggleInspect: () => void;
}) {
  if (!projects.length || !selected) return null;
  const index = Math.max(0, projects.findIndex(item => item.id === selected.id));
  const step = (delta: number) => {
    const next = projects[(index + delta + projects.length) % projects.length];
    if (next) onSelect(next.id);
  };
  const dotClass = facts?.pendingApprovalCount
    ? 'bg-signal-light shadow-[0_0_8px_var(--accent-signal)]'
    : facts?.running
      ? 'bg-optics shadow-[0_0_8px_var(--accent-optics)]'
      : 'bg-optics shadow-[0_0_8px_rgba(185,228,50,0.65)]';

  return <div role="group" aria-label="档案控制台"
    className="ns-specimen-console ns-frosted items-center gap-1 rounded-pill border border-border-seam px-2 py-1.5 text-label text-text-1 shadow-dock">
    <Button type="button" variant="ghost" size="icon-sm" className="size-7 rounded-pill text-text-2 hover:text-text-1"
      disabled={disabled || projects.length < 2} aria-label="上一个项目" onClick={() => step(-1)}>
      <ChevronLeft aria-hidden="true" />
    </Button>
    <button type="button" disabled={disabled} onClick={() => onOpen(selected.id)}
      className="group flex max-w-56 items-center gap-2 rounded-pill px-2.5 py-1 text-left transition-colors duration-(--motion-fast) hover:bg-secondary">
      <span aria-hidden="true" className={'size-2 shrink-0 rounded-pill ' + dotClass} />
      <span className="shrink-0 font-mono text-meta text-text-3">
        {String(index + 1).padStart(2, '0')} / {String(projects.length).padStart(2, '0')}
      </span>
      <span className="min-w-0 truncate font-semibold text-text-1">{selected.name}</span>
      <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 text-text-3 transition-colors group-hover:text-amber" />
    </button>
    <Button type="button" variant="ghost" size="icon-sm" className="size-7 rounded-pill text-text-2 hover:text-text-1"
      disabled={disabled || projects.length < 2} aria-label="下一个项目" onClick={() => step(1)}>
      <ChevronRight aria-hidden="true" />
    </Button>
    <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border-seam" />
    <Button type="button" variant={inspecting ? 'default' : 'ghost'} size="sm"
      className="h-7 rounded-pill px-2.5 text-meta" disabled={disabled} aria-pressed={inspecting} onClick={onToggleInspect}>
      {inspecting ? <X aria-hidden="true" className="size-3.5" /> : <Focus aria-hidden="true" className="size-3.5" />}
      {inspecting ? '收回' : '检视'}
    </Button>
  </div>;
}

function ArchiveTelemetryHud({ projects, selected, facts, threadCount, inspecting }: {
  projects: readonly Workspace[];
  selected?: Workspace;
  facts?: CardFacts;
  threadCount?: number;
  inspecting: boolean;
}) {
  if (!selected) return null;
  const idx = Math.max(0, projects.findIndex(item => item.id === selected.id));
  const code = `SPECIMEN // ${String(idx + 1).padStart(2, '0')}`;
  const statusText = facts?.pendingApprovalCount
    ? `${facts.pendingApprovalCount} 待审批`
    : facts?.running ? '任务运行中' : 'ARCHIVE READY';
  const statusTone = facts?.pendingApprovalCount
    ? 'text-signal'
    : facts?.running ? 'text-optics-ink' : 'text-amber-ink';
  const bars = [
    { label: 'THREADS', value: threadCount ?? 0, cap: 12, color: 'bg-amber' },
    { label: 'RUNS', value: facts?.taskCount ?? 0, cap: 8, color: 'bg-optics' },
    { label: 'MEMORY', value: facts?.memoryCount ?? 0, cap: 20, color: 'bg-text-1' },
  ];

  return (
    <div aria-hidden="true" className="ns-stage-hud">
      {/* Top-right Rhine Lab OS dark telemetry stamp */}
      <div className="flex items-start justify-end">
        <div className="grid justify-items-end gap-1 text-right">
          <span className="rounded-control border border-border-seam bg-surface-shell/70 px-2 py-0.5 font-mono text-[10px] tracking-[0.12em] text-text-3 uppercase backdrop-blur-md">
            LOCAL WORKBENCH · GENERAL ACCESS
          </span>
          <span className="inline-flex items-center gap-2 font-mono text-meta tracking-[0.08em] text-text-2 uppercase">
            <span className="size-1.5 rounded-pill bg-optics" />
            NOOSPHERE ARCHIVE OS
          </span>
        </div>
      </div>

      {/* Synchronized optical reticle callout (switches to drag-inspect hint when inspecting) */}
      <div className="flex items-end justify-end">
        {inspecting ? (
          <div key="inspect-hint" className="ns-reticle-enter ns-reticle-panel rounded-control px-3.5 py-2 font-mono text-meta tracking-[0.06em] text-text-2">
            <span className="text-amber-ink">INSPECT MODE</span> · 拖拽旋转卡带 · 按 Esc 或点击“收回”返回阵列
          </div>
        ) : (
          <div key={selected.id} className="ns-reticle-enter ns-reticle-panel ns-hex-optical ns-reticle-dots grid w-72 gap-2.5 rounded-card p-3.5">
            <i /><i /><i /><i />
            <div className="flex items-center justify-between gap-2 font-mono text-[10px] tracking-[0.1em] uppercase">
              <span className="text-text-3">{code}</span>
              <span className={statusTone}>{statusText}</span>
            </div>
            <div className="h-px w-full bg-gradient-to-r from-amber/60 via-border-seam to-transparent" />
            <div className="grid gap-0.5">
              <div className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-control bg-primary px-2 py-0.5 text-label font-bold tracking-[-0.02em] text-primary-foreground">
                <span className="truncate">{selected.name}</span>
              </div>
              <span className="truncate font-mono text-[10px] text-text-3">{selected.project_path}</span>
            </div>
            <div className="grid gap-1.5 pt-0.5">
              {bars.map(bar => (
                <div key={bar.label} className="grid grid-cols-[54px_1fr_24px] items-center gap-2 font-mono text-[10px]">
                  <span className="tracking-[0.06em] text-text-3">{bar.label}</span>
                  <span className="h-1.5 overflow-hidden rounded-pill bg-surface-well">
                    <span className={'block h-full rounded-pill transition-[width] duration-300 ease-(--motion-ease) ' + bar.color}
                      style={{ width: `${Math.min(100, Math.max(8, (bar.value / bar.cap) * 100))}%` }} />
                  </span>
                  <span className="text-right text-text-2">{String(bar.value).padStart(2, '0')}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function StageControls({ state, graphics, autoLow }: { state: 'ready' | 'pending' | 'fallback'; graphics: GraphicsMode; autoLow: boolean }) {
  const updateExperience = useExperienceStore(value => value.update);
  const label = graphicsOptions.find(option => option.mode === graphics)?.label;
  return <div role="group" className="ns-stage-controls ns-frosted flex items-center gap-2 rounded-pill border border-border-seam p-1.5 pl-3 text-label text-text-2 shadow-dock" aria-label="档案舞台操作">
    <p className="hidden items-center gap-2 lg:flex">
      <span className="inline-flex items-center gap-1"><Kbd>↑↓</Kbd>切换</span>
      <span className="inline-flex items-center gap-1"><Kbd>Enter</Kbd>打开</span>
      {state === 'fallback' && <span>静态预览</span>}
    </p>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="h-7 rounded-pill border-border-hairline px-2.5 text-meta" aria-label={'档案画质：' + label}>
          <Gauge aria-hidden="true" />{graphics === 'auto' && autoLow ? '自动 · 低' : label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top">
        {graphicsOptions.map(({ mode, label }) => <DropdownMenuCheckboxItem key={mode} checked={graphics === mode}
          onSelect={() => updateExperience({ graphics: mode })}>{label}</DropdownMenuCheckboxItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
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
    <ol className="flex flex-col gap-4 text-ui" aria-label="首次使用">
      <li className="flex flex-col gap-2 border-b border-border-soft pb-4">
        <h2 className="font-semibold">1. 选择或启动模型</h2>
        {model ? <p className="text-text-2">已选择 {model.name || model.model_name}</p> : (
          <>
            {modelError ? <p role="alert" className="text-label text-signal">{modelError}</p>
              : <p className="text-text-2">{checkingModel ? '正在读取模型…' : '选择本机模型，或配置 API 连接。'}</p>}
            <div className="flex flex-wrap gap-2">
              <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
                <DialogTrigger asChild><Button variant="outline" size="sm" type="button" disabled={choosingApi.isPending}>选择本机模型</Button></DialogTrigger>
                <DialogContent className="max-w-3xl">
                  <DialogTitle>选择本机模型</DialogTitle>
                  <DialogDescription>选择要用于新项目的默认模型。</DialogDescription>
                  <Suspense fallback={<p role="status" className="text-text-2">正在查找本机模型…</p>}>
                    <ModelConnectionWizard onUse={async choice => {
                      await onUse(choice);
                      setDialogOpen(false);
                    }} />
                  </Suspense>
                </DialogContent>
              </Dialog>
              <Button variant="link" size="sm" asChild><Link to={NOTEBOOK_ROUTES.apiConnections}>配置 API</Link></Button>
              {modelError && <Button variant="ghost" size="sm" type="button" onClick={onRetry}>重试读取模型</Button>}
            </div>
            {apiModels.length > 0 && (
              <Select value="" disabled={choosingApi.isPending} onValueChange={id => {
                const choice = apiModels.find(item => item.id === id);
                if (choice) choosingApi.mutate(choice);
              }}>
                <SelectTrigger aria-label="选择已配置的 API 模型" className="max-w-full">
                  <SelectValue placeholder={choosingApi.isPending ? '正在选择 API 模型…' : '选择已配置的 API 模型'} />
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
        <h2 className="font-semibold">2. 打开目录</h2>
        <p className="text-text-2">{model ? '选一个本机目录，开始记录项目对话。' : '选好模型后，打开要处理的本机目录。'}</p>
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
  const sessions = useChatStore(state => state.sessions);
  const chatReady = useChatPersistence(state => state.ready);
  const graphics = useExperienceStore(state => state.graphics);
  const wide = useMedia('(min-width: 64rem)');
  const reduced = useMedia('(prefers-reduced-motion: reduce)');
  const [allowCanvas, setAllowCanvas] = useState(false);
  const [sceneReady, setSceneReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [autoLow, setAutoLow] = useState(false);
  const [pickedId, setPickedId] = useState<string>();
  const [hoveredId, setHoveredId] = useState<string>();
  const [focusedId, setFocusedId] = useState<string>();
  const [inspecting, setInspecting] = useState(false);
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
      setAllowCanvas(false);
      setSceneReady(false);
      setFailed(false);
      return;
    }
    if (startupHolding) return;
    // Give the real project list and the fallback time to paint after the curtain.
    const timer = window.setTimeout(() => setAllowCanvas(true), 80);
    return () => window.clearTimeout(timer);
  }, [enableCanvas, startupHolding]);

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
  const canTravel = mountCanvas && sceneReady && highQuality && !reduced && !document.hidden;
  const currentWallProjects = projects.slice(0, ARCHIVE_VISIBLE_PROJECTS);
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
  const wallProjects = useMemo(() => projects.slice(0, ARCHIVE_VISIBLE_PROJECTS).map((workspace): ProjectArchiveCard => {
    const facts = cardFacts[workspace.id]?.path === workspace.project_path ? cardFacts[workspace.id] : undefined;
    return {
      id: workspace.id,
      name: workspace.name,
      path: workspace.project_path,
      threadCount: chatReady ? threadCounts.get(workspace.id) ?? 0 : undefined,
      taskCount: facts?.taskCount,
      memoryCount: facts?.memoryCount,
      pendingApprovalCount: facts?.pendingApprovalCount,
      running: facts?.running,
      lastOpenedAt: openStep?.id === workspace.id ? openStep.requestedAt : openedAt[workspace.id],
    };
  }), [projects, cardFacts, openedAt, openStep, chatReady, threadCounts]);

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

  function enterWorkspace(id: string, newlyCreated = false) {
    if (openingLock.current) return;
    openingLock.current = true;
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
  }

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
    if (!inspecting) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setInspecting(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspecting]);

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
      data-surface-quality={highQuality ? 'high' : 'low'} className="ns-project-board relative grid min-h-0 flex-1 bg-bg-app text-text-1">
      <section ref={indexPanel} className="ns-project-index ns-frosted ns-dossier-frame z-10 flex min-h-0 min-w-0 flex-col border-border-seam lg:rounded-float lg:border lg:shadow-dock">
        <header className="flex items-end justify-between border-b border-border-hairline px-5 pt-5 pb-3.5">
          <div className="grid gap-1">
            <span aria-hidden="true" className="font-mono text-meta tracking-[0.08em] text-text-3 uppercase">01 / PROJECT ARCHIVE</span>
            <h1 id="startup-projects-heading" className="text-launch font-bold tracking-[-0.04em]">
              项目<span aria-hidden="true" className="ns-brand-dot">.</span>
            </h1>
          </div>
          {projects.length > 0 && <span className="ns-well rounded-control border border-border-hairline px-2 py-1 font-mono text-meta text-text-2">{String(projects.length).padStart(2, '0')} 个项目</span>}
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {!hydrated && (workspaceRead.isError && !workspaceRead.isFetching ? (
            <div className="flex flex-col items-start gap-2">
              <p role="alert" className="text-label text-signal">{errMessage(workspaceRead.error)}</p>
              <Button variant="outline" size="sm" type="button" onClick={() => { void workspaceRead.refetch(); }}>重试读取项目</Button>
            </div>
          ) : <p role="status" className="text-text-2">{health === 'offline' || health === 'error' ? '暂时无法读取本机项目。' : '正在读取本机项目…'}</p>)}
          {firstProject && <FirstProjectSteps model={model} apiModels={models.filter(item => item.enabled !== false && !isLocalModel(item))}
            checkingModel={health === 'checking' || health === 'online' && !modelsReady}
            modelError={modelsError} onRetry={() => { void loadModels(); }} onUse={chooseModel} />}
          {projects.length > 0 && (
            <ul ref={projectList} aria-label="最近项目" className="grid gap-2 p-0.5">
              {projects.map((workspace, index) => (
                <RecentProject key={workspace.id} workspace={workspace} chatReady={chatReady}
                  threadCount={chatReady ? threadCounts.get(workspace.id) ?? 0 : undefined}
                  openedAt={openStep?.id === workspace.id ? openStep.requestedAt : openedAt[workspace.id]}
                  title={chatReady ? chooseWorkspaceSession(sessions, workspace.id, lastChats[workspace.id] ?? null, null)?.title : undefined}
                  selected={selected?.id === workspace.id} onWall={mountCanvas && sceneReady && index < ARCHIVE_VISIBLE_PROJECTS}
                  reportFacts={reportFacts} onSelect={() => selectProject(workspace.id)}
                  onOpen={() => enterWorkspace(workspace.id)} onMove={key => moveSelection(index, key)}
                  onHover={setHoveredId} onFocus={setFocusedId} />
              ))}
            </ul>
          )}
        </div>
        <footer className="grid shrink-0 gap-2.5 border-t border-border-seam p-4">
          {opening.isError && <p role="alert" className="text-label text-signal">{errMessage(opening.error)}</p>}
          {selected ? (
            <button type="button" disabled={!!openStep} onClick={() => enterWorkspace(selected.id)}
              className="group flex h-10 w-full items-stretch overflow-hidden rounded-control bg-primary text-primary-foreground transition-[opacity,transform] duration-(--motion-fast) ease-(--motion-ease) hover:opacity-95 active:scale-[0.985] disabled:pointer-events-none disabled:opacity-50">
              <span className="flex min-w-0 flex-1 items-center gap-2 px-3.5 text-ui font-semibold">
                <span className="truncate">进入工作区</span>
              </span>
              <span aria-hidden="true" className="grid w-10 shrink-0 place-items-center bg-amber text-primary-foreground transition-colors duration-(--motion-fast) group-hover:bg-amber-ink">
                <ArrowRight className="size-4 stroke-[2] transition-transform duration-(--motion-fast) ease-(--motion-ease) group-hover:translate-x-0.5" />
              </span>
            </button>
          ) : (
            <Button type="button" onClick={() => openDirectory()} disabled={openDisabled} className="w-full justify-between px-3.5">
              <span className="inline-flex items-center gap-2"><FolderOpen aria-hidden="true" />{opening.isPending ? '正在打开目录…' : '打开目录'}</span>
              <ArrowRight aria-hidden="true" />
            </Button>
          )}
          {candidate && <Button variant="outline" type="button" disabled={openDisabled} onClick={() => openDirectory(candidate)}
            className="h-auto w-full flex-col items-start gap-1 px-3 py-2 text-left">
            <span>打开检测到的目录</span><span className="w-full truncate font-mono text-meta text-text-3" title={candidate}>{candidate}</span>
          </Button>}
          <nav className="flex flex-wrap items-center gap-1.5" aria-label="应用入口">
            {selected && <Button variant="outline" size="sm" type="button" onClick={() => openDirectory()} disabled={openDisabled}>
              <FolderOpen aria-hidden="true" />{opening.isPending ? '正在打开目录…' : '打开目录'}
            </Button>}
            <Button variant="ghost" size="sm" asChild><Link to={NOTEBOOK_ROUTES.localModels}><Cpu aria-hidden="true" />模型</Link></Button>
            <Button variant="ghost" size="sm" asChild><Link to={NOTEBOOK_ROUTES.settings}><Settings aria-hidden="true" />设置</Link></Button>
          </nav>
        </footer>
      </section>
      <div className="ns-project-wall ns-engineering-grid absolute inset-0 hidden min-h-0 min-w-0 bg-bg-app lg:block"
        aria-hidden="true" data-project-wall="" data-state={wallState}>
        {wide && wallState !== 'ready' && <ArchiveFallback />}
        {mountCanvas && <Suspense fallback={null}>
          <ArchiveCanvas projects={wallProjects} selectedId={selected?.id} hoveredId={hoveredId ?? focusedId}
            inspecting={inspecting} paused={startupHolding} entranceSignal={startupRevealCount} getIndexInset={getIndexInset} captureThumbnails
            transition={transition} adaptive={graphics === 'auto'} highQuality={highQuality}
            onSelect={id => selectProject(id, true)} onHover={id => setHoveredId(id ?? undefined)} onOpen={enterWorkspace}
            onFailure={() => { setSceneReady(false); setFailed(true); }} onAutoQuality={() => setAutoLow(true)}
            onReady={() => setSceneReady(true)} onOpeningFrame={frame => { lastFrame.current = frame; }} />
        </Suspense>}
      </div>
      {wide && wallState === 'ready' && (
        <ArchiveTelemetryHud projects={projects} selected={selected} facts={selected ? cardFacts[selected.id] : undefined}
          threadCount={selected && chatReady ? threadCounts.get(selected.id) ?? 0 : undefined} inspecting={inspecting} />
      )}
      <SpecimenConsole projects={projects} selected={selected} facts={selected ? cardFacts[selected.id] : undefined}
        inspecting={inspecting} disabled={!!openStep} onSelect={id => selectProject(id, true)} onOpen={enterWorkspace}
        onToggleInspect={() => setInspecting(value => !value)} />
      <StageControls state={wallState} graphics={graphics} autoLow={autoLow} />
    </main>
  );
}
