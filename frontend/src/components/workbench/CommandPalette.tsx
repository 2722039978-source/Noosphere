import { tr, localizeLabels } from '../../lib/language.ts';
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { MODEL_NAV_ITEMS, NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { projectFileQuery, projectSymbolQuery, projectTextQuery, uniqueSourceLocations } from '@/features/codelens/source-queries';
import { projectFileCandidate } from '@/features/chat/composer-tokens';
import { sessionsInWorkspace } from '@/features/chat/chat-backup';
import { useGenerationStore } from '@/features/chat/chat-runtime';
import { selectSessionList, useChatPersistence, useChatStore } from '@/features/chat/chat-store';
import { workspaceRunQuery } from '@/features/chat/workspace-run-query';
import { searchSessions } from '@/features/chat/session-search';
import { api, errMessage } from '@/lib/api';
import { RUN_STATUS_LABEL, taskKindLabel } from '@/lib/task-client';
import { cn } from '@/lib/utils';
import { useWorkspaceStore } from '@/stores/workspace-store';

type Group = '操作' | '视图' | '对话' | '任务' | '记忆' | '资料';

interface Choice {
  id: string;
  group: Group;
  title: string;
  detail?: string;
  metadata?: boolean;
  scoped?: boolean;
  run: () => void;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const groups: readonly Group[] = ['操作', '视图', '对话', '任务', '记忆', '资料'];
const views = localizeLabels([
  ['所有项目', '/home', '启动页 打开目录 档案墙'],
  ['对话', '/chat', '聊天 历史'],
  ['任务', '/chat/tasks', '运行记录 审批'],
  ['记忆', '/chat/memory', '约定 决策 偏好'],
  ['资料', '/chat/sources', '索引 代码 文件 符号'],
  ['模型', '/models/local', '本地模型 API'],
] as const);

export function CommandPalette({ open, onOpenChange }: Props) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && <PaletteContent close={() => onOpenChange(false)} />}
    </Dialog>
  );
}

