import { tr } from '../../lib/language.ts';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, FolderOpen, Paperclip, Plus, Square, Users, X } from 'lucide-react';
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
import { selectSessionList, useChatStore } from './chat-store';
import { findComposerToken, projectFileCandidate, readRememberCommand, replaceComposerToken, type ComposerToken } from './composer-tokens';
import { workspaceRunQuery } from './workspace-run-query';
import { CollaborationComposer } from './collaboration/CollaborationComposer';
import { buildPlan, initialTeam, saveableTeam, type Draft, type PlanScope, type Team } from './collaboration/plan';
import { collaborationHistory, recipientScope, sameRecipient, type MessageScope } from './collaboration/history';
import type { RewriteTarget } from './collaboration/writing';

interface Props {
  modelChoices: LocalModelChoice[];
  selectedModel?: ModelConfig;
  configuredModels: ModelConfig[];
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
  initialCollaboration?: Team;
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
  recipient?: MessageScope;
  rewrite?: RewriteTarget;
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

type Command = 'task' | 'collaboration' | 'remember' | 'index' | 'model';

export function ChatInput({
  modelChoices, selectedModel, configuredModels, deepSeekOCRAvailable, modelReadiness, modelTelemetry, attachmentSessionId = '', onModelChange,
  onConfigureModel, modelBusy, modelOpenRequest, onModelRequestHandled, initialAgentMode = false, taskContext, taskModeRequest, onTaskModeRequestHandled,
  initialText = '', initialCollaboration, draftRequest, lifecycleState = 'idle', lifecycleLabel = '', streaming, busy, blocked, onSend, onStop,
}: Props) {
  const [text, setText] = useState(initialText);
  const [agentMode, setAgentMode] = useState(initialAgentMode);
  const [team, setTeam] = useState<Draft | undefined>(() => initialCollaboration ? saveableTeam(initialCollaboration) : undefined);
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
  const grant = useAgentWorkspaceGrant(workspaceId, agentMode, reviewedActions, !!team);
  const needsGrant = agentMode && !!grant.binding && !grant.authorization;
  const workspace = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId));
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const projectPath = workspace?.project_path;
  const teamScope = useRef({ workspaceId, projectPath });
  const hasProject = workspaceReady && Boolean(projectPath?.trim());
  const artifact = useEvidenceDraft(state => state.artifact?.citation.workspace_id === workspaceId && state.artifact.projectPath === projectPath ? state.artifact : null);
  const attachmentDraft = useChatAttachments(workspaceId, attachmentSessionId, projectPath ?? '');
  const [reuseMessageId, setReuseMessageId] = useState<string>();
  const [ocrApprovedSelection, setOCRApprovedSelection] = useState('');
  const messages = useChatStore(state => selectSessionList(state).find(session => session.id === attachmentSessionId && (session.workspaceId ?? 'local') === workspaceId)?.messages);
  const previousFiles = useMemo(() => {
    if (!messages) return undefined;
    for (let i = messages.length - 1; i >= 0; i--) {
      const message = messages[i];
      if (message.role === 'user' && !message.evidenceSnapshotOnly && message.attachments?.length &&
        sameRecipient(message.shareScope, recipientScope(selectedModel)) &&
        !(message.shareScope?.localOnly && team && !team.localOnly) && message.sourceProjectPath === (projectPath ?? '')) return message;
    }
  }, [messages, projectPath, selectedModel, team?.localOnly]);
  const history = useMemo(() => team && messages ? collaborationHistory(messages, selectedModel, projectPath ?? '', team.localOnly) : '',
    [messages, selectedModel, !!team, team?.localOnly, projectPath]);
  const omittedHistory = useMemo(() => messages?.some(m => !sameRecipient(m.shareScope, recipientScope(selectedModel))),
    [messages, selectedModel]);
  const reuse = previousFiles && previousFiles.id === reuseMessageId && !attachmentDraft.files.length;
  const agentSupport = agentCapability(selectedModel);
  const attachments = reuse ? previousFiles.attachments ?? [] : attachmentDraft.attachments;
  const selectedFiles = reuse ? attachments : attachmentDraft.files.map(entry => entry.file);
  const hasImages = selectedFiles.some(file => /\.(png|jpe?g)$/i.test(file.name));
  const liveChoice = hasImages && selectedModel ? modelChoices.find(item => item.config?.id === selectedModel.id) : undefined;
  const ocrMaxBytes = 100 * 1024 * 1024;
  const ocrEligible = attachments.some(file => /\.(png|jpe?g|pdf|docx|pptx)$/i.test(file.name) && file.size <= ocrMaxBytes);
  const ocrModeAvailable = team ? team.mode === 'code' && !team.localOnly && !!grant.binding : !agentMode || !!grant.binding;
  const ocrSelection = JSON.stringify([agentMode, team?.mode, team?.localOnly, grant.binding, attachments.map(file => file.id)]);
  const ocrEnabled = ocrEligible && ocrModeAvailable && deepSeekOCRAvailable && ocrApprovedSelection === ocrSelection;
  const requiresOCR = attachments.some(file => file.ocr_required);
  const ocrWarning = attachments.some(file => file.ocr_required && file.size > ocrMaxBytes)
    ? tr("需要 OCR 的附件每份最多 100 MiB。")
    : requiresOCR && !ocrEnabled
      ? !ocrModeAvailable ? tr("识别这些文件需切回普通对话，或绑定并授权项目后再使用 Agent。")
        : deepSeekOCRAvailable ? tr("所选文件需要 OCR，请勾选 DeepSeek 高清 OCR。") : tr("所选文件需要 OCR，请先配置官方 DeepSeek API 密钥。")
      : '';
  const visionWarning = !team && hasImages && !ocrEnabled ? imageInputBlocker(selectedModel, agentMode) ||
    (liveChoice?.engine?.id === 'custom_llama' && liveChoice.model?.vision !== true ? tr("当前运行时尚未加载可用的视觉投影器。") : '') : '';
  const capabilityBlocked = chatCapabilityBlocker(selectedModel, agentMode) || ocrWarning || visionWarning;
  const capabilityReason = capabilityBlocked || (agentMode ? agentSupport.reason : '');
  const taskModeBlocked = streaming || !agentMode && (agentSupport.blocked || !selectedModel || selectedModel.enabled === false);
  const canAttach = !!attachmentSessionId && !streaming && !busy && !remembering;
  const remoteModel = selectedModel && !isLocalModel(selectedModel);
  const sources = draftSources.filter(item => item.projectPath === projectPath && text.includes(item.marker)).map(item => item.location);
  const scope: PlanScope = {
    models: configuredModels, controller: selectedModel, text, files: attachments, sources, workspaceId,
    projectBinding: workspace?.project_binding_id, indexId: workspace?.project_id, history, ocr: ocrEnabled, grant: grant.authorization,
  };
  const plan = team && buildPlan(scope, team);
  const problem = !plan ? '' : grant.pending ? tr("正在核对协作服务…")
    : grant.grantFailed ? tr("协作服务暂不可用。") : !grant.collaborationSupported ? tr("当前后端不支持多模型协作，请更新桌面服务。")
    : artifact ? tr("此 REA 记录仅用于普通对话。请移除记录或关闭协作。") : plan.blocker;

  // Each approval belongs to this attachment selection and this send mode.
  useEffect(() => { setOCRApprovedSelection(''); }, [ocrSelection, deepSeekOCRAvailable]);

  useEffect(() => {
    setAgentMode(initialAgentMode);
    setReviewedActions(!!initialCollaboration);
  }, [initialAgentMode]);

  useEffect(() => {
    setDraftSources([]);
    if (teamScope.current.workspaceId !== workspaceId || teamScope.current.projectPath !== projectPath) {
      setTeam(undefined);
      teamScope.current = { workspaceId, projectPath };
    }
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
      setNotice(agentSupport.reason || tr("先选择可用于任务的模型。"));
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
      if (!hasProject || !sameProject()) throw new Error(tr("项目已切换，请重新选择记忆。"));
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
      setNotice(tr("已记到项目记忆。"));
      requestAnimationFrame(() => textarea.current?.focus({ preventScroll: true }));
    },
  });
  const indexProject = useMutation({
    mutationFn: async ({ signal, id, path, name }: { signal: AbortSignal; id: string; path: string; name: string }) => {
      if (signal.aborted || !sameProject(id, path)) throw new Error(tr("项目已切换，请重新选择索引目录。"));
      return api.submitWorkspaceRun(id, 'index', (tr("索引 ·") + " ") + name, {});
    },
    onSuccess: (run, { signal, id, path }) => {
      void queryClient.invalidateQueries({ queryKey: workspaceRunQuery(id).queryKey });
      if (signal.aborted || run.workspace_id !== id) return;
      void waitForWorkspaceRun(run.id, async runId => {
        const current = await api.getWorkspaceRun(runId);
        if (current.workspace_id !== id) throw new Error(tr("索引任务不属于当前工作区。"));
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
    { key: 'task', label: tr("转为任务"), disabled: taskModeBlocked, detail: taskModeBlocked ? agentSupport.reason || tr("先选择可用于任务的模型。") : undefined },
    { key: 'collaboration', label: tr("协作"), detail: tr("分配角色，共同研究、写作或编程") },
    { key: 'remember', label: tr("记住"), disabled: !hasProject, detail: !hasProject ? tr("先打开项目目录。") : undefined },
    { key: 'index', label: tr("索引"), disabled: !hasProject || indexProject.isPending, detail: !hasProject ? tr("先打开项目目录。") : indexProject.isPending ? tr("正在提交索引任务。") : undefined },
    { key: 'model', label: tr("切换模型"), disabled: !!modelBusy, detail: modelBusy ? tr("当前暂时无法切换模型。") : undefined },
  ];
  const commandResults = token?.kind === 'command'
    ? commands.filter(command => command.label.toLowerCase().includes(token.query.toLowerCase()) || command.key.startsWith(token.query.toLowerCase())) : [];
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
    if (!hasProject) menuStatus = tr("先打开项目目录。");
    else if (!mentionQuery) menuStatus = tr("输入文件名或符号。");
    else if (!mentionResults.length && (mentionQuery !== debouncedQuery || sourceQuery.isFetching || fileQuery.isFetching || traceQuery.isFetching)) menuStatus = tr("正在搜索项目资料…");
    else if (!mentionResults.length && sourceQuery.isError) menuStatus = errMessage(sourceQuery.error);
    else if (!mentionResults.length) menuStatus = tr("未找到项目资料。");
    else if (sourceQuery.data?.partial) menuStatus = tr("部分项目文件未纳入搜索。");
  } else if (token?.kind === 'command' && !commandResults.length) {
    menuStatus = tr("没有匹配的命令。");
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
      setNotice(tr("先打开项目目录。"));
      return;
    }
    saveMemory.reset();
    if (content !== text) nextCursor.current = content.length;
    updateText(content, content.length);
    setDismissed(true);
    setNotice('');
    setRemembering(true);
    setTeam(undefined);
  }

  function activateTask(goal: string) {
    setTeam(undefined);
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

  function toggleTeam(open: boolean) {
    setAgentMode(false);
    setRemembering(false);
    setReviewedActions(open);
    setTeam(open ? initialTeam(configuredModels, selectedModel) : undefined);
    setNotice('');
    setDismissed(true);
    textarea.current?.focus({ preventScroll: true });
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
    if (command === 'collaboration') { toggleTeam(true); return; }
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
    const explicit = commands.find(command => t.toLowerCase() === '/' + command.label.toLowerCase() || t.toLowerCase() === '/' + command.key);
    if (explicit) {
      executeCommand(explicit.key, { kind: 'command', start: text.indexOf('/'), end: text.length, query: explicit.label });
      return;
    }
    if (/^\/(?:协作|collaborate|collaboration)\s/iu.test(t)) {
      updateText(t.replace(/^\/(?:协作|collaborate|collaboration)\s+/iu, ''), t.length);
      toggleTeam(true);
      return;
    }
    if (needsGrant || busy || blocked || capabilityBlocked || attachmentDraft.blocked || problem || plan && !plan.authorization) return;
    if (!sameProject() || (artifact && useEvidenceDraft.getState().artifact !== artifact)) {
      attachmentDraft.show(tr("项目或附件已变化，请确认后重新发送。"));
      return;
    }
    if (onSend(t, {
      agentMode: agentMode || !!plan, reviewedActions: (agentMode || plan?.mode === 'code') && reviewedActions,
      authorization: plan ? plan.authorization : agentMode ? grant.authorization : undefined,
      ocrPurpose: ocrEnabled ? "rich_layout_recognition" : undefined,
      attachments: reuse ? previousFiles.attachments ?? [] : attachmentDraft.attachments,
      artifact: artifact?.citation, ...(sources.length ? { sources } : {}),
    })) {
      if (artifact) useEvidenceDraft.getState().remove(artifact);
      setText('');
      if (team) toggleTeam(false);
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
      !needsGrant && !capabilityBlocked && !busy && !blocked && !attachmentDraft.blocked && !problem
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
    {dragging && <p className="px-2 text-label text-text-2">{tr("拖放到此处添加附件")}</p>}
    {attachmentDraft.error && <p role="alert" className="px-2 text-label text-signal">{attachmentDraft.error}</p>}
    {omittedHistory && !team && <p role="status" className="px-2 text-label text-text-3">{tr("已隔离其他连接的协作记录。切回原会话模型可继续引用。")}</p>}
    {team && plan && <CollaborationComposer scope={scope} plan={plan} draft={team} grant={grant} update={setTeam}
      close={() => toggleTeam(false)} review={reviewedActions} onReview={setReviewedActions} problem={problem}
      disabled={!!(streaming || busy)} />}
    {previousFiles && !attachmentDraft.files.length && !streaming && <div className="flex flex-wrap items-center gap-x-2 px-2 text-label text-text-3">
      <button type="button" className="rounded-control underline underline-offset-4 hover:text-text-1" aria-pressed={!!reuse}
        onClick={() => setReuseMessageId(reuse ? undefined : previousFiles.id)}>{reuse ? tr("移除上次附件") : tr("使用上次附件")}</button>
      {reuse && <span className="max-w-full truncate">{previousFiles.attachments?.map(file => file.name).join('、')} {tr("· 本次发送会引用所选附件")}</span>}
    </div>}
    {selectedModel && (capabilityBlocked || agentMode && !agentSupport.known) && (
      <p role="status" className="px-2 text-label text-text-2" data-testid="chat-capability-note">{capabilityReason}</p>
    )}
    {(attachmentDraft.files.length > 0 || artifact) && (
      <div className="flex flex-wrap gap-2 border-b border-border-soft px-2 pb-2" data-testid="chat-attachments">
        {artifact && <Badge variant="outline">
          <span className="max-w-48 truncate">REA · {artifact.citation.title}</span>
          <Button type="button" variant="ghost" size="icon-sm" className="size-6" aria-label={tr("移除 REA 记录")}
            onClick={() => useEvidenceDraft.getState().remove(artifact)}><X aria-hidden="true" /></Button>
        </Badge>}
        {attachmentDraft.files.map(({ file, id, state }) => {
          const processing = state.phase === 'reading' || state.phase === 'processing';
          return <Badge key={id} variant="outline" className="max-w-full flex-wrap" data-phase={state.phase}>
            <span className="max-w-40 truncate" title={file.name}>{file.name}</span>
            {state.phase === 'reading' && <progress className="h-2 w-10" aria-label={tr("读取 {0}", file.name)} value={state.progress} max={100} />}
            {state.phase === 'processing' && <span role="status" className="text-text-3">{tr("正在处理附件…")}</span>}
            {state.phase === 'ready' && <span role="status" className="text-ok">{tr("可以发送")}</span>}
            {state.phase === 'failed' && <>
              <span role="alert" className="whitespace-normal text-signal">{state.message}</span>
              {state.retry && <button type="button" onClick={() => attachmentDraft.retry(id)} className="rounded-control underline underline-offset-4"
                aria-label={tr("重试附件 {0}", file.name)}>{tr("重试")}</button>}
            </>}
            <Button type="button" variant="ghost" size="icon-sm" className="size-6"
              aria-label={tr("{0}附件 {1}", processing ? tr('取消') : tr('移除'), file.name)}
              onClick={() => attachmentDraft.remove(id)}><X aria-hidden="true" /></Button>
          </Badge>;
        })}
        {attachmentDraft.attachments.length > 0 && !remoteModel && !team && <p className="w-full text-meta text-text-3">{hasImages ? tr("图像会随消息发送给所选模型。") : tr("相关文字节选会随消息发送给所选模型。")}</p>}
      </div>
    )}
    {notice && <p role="status" className="px-2 text-label text-text-2">{notice}</p>}
    {showIndexRun && indexProject.isError && <p role="alert" className="px-2 text-label text-signal">{errMessage(indexProject.error)}</p>}
    {showIndexRun && indexProject.isPending && <p role="status" className="px-2 text-label text-text-3">{tr("正在提交索引任务…")}</p>}
    {showIndexRun && indexProject.isSuccess && indexProject.data.workspace_id === workspaceId && (
      <p role="status" className="px-2 text-label text-text-2">{tr("已提交索引任务。")}{' '}
        <Link className="rounded-control underline underline-offset-4" to={'/chat/tasks?task=' + encodeURIComponent(indexProject.data.id)}>{tr("查看任务")}</Link>
      </p>
    )}
    <div className="relative">
      {token && <ComposerMenu id={menuId} label={token.kind === 'mention' ? tr("项目资料候选") : tr("输入命令候选")}
        options={options} activeIndex={chosenIndex} status={menuStatus} onChoose={chooseOption} />}
            {ocrEligible && !streaming && (!team || ocrModeAvailable) && (
            <label className="flex items-start gap-2 px-4 pt-2.5 text-xs text-text-2">
              <input type="checkbox" className="mt-0.5 accent-brand" checked={ocrEnabled}
                disabled={!ocrModeAvailable || !deepSeekOCRAvailable || busy || attachmentDraft.blocked}
                onChange={event => setOCRApprovedSelection(event.target.checked ? ocrSelection : '')} />
              <span>{tr("DeepSeek 高清 OCR")} <span className="block pt-0.5 text-text-3">
                {!ocrModeAvailable ? tr("切回普通对话，或绑定并授权项目后使用 Agent OCR。") : deepSeekOCRAvailable
                  ? tr("所选的 PNG、JPEG 和 100 MiB 内的 PDF、DOCX、PPTX 原件将发送至 DeepSeek 官方 API，可能产生费用。")
                  : tr("请先在模型配置中保存官方 DeepSeek API 密钥。")}
                {(agentMode || plan?.mode === 'code') && grant.binding && deepSeekOCRAvailable ? (" " + tr("Agent 会在上传前请求批准。")) : ''}
              </span></span>
            </label>
          )}
          {agentMode && <AgentGrantPrompt grant={grant} />}
    <textarea
        data-chat-input="" aria-label={tr("输入问题")}
        aria-autocomplete={token ? 'list' : undefined}
        aria-controls={token ? menuId : undefined}
        aria-activedescendant={token ? activeOption : undefined}
        ref={textarea}
        value={text}
        readOnly={saveMemory.isPending}
        rows={1}
        placeholder={remembering ? tr("写下要记住的项目约定…") : team ? tr("描述协作目标、限制和期望的成果…") : agentMode ? tr("描述你希望完成的任务…") : tr("输入问题，@ 引用资料，/ 查看命令")}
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
      <Button type="button" variant="ghost" size="sm" disabled={saveMemory.isPending} onClick={() => { setRemembering(false); saveMemory.reset(); textarea.current?.focus(); }}>{tr("取消")}</Button>
      <Button type="button" size="sm" disabled={saveMemory.isPending || !text.trim()} onClick={() => {
        if (savingNote.current || !text.trim()) return;
        savingNote.current = true;
        saveMemory.mutate(text.trim());
      }}>
        {saveMemory.isPending ? tr("正在记下…") : tr("记住")}
      </Button>
    </div>}
    {remoteModel && !team && !remembering && (!!text.trim() || !!attachmentDraft.attachments.length || reuse || artifact) && (
      <p className="px-2 text-label text-text-3">{ocrEnabled ? tr("对话、检索到的项目依据和附件文字节选会随请求发送到当前 API。") : tr("对话、检索到的项目依据和所选附件内容会随请求发送到当前 API。")}</p>
    )}
    <input
      ref={fileRef}
      type="file"
      accept=".txt,.log,.md,.markdown,.rst,.adoc,.json,.jsonl,.yaml,.yml,.toml,.ini,.cfg,.conf,.properties,.xml,.html,.htm,.css,.scss,.csv,.tsv,.go,.mod,.sum,.py,.pyw,.rs,.js,.jsx,.mjs,.cjs,.ts,.tsx,.vue,.svelte,.astro,.java,.kt,.kts,.cs,.fs,.vb,.c,.h,.cpp,.hpp,.cc,.swift,.rb,.php,.sh,.bash,.zsh,.ps1,.psm1,.bat,.cmd,.sql,.lua,.r,.dart,.gd,.tf,.gitignore,.editorconfig,.gitattributes,.docx,.pptx,.pdf,.png,.jpg,.jpeg"
      aria-label={tr("对话附件")}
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
          <DropdownMenuTrigger asChild><Button type="button" variant="ghost" size="icon-sm" aria-label={tr("对话功能")} title={tr("对话功能")}><Plus aria-hidden="true" /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top">
            <DropdownMenuItem disabled={taskModeBlocked} onSelect={() => {
              if (agentMode) {
                setAgentMode(false);
                setReviewedActions(false);
              } else activateTask(text);
            }}>{agentMode ? tr("切回普通对话") : tr("转为任务")}</DropdownMenuItem>
            {agentMode && <DropdownMenuCheckboxItem checked={reviewedActions} disabled={streaming} onCheckedChange={setReviewedActions}>{grant.binding ? tr("审阅模式") : tr("操作提案")}</DropdownMenuCheckboxItem>}
          </DropdownMenuContent>
        </DropdownMenu>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("选择附件")}
          title={tr("文本、代码、PDF（最多 {0} MB），DOCX、PPTX（需 OCR，最多 100 MiB），或 JPEG、PNG（最多 8 MB）", attachmentMaxMiB)}
          disabled={!canAttach} onClick={() => fileRef.current?.click()}><Kbd aria-hidden="true" className="size-6 px-0"><Paperclip className="size-3.5" /></Kbd></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("引用项目资料")} title={tr("@ 引用项目资料")}
          disabled={streaming || remembering} onClick={() => insertTrigger('@')}><Kbd aria-hidden="true" className="size-6 px-0">@</Kbd></Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label={tr("查看输入命令")} title={tr("/ 查看输入命令")}
          disabled={streaming || remembering || !!text.trim()} onClick={() => insertTrigger('/')}><Kbd aria-hidden="true" className="size-6 px-0">/</Kbd></Button>
        <Button type="button" variant="ghost" size="sm" aria-label={tr("对话项目")} title={workspace?.name} className="max-w-36"
          disabled={!workspaceReady || streaming} onClick={() => useUiStore.getState().setProjectPickerOpen(true)}>
          <FolderOpen aria-hidden="true" /><span className="truncate">{projectPath ? workspace?.name : tr("项目")}</span>
        </Button>
        <Button type="button" variant={team ? 'secondary' : 'ghost'} size="sm" aria-label={tr("协作")} aria-pressed={!!team}
          title={tr("协作 · 为本轮研究、写作或编程选择分工")} disabled={streaming || remembering || !workspaceReady}
          onClick={() => toggleTeam(!team)}><Users aria-hidden="true" />{tr("协作")}</Button>
        {agentMode && <span className="text-meta text-text-3" role="status">{grant.binding ? (reviewedActions ? tr("任务 · 审阅") : tr("任务 · 自主执行")) : (reviewedActions ? tr("任务 · 操作待审批") : tr("任务 · 只读"))}</span>}
      </div>
      <div className="ml-auto flex min-w-0 items-end gap-2">
        <ModelStatus model={selectedModel} readiness={modelReadiness ?? (lifecycleState === 'starting' || lifecycleState === 'offline' ? lifecycleState : undefined)} telemetry={modelTelemetry}
          control={<LocalModelPicker openRequest={composerModelRequest ?? modelOpenRequest} onOpenRequestHandled={() => {
            if (composerModelRequest) setComposerModelRequest(undefined);
            else onModelRequestHandled?.();
          }} choices={modelChoices} current={selectedModel} disabled={streaming || modelBusy} label={tr("选择对话模型")}
            className="h-8 min-w-0 max-w-44" onSelect={onModelChange} onBrowse={onConfigureModel} />}
        />
        {streaming ? (
          <Button type="button" size="icon-sm" variant="secondary" onClick={onStop} aria-label={tr("停止生成")}><Square aria-hidden="true" /></Button>
        ) : (
          <Button type="button" size="icon-sm" onClick={submit} disabled={!canSend || remembering} className="ns-send-button" aria-label={tr("发送")}><ArrowUp aria-hidden="true" /></Button>
        )}
      </div>
    </div>
  </Composer>;
}
