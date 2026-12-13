import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, FolderOpen, Paperclip, Plus, Square, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Composer, ComposerMenu, composerOptionId, type ComposerOption } from '@/components/workbench/Composer';
import { ModelStatus, type ModelReadiness, type ModelTelemetry } from '@/components/workbench/ModelStatus';
import { useEvidenceDraft } from '@/features/codelens/evidence-draft';
import { projectFileQuery, projectSourceKey, projectSymbolQuery, projectTextQuery, uniqueSourceLocations } from '@/features/codelens/source-queries';
import { LocalModelPicker } from '@/features/gateway/LocalModelPicker';
import { isLocalModel, type LocalModelChoice } from '@/features/gateway/local-model-match';
import { AgentGrantPrompt, useAgentWorkspaceGrant } from './agent-workspace-grant';
import { api, errMessage, type AgentAuthorization, type AttachmentOCRPurpose, type ChatAttachment, type ContextCitation, type ModelConfig, type SourceLocation } from '@/lib/api';
import { agentCapability, chatCapabilityBlocker, imageInputBlocker } from '@/lib/model-capabilities';
import { waitForWorkspaceRun } from '@/lib/task-client';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores/ui-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useChatAttachments } from './chat-attachments';
import { attachmentMaxMiB } from './chat-backup';
import { useChatStore } from './chat-store';
import { findComposerToken, projectFileCandidate, readRememberCommand, replaceComposerToken, type ComposerToken } from './composer-tokens';
import { workspaceRunQuery } from './workspace-run-query';

interface Props {
  modelChoices: LocalModelChoice[];
  selectedModel?: ModelConfig;
  deepSeekOCRAvailable: boolean;
  modelReadiness?: ModelReadiness;
  modelTelemetry?: ModelTelemetry;
  attachmentSessionId?: string;
  onModelChange: (choice: LocalModelChoice) => void;
  onConfigureModel: () => void;
  modelBusy?: boolean;
  modelOpenRequest?: string;
  onModelRequestHandled?: () => void;
  initialAgentMode?: boolean;
  taskContext?: string;
  taskModeRequest?: string;
  onTaskModeRequestHandled?: () => void;
  initialText?: string;
  draftRequest?: { id: string; text: string };
  lifecycleState?: 'starting' | 'offline' | 'preparing' | 'waiting' | 'streaming' | 'settled' | 'idle';
  lifecycleLabel?: string;
  streaming: boolean;
  busy?: boolean;
  blocked?: boolean;
  onSend: (text: string, options: ChatSubmitOptions) => boolean;
  onStop: () => void;
}

export interface ChatSubmitOptions {
  agentMode: boolean;
  reviewedActions?: boolean;
  authorization?: AgentAuthorization;
  attachments: ChatAttachment[];
  ocrPurpose?: AttachmentOCRPurpose;
  artifact?: ContextCitation;
  sources?: SourceLocation[];
}

interface DraftSource {
  marker: string;
  location: SourceLocation;
  projectPath: string | undefined;
}

type Command = 'task' | 'remember' | 'index' | 'model';