function PaletteContent({ close }: { close: () => void }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { pathname, search, hash } = location;
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const pendingIndex = useRef(false);
  const mounted = useRef(false);
  const listId = useId();
  const [query, setQuery] = useState('');
  const [sourceTerm, setSourceTerm] = useState('');
  const [composing, setComposing] = useState(false);
  const [selectedChoice, setSelectedChoice] = useState<string | null>(null);
  const [actionError, setActionError] = useState('');
  const [indexing, setIndexing] = useState(false);
  const term = query.trim();
  const folded = term.toLowerCase();

  const workspaceId = useWorkspaceStore(state => state.activeId);
  const workspace = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId));
  const hydrated = useWorkspaceStore(state => state.hydrated);
  const chatReady = useChatPersistence(state => state.ready);
  const sessions = useChatStore(selectSessionList);
  const activeSessionId = useChatStore(state => state.activeId);
  const generating = useGenerationStore(state => Boolean(state.active));
  const scopedSessions = useMemo(() => sessionsInWorkspace(sessions, workspaceId), [sessions, workspaceId]);
  const threadResults = useMemo(() => searchSessions(scopedSessions, term).slice(0, 8), [scopedSessions, term]);
  const hasProject = hydrated && Boolean(workspace?.project_path);
  const canOpenChat = hydrated && chatReady && Boolean(workspace);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (composing || !term) return;
    const timeout = window.setTimeout(() => setSourceTerm(term), 180);
    return () => window.clearTimeout(timeout);
  }, [composing, term]);

  const tasks = useQuery({
    ...workspaceRunQuery(workspaceId),
    enabled: hydrated && Boolean(workspace),
    staleTime: 1200,
    retry: false,
  });
  const knowledge = useQuery({
    queryKey: ['command-knowledge', workspaceId, workspace?.project_path],
    queryFn: () => api.listKnowledge(workspaceId),
    enabled: hydrated && Boolean(workspace) && Boolean(term) && !composing,
    retry: false,
  });
  const searchSources = hasProject && Boolean(term) && !composing;
  const sourceScope = { workspaceId, projectPath: workspace?.project_path, indexId: workspace?.project_id };
  const sourceLookupReady = searchSources && sourceTerm === term;
  const relativeFile = projectFileCandidate(sourceTerm);
  const hasSymbolIndex = Boolean(sourceScope.indexId);
  const sources = useQuery({
    ...projectTextQuery(sourceScope, sourceTerm),
    enabled: sourceLookupReady,
  });
  const symbols = useQuery({
    ...projectSymbolQuery(sourceScope, sourceTerm),
    enabled: sourceLookupReady && hasSymbolIndex,
  });
  const file = useQuery({
    ...projectFileQuery(sourceScope, relativeFile),
    enabled: sourceLookupReady && Boolean(relativeFile),
  });
  const matches = (text: string) => !folded || text.toLowerCase().includes(folded);
  function go(path: string, state?: object, replace = false) {
    close();
    navigate(path, { state, replace });
  }
  function stillInWorkspace() {
    const live = useWorkspaceStore.getState();
    return Boolean(workspace) && live.hydrated && live.activeId === workspaceId &&
      live.workspaces.find(item => item.id === workspaceId)?.project_path === workspace?.project_path;
  }
  function newConversation(path: string) {
    if (useChatStore.getState().newSession()) go(path);
    else setActionError(tr("对话还在加载，请稍后再试。"));
  }
  async function reindex() {
    if (pendingIndex.current || !workspace?.project_path) return;
    pendingIndex.current = true;
    setIndexing(true);
    try {
      const run = await api.submitWorkspaceRun(workspaceId, 'index', tr("索引 · {0}", workspace.name), {});
      if (run.workspace_id !== workspaceId || run.kind !== 'index' || !run.id) {
        throw new Error(tr("索引任务归属不匹配，请从资料页核对。"));
      }
      void queryClient.invalidateQueries({ queryKey: ['workspace-tasks', workspaceId] });
      if (mounted.current && stillInWorkspace()) go(`/chat/tasks?task=${encodeURIComponent(run.id)}`);
    } catch (error) {
      if (mounted.current && stillInWorkspace()) setActionError(errMessage(error));
    } finally {
      pendingIndex.current = false;
      if (mounted.current) setIndexing(false);
    }
  }
  const choices: Choice[] = [];
  function addCommand(id: string, title: string, aliases: string, run: () => void, scoped = false) {
    if (matches(`${title} ${aliases}`)) choices.push({ id, group: '操作', title, run, scoped });
  }
  if (canOpenChat) {
    addCommand('new-thread', tr("新对话"), tr("新建对话 开始聊天"), () => newConversation('/chat'), true);
    if (pathname === '/chat' && !generating && scopedSessions.some(session => session.id === activeSessionId)) {
      addCommand('convert-run', tr("转为任务"), tr("执行 当前对话"), () => {
        go(pathname + search + hash, { ...location.state, prepareTask: activeSessionId }, true);
      }, true);
    }
    addCommand('new-run', tr("新建任务"), tr("执行 任务草稿"), () => newConversation('/chat/tasks?task=new'), true);
    addCommand('pick-model', tr("切换模型"), tr("选择对话模型"), () => {
      const inComposer = pathname === '/chat' || pathname === '/chat/tasks' && new URLSearchParams(search).get('task') === 'new';
      go(inComposer ? pathname + search + hash : '/chat', { ...(inComposer ? location.state : null), openModelPicker: true }, inComposer);
    }, true);
  } else {
    addCommand('pick-model', tr("选择模型"), tr("切换模型 连接"), () => go('/models/local'));
  }
  if (hasProject && !indexing) addCommand('reindex', tr("重新索引"), tr("更新索引 扫描目录"), () => void reindex(), true);
  addCommand('settings', tr("打开设置"), tr("设置 偏好"), () => go('/settings'));
  for (const [title, path, aliases] of views) {
    if (matches(`${title} ${aliases}`)) choices.push({ id: `path:${path}`, group: '视图', title, run: () => go(path) });
  }

  if (folded || pathname.startsWith(NOTEBOOK_ROUTES.modelSpace + '/')) {
    for (const { to, label } of MODEL_NAV_ITEMS) {
      if (matches(label)) choices.push({ id: 'model-section:' + to, group: '视图', title: label, run: () => go(to) });
    }
  }

  if (canOpenChat) {
    for (const { session, match } of threadResults) {
      choices.push({
        id: `thread:${session.id}`, group: '对话', title: session.title,
        detail: match?.source !== 'title' ? match?.snippet : undefined, scoped: true,
        run: () => {
          useChatStore.getState().setActive(session.id);
          go('/chat', match?.messageId
            ? { historySelection: { sessionId: session.id, messageId: match.messageId } }
            : undefined);
        },
      });
    }
  }
  for (const run of (workspace ? tasks.data ?? [] : []).filter(item => matches(`${item.title} ${item.goal ?? ''} ${item.id}`)).slice(0, 8)) {
    choices.push({
      id: `run:${run.id}`, group: '任务', title: run.title || taskKindLabel(run),
      detail: RUN_STATUS_LABEL[run.status], scoped: true,
      run: () => go(`/chat/tasks?task=${encodeURIComponent(run.id)}`),
    });
  }
  if (workspace && term && !composing) {
    for (const memory of (knowledge.data?.memories ?? []).filter(item =>
      item.workspace_id === workspaceId && (item.source?.project_path ?? '') === workspace.project_path &&
      item.status !== 'rejected' && item.status !== 'superseded' &&
      matches(`${item.content} ${item.source?.file ?? ''}`)
    ).slice(0, 8)) {
      choices.push({
        id: `memory:${memory.id}`, group: '记忆', title: memory.content, scoped: true,
        run: () => go(`/chat/memory#memory-${encodeURIComponent(memory.id)}`),
      });
    }
  }
  if (sourceLookupReady) {
    const symbolMatches = hasSymbolIndex && Array.isArray(symbols.data?.matches) ? symbols.data.matches : [];
    const textMatches = Array.isArray(sources.data?.results) ? sources.data.results : [];
    const hits = uniqueSourceLocations([
      ...(file.data ? [file.data] : []),
      ...symbolMatches.slice(0, textMatches.length ? 4 : 8),
      ...textMatches,
    ], 8);
    for (const hit of hits) {
      const { file, start_line, end_line, source_hash, symbol } = hit;
      const reference = file + ':' + start_line;
      choices.push({
        id: 'source:' + reference, group: '资料', title: symbol || reference, scoped: true,
        detail: symbol ? reference : undefined, metadata: true,
        run: () => go(NOTEBOOK_ROUTES.sources, {
          sourceSelection: { workspaceId, projectPath: workspace?.project_path, location: { file, start_line, end_line, source_hash, symbol } },
        }),
      });
    }
  }

  const selectedIndex = choices.findIndex(choice => choice.id === selectedChoice);
  const exactIndex = folded ? choices.findIndex(choice => choice.title.toLowerCase() === folded) : -1;
  const activeIndex = selectedIndex >= 0 ? selectedIndex : Math.max(0, exactIndex);
  const active = choices[activeIndex];
  const optionIds = new Map(choices.map((choice, index) => [choice.id, `${listId}-${index}`]));
  const activeOptionId = active ? optionIds.get(active.id) : undefined;
  useEffect(() => {
    if (activeOptionId) document.getElementById(activeOptionId)?.scrollIntoView({ block: 'nearest' });
  }, [activeOptionId, selectedChoice, term]);

  function execute(choice: Choice) {
    if (choice.scoped && !stillInWorkspace()) {
      setActionError(tr("当前项目已切换，请重新选择。"));
      return;
    }
    setActionError('');
    choice.run();
  }
  function handleKeys(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing || !choices.length) return;
    if (event.key === 'Enter' && active) {
      event.preventDefault();
      execute(active);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const offset = event.key === 'ArrowDown' ? 1 : -1;
    const index = (activeIndex + offset + choices.length) % choices.length;
    setSelectedChoice(choices[index].id);
  }

  const loading = tasks.isFetching || (Boolean(term) && knowledge.isFetching) ||
    (searchSources && (sourceTerm !== term || sources.isFetching || symbols.isFetching || file.isFetching));
  const unavailable = [
    tasks.isError ? tr("任务") : null,
    term && knowledge.isError ? tr("记忆") : null,
    searchSources && sourceTerm === term && sources.isError ? tr("资料正文") : null,
    searchSources && sourceTerm === term && hasSymbolIndex && symbols.isError ? tr("符号") : null,
  ].filter(Boolean).join('、');
  const partial = searchSources && sourceTerm === term && sources.data?.partial;

  return (
    <DialogContent
      className="ns-command-palette max-w-2xl gap-4"
      onOpenAutoFocus={event => { event.preventDefault(); input.current?.focus(); }}
      onCloseAutoFocus={event => event.preventDefault()}
    >
      <DialogHeader>
        <DialogTitle>{tr("命令面板")}</DialogTitle>
        <DialogDescription>{hasProject ? tr("当前项目 · {0}", workspace?.name) : tr("输入命令或视图名称。")}</DialogDescription>
      </DialogHeader>
      <Input
        ref={input}
        type="text"
        role="combobox"
        aria-label={tr("搜索命令和项目内容")}
        aria-autocomplete="list"
        aria-controls={listId}
        aria-expanded="true"
        aria-activedescendant={activeOptionId}
        autoComplete="off"
        placeholder={tr("搜索命令、对话、任务、记忆或资料")}
        value={query}
        onChange={event => { setQuery(event.target.value); setSelectedChoice(null); }}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onKeyDown={handleKeys}
      />
      <div id={listId} role="listbox" aria-label={tr("搜索结果")} tabIndex={-1} className="h-[min(46dvh,22rem)] min-h-0 overflow-y-auto">
        {groups.map(group => {
          const items = choices.filter(choice => choice.group === group);
          if (!items.length) return null;
          return (
            <div key={group} role="group" aria-label={tr(group)} className="mb-2">
              <p aria-hidden="true" className="px-2 py-1 text-meta font-medium text-text-3">{tr(group)}</p>
              {items.map(choice => (
                <div
                  key={choice.id}
                  id={optionIds.get(choice.id)}
                  role="option"
                  aria-selected={active?.id === choice.id}
                  className={cn('flex cursor-pointer flex-col gap-1 rounded-control px-2 py-2 text-text-1 hover:bg-secondary', active?.id === choice.id && 'bg-secondary font-medium')}
                  onPointerDown={event => { if (event.pointerType === 'mouse') event.preventDefault(); }}
                  onClick={() => execute(choice)}
                >
                  <span className={cn('truncate', choice.metadata && !choice.detail && 'font-mono')}>{choice.title}</span>
                  {choice.detail && <span className={cn('truncate text-meta text-text-3', choice.metadata && 'font-mono')}>{choice.detail}</span>}
                </div>
              ))}
            </div>
          );
        })}
      </div>
      {actionError && <p role="alert" className="text-label text-signal">{actionError}</p>}
      <p role="status" className="text-label text-text-3">
        {indexing ? tr("正在提交索引任务…") : loading ? tr("正在搜索项目…") :
          unavailable ? tr("暂时无法读取{0}。", unavailable) :
            !choices.length ? tr("没有找到匹配项。") :
              partial ? tr("资料搜索只覆盖部分文件。") : tr("↑ ↓ 选择，Enter 打开，Esc 关闭")}
      </p>
    </DialogContent>
  );
}