export function ChatInput({
  modelChoices, selectedModel, deepSeekOCRAvailable, modelReadiness, modelTelemetry, attachmentSessionId = '', onModelChange,
  onConfigureModel, modelBusy, modelOpenRequest, onModelRequestHandled, initialAgentMode = false, taskContext, taskModeRequest, onTaskModeRequestHandled,
  initialText = '', draftRequest, lifecycleState = 'idle', lifecycleLabel = '', streaming, busy, blocked, onSend, onStop,
}: Props) {
  const [text, setText] = useState(initialText);
  const [agentMode, setAgentMode] = useState(initialAgentMode);
  const [reviewedActions, setReviewedActions] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [remembering, setRemembering] = useState(false);
  const [notice, setNotice] = useState('');
  const [composerModelRequest, setComposerModelRequest] = useState<string>();
  const [draftSources, setDraftSources] = useState<DraftSource[]>([]);
  const [cursor, setCursor] = useState({ start: 0, end: 0 });
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [activeKey, setActiveKey] = useState<string>();
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const menuId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const nextCursor = useRef<number>();
  const usedDraft = useRef<string>();
  const usedTaskRequest = useRef<string>();
  const savingNote = useRef(false);
  const indexScope = useRef<AbortController>();
  const queryClient = useQueryClient();
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const grant = useAgentWorkspaceGrant(workspaceId, agentMode, reviewedActions);
  const needsGrant = agentMode && !!grant.binding && !grant.authorization;
  const workspace = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId));
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const projectPath = workspace?.project_path;
  const hasProject = workspaceReady && Boolean(projectPath?.trim());
  const artifact = useEvidenceDraft(state => state.artifact?.citation.workspace_id === workspaceId && state.artifact.projectPath === projectPath ? state.artifact : null);
  const attachmentDraft = useChatAttachments(workspaceId, attachmentSessionId, projectPath ?? '');
  const [reuseMessageId, setReuseMessageId] = useState<string>();
  const [ocrApprovedSelection, setOCRApprovedSelection] = useState('');
  const previousFiles = useChatStore(state => {
    const messages = state.sessions.find(session => session.id === attachmentSessionId && (session.workspaceId ?? 'local') === workspaceId)?.messages;
    if (!messages) return undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.role === 'user' && message.attachments?.length && message.sourceProjectPath === (projectPath ?? '')) return message;
    }
  });
  const reuse = previousFiles && previousFiles.id === reuseMessageId && !attachmentDraft.files.length;
  const agentSupport = agentCapability(selectedModel);
  const attachments = reuse ? previousFiles.attachments ?? [] : attachmentDraft.attachments;
  const selectedFiles = reuse ? attachments : attachmentDraft.files.map(entry => entry.file);
  const hasImages = selectedFiles.some(file => /\.(png|jpe?g)$/i.test(file.name));
  const liveChoice = hasImages && selectedModel ? modelChoices.find(item => item.config?.id === selectedModel.id) : undefined;
  const ocrMaxBytes = 100 * 1024 * 1024;
  const ocrEligible = attachments.some(file => /\.(png|jpe?g|pdf|docx|pptx)$/i.test(file.name) && file.size <= ocrMaxBytes);
  const ocrModeAvailable = !agentMode || !!grant.binding;
  const ocrSelection = JSON.stringify([agentMode, grant.binding, attachments.map(file => file.id)]);
  const ocrEnabled = ocrEligible && ocrModeAvailable && deepSeekOCRAvailable && ocrApprovedSelection === ocrSelection;
  const requiresOCR = attachments.some(file => file.ocr_required);
  const ocrWarning = attachments.some(file => file.ocr_required && file.size > ocrMaxBytes)
    ? '需要 OCR 的附件每份最多 100 MiB。'
    : requiresOCR && !ocrEnabled
      ? !ocrModeAvailable ? '识别这些文件需切回普通对话，或绑定并授权项目后再使用 Agent。'
        : deepSeekOCRAvailable ? '所选文件需要 OCR，请勾选 DeepSeek 高清 OCR。' : '所选文件需要 OCR，请先配置官方 DeepSeek API 密钥。'
      : '';
  const visionWarning = hasImages && !ocrEnabled ? imageInputBlocker(selectedModel, agentMode) ||
    (liveChoice?.engine?.id === 'custom_llama' && liveChoice.model?.vision !== true ? '当前运行时尚未加载可用的视觉投影器。' : '') : '';
  const capabilityBlocked = chatCapabilityBlocker(selectedModel, agentMode) || ocrWarning || visionWarning;
  const capabilityReason = capabilityBlocked || (agentMode ? agentSupport.reason : '');
  const taskModeBlocked = streaming || !agentMode && (agentSupport.blocked || !selectedModel || selectedModel.enabled === false);
  const canAttach = !!attachmentSessionId && !streaming && !busy && !remembering;
  const remoteModel = selectedModel && !isLocalModel(selectedModel);

  // Each approval belongs to this attachment selection and this send mode.
  useEffect(() => { setOCRApprovedSelection(''); }, [ocrSelection, deepSeekOCRAvailable]);

  useEffect(() => {
    setAgentMode(initialAgentMode);
    setReviewedActions(false);
  }, [initialAgentMode]);

  useEffect(() => {
    setDraftSources([]);
    setRemembering(false);
    setDismissed(true);
    setNotice('');
  }, [workspaceId, projectPath]);

  useEffect(() => {
    const controller = new AbortController();
    indexScope.current = controller;
    return () => controller.abort();
  }, [workspaceId, projectPath]);

  useLayoutEffect(() => {
    const field = textarea.current;
    if (!field) return;
    field.style.height = 'auto';
    field.style.height = Math.min(field.scrollHeight, 168) + 'px';
    if (nextCursor.current !== undefined) {
      const offset = nextCursor.current;
      nextCursor.current = undefined;
      field.focus({ preventScroll: true });
      field.setSelectionRange(offset, offset);
    }
  }, [text]);

  useEffect(() => {
    if (!draftRequest || draftRequest.id === usedDraft.current) return;
    usedDraft.current = draftRequest.id;
    if (!text.trim() && !remembering) {
      nextCursor.current = draftRequest.text.length;
      setText(draftRequest.text);
    } else {
      textarea.current?.focus({ preventScroll: true });
    }
  }, [draftRequest, remembering, text]);

  useEffect(() => {
    if (!taskModeRequest || taskModeRequest === usedTaskRequest.current || busy || streaming) return;
    usedTaskRequest.current = taskModeRequest;
    onTaskModeRequestHandled?.();
    if (taskModeBlocked) {
      setNotice(agentSupport.reason || '先选择可用于任务的模型。');
      return;
    }
    activateTask(text);
  }, [taskModeRequest, busy, streaming, taskModeBlocked, agentSupport.reason, onTaskModeRequestHandled, text, taskContext, agentMode]);

  function sameProject(id = workspaceId, path = projectPath) {
    const store = useWorkspaceStore.getState();
    return store.activeId === id && store.workspaces.find(item => item.id === id)?.project_path === path;
  }

  const saveMemory = useMutation({
    mutationFn: async (content: string) => {
      if (!hasProject || !sameProject()) throw new Error('项目已切换，请重新选择记忆。');
      return api.saveKnowledge(workspaceId, {
        content, category: 'convention', status: 'confirmed',
        source: { kind: 'note', project_path: projectPath }, expected_project_path: projectPath,
      });
    },
    onSettled: () => { savingNote.current = false; },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['command-knowledge', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['notebook-memory-count', workspaceId] });
      if (!sameProject()) return;
      setText('');
      setDraftSources([]);
      setRemembering(false);
      setNotice('已记到项目记忆。');
      requestAnimationFrame(() => textarea.current?.focus({ preventScroll: true }));
    },
  });
  const indexProject = useMutation({
    mutationFn: async ({ signal, id, path, name }: { signal: AbortSignal; id: string; path: string; name: string }) => {
      if (signal.aborted || !sameProject(id, path)) throw new Error('项目已切换，请重新选择索引目录。');
      return api.submitWorkspaceRun(id, 'index', '索引 · ' + name, {});
    },
    onSuccess: (run, { signal, id, path }) => {
      void queryClient.invalidateQueries({ queryKey: workspaceRunQuery(id).queryKey });
      if (signal.aborted || run.workspace_id !== id) return;
      void waitForWorkspaceRun(run.id, async runId => {
        const current = await api.getWorkspaceRun(runId);
        if (current.workspace_id !== id) throw new Error('索引任务不属于当前工作区。');
        return current;
      }, { signal }).then(async () => {
        if (!signal.aborted && sameProject(id, path)) {
          await useWorkspaceStore.getState().refresh();
          void queryClient.invalidateQueries({ queryKey: projectSourceKey(id) });
        }
      }).catch(() => { /* The linked task presents its durable result. */ });
    },
  });
  const showIndexRun = indexProject.variables?.signal === indexScope.current?.signal;

  const token = focused && !composing && !dismissed && !remembering && !streaming ? findComposerToken(text, cursor.start, cursor.end) : undefined;
  const mentionQuery = token?.kind === 'mention' ? token.query : '';
  useEffect(() => {
    if (!mentionQuery) return;
    const timer = window.setTimeout(() => setDebouncedQuery(mentionQuery), 150);
    return () => window.clearTimeout(timer);
  }, [mentionQuery]);
  const sourceLookupReady = !!mentionQuery && hasProject && mentionQuery === debouncedQuery;
  const relativeFile = projectFileCandidate(debouncedQuery);
  const sourceScope = { workspaceId, projectPath, indexId: workspace?.project_id };
  const sourceQuery = useQuery({
    ...projectTextQuery(sourceScope, debouncedQuery),
    enabled: sourceLookupReady,
  });
  const fileQuery = useQuery({
    ...projectFileQuery(sourceScope, relativeFile),
    enabled: sourceLookupReady && !!relativeFile,
  });
  const traceQuery = useQuery({
    ...projectSymbolQuery(sourceScope, debouncedQuery),
    enabled: sourceLookupReady && !!workspace?.project_id && /^[\p{L}_][\p{L}\p{N}_.:]{1,}$/u.test(debouncedQuery),
  });
  const mentionResults = sourceLookupReady ? uniqueSourceLocations([
    ...(fileQuery.data ? [fileQuery.data] : []),
    ...(Array.isArray(traceQuery.data?.matches) ? traceQuery.data.matches : []),
    ...(Array.isArray(sourceQuery.data?.results) ? sourceQuery.data.results : []),
  ], 8) : [];
  const commands: (ComposerOption & { key: Command })[] = [
    { key: 'task', label: '转为任务', disabled: taskModeBlocked, detail: taskModeBlocked ? agentSupport.reason || '先选择可用于任务的模型。' : undefined },
    { key: 'remember', label: '记住', disabled: !hasProject, detail: !hasProject ? '先打开项目目录。' : undefined },
    { key: 'index', label: '索引', disabled: !hasProject || indexProject.isPending, detail: !hasProject ? '先打开项目目录。' : indexProject.isPending ? '正在提交索引任务。' : undefined },
    { key: 'model', label: '切换模型', disabled: !!modelBusy, detail: modelBusy ? '当前暂时无法切换模型。' : undefined },
  ];
  const commandResults = token?.kind === 'command'
    ? commands.filter(command => command.label.includes(token.query)) : [];
  const options: ComposerOption[] = token?.kind === 'mention'
    ? mentionResults.map(source => {
        const location = source.file + ':' + source.start_line;
        return { key: location, label: source.symbol || location, detail: source.symbol ? location : undefined, mono: true };
      })
    : commandResults;
  const activeIndex = options.findIndex(option => option.key === activeKey);
  const chosenIndex = !options[activeIndex] || options[activeIndex].disabled
    ? options.findIndex(option => !option.disabled)
    : activeIndex;
  const activeOption = chosenIndex >= 0 ? composerOptionId(menuId, chosenIndex) : undefined;

  useEffect(() => {
    if (activeOption) document.getElementById(activeOption)?.scrollIntoView({ block: 'nearest' });
  }, [activeOption, mentionQuery]);

  let menuStatus = '';
  if (token?.kind === 'mention') {
    if (!hasProject) menuStatus = '先打开项目目录。';
    else if (!mentionQuery) menuStatus = '输入文件名或符号。';
    else if (!mentionResults.length && (mentionQuery !== debouncedQuery || sourceQuery.isFetching || fileQuery.isFetching || traceQuery.isFetching)) menuStatus = '正在搜索项目资料…';
    else if (!mentionResults.length && sourceQuery.isError) menuStatus = errMessage(sourceQuery.error);
    else if (!mentionResults.length) menuStatus = '未找到项目资料。';
    else if (sourceQuery.data?.partial) menuStatus = '部分项目文件未纳入搜索。';
  } else if (token?.kind === 'command' && !commandResults.length) {
    menuStatus = '没有匹配的命令。';
  }

  function updateText(value: string, selectionStart: number, selectionEnd = selectionStart) {
    setText(value);
    setDraftSources(current => current.filter(item => value.includes(item.marker)));
    setCursor({ start: selectionStart, end: selectionEnd });
    setDismissed(false);
    setActiveKey(undefined);
  }

  function replaceToken(current: ComposerToken, replacement: string) {
    const next = replaceComposerToken(text, current, replacement);
    if (next.text !== text) nextCursor.current = next.cursor;
    updateText(next.text, next.cursor);
    setDismissed(true);
  }

  function startMemory(content: string) {
    if (!hasProject || !sameProject()) {
      setNotice('先打开项目目录。');
      return;
    }
    saveMemory.reset();
    if (content !== text) nextCursor.current = content.length;
    updateText(content, content.length);
    setDismissed(true);
    setNotice('');
    setRemembering(true);
  }

  function activateTask(goal: string) {
    if (!agentMode) setReviewedActions(false);
    setAgentMode(true);
    setRemembering(false);
    setNotice('');
    const draft = goal.trim() ? goal : taskContext ?? '';
    if (draft !== text) {
      nextCursor.current = draft.length;
      updateText(draft, draft.length);
    } else {
      textarea.current?.focus({ preventScroll: true });
    }
    setDismissed(true);
  }

  function executeCommand(command: Command, current: ComposerToken) {
    if (commands.find(option => option.key === command)?.disabled) return;
    if (command === 'remember') {
      startMemory(text.slice(current.end).trim());
      return;
    }
    if (command === 'task') {
      activateTask(replaceComposerToken(text, current, '').text);
      return;
    }
    replaceToken(current, '');
    setNotice('');
    if (command === 'index') {
      const signal = indexScope.current?.signal;
      if (signal && projectPath) indexProject.mutate({ signal, id: workspaceId, path: projectPath, name: workspace?.name ?? '' });
    }
    else {
      setComposerModelRequest(crypto.randomUUID());
    }
  }

  function chooseOption(index: number) {
    if (!token || options[index]?.disabled || !sameProject()) return;
    if (token.kind === 'command') {
      const command = commandResults[index];
      if (command) executeCommand(command.key, token);
      return;
    }
    const source = mentionResults[index];
    if (!source) return;
    const { file, symbol, start_line, end_line, source_hash } = source;
    const marker = '@[' + file + ':' + start_line + ']';
    replaceToken(token, marker + ' ');
    setDraftSources(current => current.some(item => item.marker === marker) ? current : [...current, {
      marker, projectPath, location: { file, symbol, start_line, end_line, source_hash },
    }]);
  }

  function submit() {
    const t = text.trim();
    if ((!t && !attachments.length && !artifact) || streaming || remembering) return;
    const note = readRememberCommand(text);
    if (note !== undefined) {
      startMemory(note);
      return;
    }
    const explicit = commands.find(command => t === '/' + command.label);
    if (explicit) {
      executeCommand(explicit.key, { kind: 'command', start: text.indexOf('/'), end: text.length, query: explicit.label });
      return;
    }
    if (needsGrant || busy || blocked || capabilityBlocked || attachmentDraft.blocked) return;
    if (!sameProject() || (artifact && useEvidenceDraft.getState().artifact !== artifact)) {
      attachmentDraft.show('项目或附件已变化，请确认后重新发送。');
      return;
    }
    const sources = draftSources.filter(item => item.projectPath === projectPath && text.includes(item.marker)).map(item => item.location);
    if (onSend(t, {
      agentMode, reviewedActions: agentMode && reviewedActions, authorization: agentMode ? grant.authorization : undefined,
      ocrPurpose: ocrEnabled ? "rich_layout_recognition" : undefined,
      attachments: reuse ? previousFiles.attachments ?? [] : attachmentDraft.attachments,
      artifact: artifact?.citation, ...(sources.length ? { sources } : {}),
    })) {
      if (artifact) useEvidenceDraft.getState().remove(artifact);
      setText('');
      setDraftSources([]);
      setDismissed(true);
      setNotice('');
      setReuseMessageId(undefined);
      setOCRApprovedSelection('');
      attachmentDraft.markSent();
    }
  }

  function handleKeys(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || composing) return;
    if (token && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setDismissed(true);
      return;
    }
    if (token && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const indices = options.flatMap((option, index) => option.disabled ? [] : [index]);
      if (!indices.length) return;
      event.preventDefault();
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      const active = indices.indexOf(chosenIndex);
      setActiveKey(options[indices[(active + offset + indices.length) % indices.length]].key);
      return;
    }
    if (event.key !== 'Enter' || event.shiftKey || remembering) return;
    event.preventDefault();
    if (!token) submit();
    else if (chosenIndex >= 0) chooseOption(chosenIndex);
    else if (token.kind === 'command' && !commandResults.length) submit();
  }

  function insertTrigger(symbol: '@' | '/') {
    const field = textarea.current;
    if (!field) return;
    const { selectionStart, selectionEnd } = field;
    const needsSpace = symbol === '@' && selectionStart > 0 && /[A-Za-z0-9_.%+@-]/u.test(text[selectionStart - 1]);
    const insertion = needsSpace ? ' @' : symbol;
    const next = selectionStart + insertion.length;
    nextCursor.current = next;
    updateText(text.slice(0, selectionStart) + insertion + text.slice(selectionEnd), next);
  }

  const canSend = (!!text.trim() || attachments.length > 0 || !!artifact) && !streaming && (
    readRememberCommand(text) !== undefined ? hasProject :
      !needsGrant && !capabilityBlocked && !busy && !blocked && !attachmentDraft.blocked
  );

  return <Composer
    className={cn(dragging && 'border-border-strong')}
    data-lifecycle={lifecycleState}
    onDragOver={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = canAttach ? 'copy' : 'none';
      setDragging(canAttach);
    }}
    onDragLeave={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false);
    }}
    onDrop={event => {
      if (!event.dataTransfer.types.includes('Files')) return;
      event.preventDefault();
      setDragging(false);
      if (canAttach) attachmentDraft.add(Array.from(event.dataTransfer.files));
    }}
  >
    {(streaming || lifecycleState === 'settled') && lifecycleLabel && <p role="status" className="px-2 text-label text-text-3">{lifecycleLabel}</p>}
    {dragging && <p className="px-2 text-label text-text-2">拖放到此处添加附件</p>}
    {attachmentDraft.error && <p role="alert" className="px-2 text-label text-signal">{attachmentDraft.error}</p>}
    {previousFiles && !attachmentDraft.files.length && !streaming && <div className="flex flex-wrap items-center gap-x-2 px-2 text-label text-text-3">
      <button type="button" className="rounded-control underline underline-offset-4 hover:text-text-1" aria-pressed={!!reuse}
        onClick={() => setReuseMessageId(reuse ? undefined : previousFiles.id)}>{reuse ? '移除上次附件' : '使用上次附件'}</button>
      {reuse && <span className="max-w-full truncate">{previousFiles.attachments?.map(file => file.name).join('、')} · 本次发送会引用所选附件</span>}
    </div>}
    {selectedModel && (capabilityBlocked || agentMode && !agentSupport.known) && (
      <p role="status" className="px-2 text-label text-text-2" data-testid="chat-capability-note">{capabilityReason}</p>
    )}
    {(attachmentDraft.files.length > 0 || artifact) && (
      <div className="flex flex-wrap gap-2 border-b border-border-soft px-2 pb-2" data-testid="chat-attachments">
        {artifact && <Badge variant="outline">
          <span className="max-w-48 truncate">REA · {artifact.citation.title}</span>
          <Button type="button" variant="ghost" size="icon-sm" className="size-6" aria-label="移除 REA 记录"
            onClick={() => useEvidenceDraft.getState().remove(artifact)}><X aria-hidden="true" /></Button>
        </Badge>}
        {attachmentDraft.files.map(({ file, id, state }) => {
          const processing = state.phase === 'reading' || state.phase === 'processing';
          return <Badge key={id} variant="outline" className="max-w-full flex-wrap" data-phase={state.phase}>
            <span className="max-w-40 truncate" title={file.name}>{file.name}</span>
            {state.phase === 'reading' && <progress className="h-2 w-10" aria-label={`读取 ${file.name}`} value={state.progress} max={100} />}
            {state.phase === 'processing' && <span role="status" className="text-text-3">正在处理附件…</span>}
            {state.phase === 'ready' && <span role="status" className="text-ok">可以发送</span>}
            {state.phase === 'failed' && <>
              <span role="alert" className="whitespace-normal text-signal">{state.message}</span>
              {state.retry && <button type="button" onClick={() => attachmentDraft.retry(id)} className="rounded-control underline underline-offset-4"
                aria-label={`重试附件 ${file.name}`}>重试</button>}
            </>}
            <Button type="button" variant="ghost" size="icon-sm" className="size-6"
              aria-label={`${processing ? '取消' : '移除'}附件 ${file.name}`}
              onClick={() => attachmentDraft.remove(id)}><X aria-hidden="true" /></Button>
          </Badge>;
        })}
        {attachmentDraft.attachments.length > 0 && !remoteModel && <p className="w-full text-meta text-text-3">{hasImages ? '图像会随消息发送给所选模型。' : '相关文字节选会随消息发送给所选模型。'}</p>}
      </div>
    )}
    {notice && <p role="status" className="px-2 text-label text-text-2">{notice}</p>}
    {showIndexRun && indexProject.isError && <p role="alert" className="px-2 text-label text-signal">{errMessage(indexProject.error)}</p>}
    {showIndexRun && indexProject.isPending && <p role="status" className="px-2 text-label text-text-3">正在提交索引任务…</p>}
    {showIndexRun && indexProject.isSuccess && indexProject.data.workspace_id === workspaceId && (
      <p role="status" className="px-2 text-label text-text-2">已提交索引任务。{' '}
        <Link className="rounded-control underline underline-offset-4" to={'/chat/tasks?task=' + encodeURIComponent(indexProject.data.id)}>查看任务</Link>
      </p>
    )}
    <div className="relative">
      {token && <ComposerMenu id={menuId} label={token.kind === 'mention' ? '项目资料候选' : '输入命令候选'}
        options={options} activeIndex={chosenIndex} status={menuStatus} onChoose={chooseOption} />}
            {ocrEligible && !streaming && (
            <label className="flex items-start gap-2 px-4 pt-2.5 text-xs text-text-2">
              <input type="checkbox" className="mt-0.5 accent-brand" checked={ocrEnabled}
                disabled={!ocrModeAvailable || !deepSeekOCRAvailable || busy || attachmentDraft.blocked}
                onChange={event => setOCRApprovedSelection(event.target.checked ? ocrSelection : '')} />
              <span>DeepSeek 高清 OCR <span className="block pt-0.5 text-text-3">
                {!ocrModeAvailable ? '切回普通对话，或绑定并授权项目后使用 Agent OCR。' : deepSeekOCRAvailable
                  ? '所选的 PNG、JPEG 和 100 MiB 内的 PDF、DOCX、PPTX 原件将发送至 DeepSeek 官方 API，可能产生费用。'
                  : '请先在模型配置中保存官方 DeepSeek API 密钥。'}
                {agentMode && grant.binding && deepSeekOCRAvailable ? ' Agent 会在上传前请求批准。' : ''}
              </span></span>
            </label>
          )}
          {agentMode && <AgentGrantPrompt grant={grant} />}
    <textarea
        aria-label="输入问题"
        aria-autocomplete={token ? 'list' : undefined}
        aria-controls={token ? menuId : undefined}
        aria-activedescendant={token ? activeOption : undefined}
        ref={textarea}
        value={text}
        readOnly={saveMemory.isPending}
        rows={1}
        placeholder={remembering ? '写下要记住的项目约定…' : agentMode ? '描述你希望完成的任务…' : '输入问题，@ 引用资料，/ 查看命令'}
        className="block min-h-12 w-full resize-none rounded-control bg-transparent px-2.5 py-2 text-answer text-text-1 placeholder:text-text-3"
        onChange={event => updateText(event.target.value, event.target.selectionStart, event.target.selectionEnd)}
        onSelect={event => {
          const { selectionStart, selectionEnd } = event.currentTarget;
          if (selectionStart !== cursor.start || selectionEnd !== cursor.end) {
            setCursor({ start: selectionStart, end: selectionEnd });
            setDismissed(false);
            setActiveKey(undefined);
          }
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        onKeyDown={handleKeys}
      />
    </div>
    {remembering && <div className="flex flex-wrap items-center justify-end gap-2 px-2">
      {saveMemory.isError && <p role="alert" className="mr-auto text-label text-signal">{errMessage(saveMemory.error)}</p>}
      <Button type="button" variant="ghost" size="sm" disabled={saveMemory.isPending} onClick={() => { setRemembering(false); saveMemory.reset(); textarea.current?.focus(); }}>取消</Button>
      <Button type="button" size="sm" disabled={saveMemory.isPending || !text.trim()} onClick={() => {
        if (savingNote.current || !text.trim()) return;
        savingNote.current = true;
        saveMemory.mutate(text.trim());
      }}>
        {saveMemory.isPending ? '正在记下…' : '记住'}
      </Button>
    </div>}
    {remoteModel && !remembering && (!!text.trim() || !!attachmentDraft.attachments.length || reuse || artifact) && (
      <p className="px-2 text-label text-text-3">{ocrEnabled ? '对话、检索到的项目依据和附件文字节选会随请求发送到当前 API。' : '对话、检索到的项目依据和所选附件内容会随请求发送到当前 API。'}</p>
    )}
    <input
      ref={fileRef}
      type="file"
      accept=".txt,.log,.md,.markdown,.rst,.adoc,.json,.jsonl,.yaml,.yml,.toml,.ini,.cfg,.conf,.properties,.xml,.html,.htm,.css,.scss,.csv,.tsv,.go,.mod,.sum,.py,.pyw,.rs,.js,.jsx,.mjs,.cjs,.ts,.tsx,.vue,.svelte,.astro,.java,.kt,.kts,.cs,.fs,.vb,.c,.h,.cpp,.hpp,.cc,.swift,.rb,.php,.sh,.bash,.zsh,.ps1,.psm1,.bat,.cmd,.sql,.lua,.r,.dart,.gd,.tf,.gitignore,.editorconfig,.gitattributes,.docx,.pptx,.pdf,.png,.jpg,.jpeg"
      aria-label="对话附件"
      multiple
      className="sr-only"
      tabIndex={-1}
      onChange={event => {
        if (canAttach) attachmentDraft.add(Array.from(event.currentTarget.files ?? []));
        event.currentTarget.value = '';
      }}
    />
    <div className="flex min-w-0 flex-wrap items-end justify-between gap-2 border-t border-border-hairline pt-2">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label="对话功能" title="对话功能"><Plus aria-hidden="true" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top">
            <DropdownMenuItem disabled={taskModeBlocked} onSelect={() => {
              if (agentMode) {
                setAgentMode(false);
                setReviewedActions(false);
              } else activateTask(text);
            }}>{agentMode ? '切回普通对话' : '转为任务'}</DropdownMenuItem>
            {agentMode && <DropdownMenuCheckboxItem checked={reviewedActions} disabled={streaming} onCheckedChange={setReviewedActions}>{grant.binding ? "审阅模式" : "操作提案"}</DropdownMenuCheckboxItem>}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="选择附件"
          title={`文本、代码、PDF（最多 ${attachmentMaxMiB} MB），DOCX、PPTX（需 OCR，最多 100 MiB），或 JPEG、PNG（最多 8 MB）`}
          disabled={!canAttach} onClick={() => fileRef.current?.click()}><Kbd aria-hidden="true" className="size-6 px-0"><Paperclip className="size-3.5" /></Kbd></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="引用项目资料" title="@ 引用项目资料"
          disabled={streaming || remembering} onClick={() => insertTrigger('@')}><Kbd aria-hidden="true" className="size-6 px-0">@</Kbd></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="查看输入命令" title="/ 查看输入命令"
          disabled={streaming || remembering || !!text.trim()} onClick={() => insertTrigger('/')}><Kbd aria-hidden="true" className="size-6 px-0">/</Kbd></Button>
        <Button type="button" variant="ghost" size="sm" aria-label="对话项目" title={workspace?.name} className="max-w-36"
          disabled={!workspaceReady || streaming} onClick={() => useUiStore.getState().setProjectPickerOpen(true)}>
          <FolderOpen aria-hidden="true" /><span className="truncate">{projectPath ? workspace?.name : '项目'}</span>
        </Button>
        {agentMode && <span className="text-meta text-text-3" role="status">{grant.binding ? (reviewedActions ? '任务 · 审阅' : '任务 · 自主执行') : (reviewedActions ? '任务 · 操作待审批' : '任务 · 只读')}</span>}
      </div>
      <div className="ml-auto flex min-w-0 items-end gap-2">
        <ModelStatus model={selectedModel} readiness={modelReadiness ?? (lifecycleState === 'starting' || lifecycleState === 'offline' ? lifecycleState : undefined)} telemetry={modelTelemetry}
          control={<LocalModelPicker openRequest={composerModelRequest ?? modelOpenRequest} onOpenRequestHandled={() => {
            if (composerModelRequest) setComposerModelRequest(undefined);
            else onModelRequestHandled?.();
          }} choices={modelChoices} current={selectedModel} disabled={streaming || modelBusy} label="选择对话模型"
            className="h-8 min-w-0 max-w-44" onSelect={onModelChange} onBrowse={onConfigureModel} />}
        />
        {streaming ? (
          <Button type="button" size="icon-sm" variant="secondary" onClick={onStop} aria-label="停止生成"><Square aria-hidden="true" /></Button>
        ) : (
          <Button type="button" size="icon-sm" onClick={submit} disabled={!canSend || remembering} className="ns-send-button" aria-label="发送"><ArrowUp aria-hidden="true" /></Button>
        )}
      </div>
    </div>
  </Composer>;
}
