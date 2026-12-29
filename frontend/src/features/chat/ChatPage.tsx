import { tr } from '../../lib/language.ts';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";
import { useBackend } from "@/hooks/useBackend";
import { selectSessionList, useChatStore, useChatPersistence } from "./chat-store";
import { cancelGeneration, sendChat, useGenerationStore } from "./chat-runtime";
import { ChatInput, type ChatSubmitOptions } from "./ChatInput";
import { Button } from "@/components/ui/button";
import { EmptyState } from '@/components/workbench/EmptyState';
import { ViewHeader } from '@/components/workbench/ViewHeader';
import { chatModelReadiness } from '@/components/workbench/ModelStatus';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { LoadingState } from "@/components/ui/feedback";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { activeWorkspaceSession, sessionsInWorkspace, splitProjectReferences } from "./chat-backup";
import { consumedModelChatState, modelChatSessionPlan, readModelChatIntent, resolveModelChatIntent } from './model-chat-intent';
import { chatCapabilityBlocker, selectedChatModel } from '@/lib/model-capabilities';
import { generationLabel } from './chat-progress';
import { recipientScope } from './collaboration/history';
import { api, errMessage, type ModelConfig } from '@/lib/api';
import { engineIdentity, useEnginePreferences, useLocalEngines } from '@/features/gateway/local-engine';
import { isLocalModel, localEngineForModel, localEngineName, chatModelChoices, modelConnectionKey, modelIsOnline, needsModelSetup, portableConflict, type LocalModelChoice, type ModelTarget } from '@/features/gateway/local-model-match';
import { ConversationMemory, memoryRevisionInstruction, type MemoryRevisionRequest } from './ConversationMemory';
import { useConversationSuggestion } from './use-conversation-suggestion';
import { ProjectBrief } from './ProjectBrief';
import './chat-layout.css';

const MessageBubble = lazy(() => import("./MessageBubble").then((module) => ({ default: module.MessageBubble })));
const ModelConnectionWizard = lazy(() => import('@/features/gateway/ModelConnectionWizard').then(module => ({ default: module.ModelConnectionWizard })));
const TaskConversation = lazy(() => import('./TaskConversation').then(module => ({ default: module.TaskConversation })));

function readingSelection(scroller: HTMLElement) {
  const selection = window.getSelection();
  return !!selection && !selection.isCollapsed && scroller.contains(selection.anchorNode);
}

export function ChatPage() {
  const location = useLocation();
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const task = new URLSearchParams(location.search).get('task');
  if (task && task !== 'new') return <Suspense fallback={<LoadingState label={tr("正在打开任务…")} />}><TaskConversation key={`${workspaceId}:${task}`} runId={task} /></Suspense>;
  return <ChatConversation taskDraft={task === 'new'} />;
}

function ChatConversation({ taskDraft }: { taskDraft: boolean }) {
  const ready = useChatPersistence((state) => state.ready);
  const { models, modelsReady, modelsError, loadModels, health, deepSeekOCRAvailable } = useBackend();
  const location = useLocation();
  const navigate = useNavigate();
  // MessageBubble subscribes to partial tokens. Keep the composer and history stable between batches.
  const allSessions = useChatStore(selectSessionList);
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const project = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId));
  const projectPath = project?.project_path ?? '';
  const workspaceModelId = project?.default_model_id ?? '';
  const sessions = useMemo(() => sessionsInWorkspace(allSessions, workspaceId), [allSessions, workspaceId]);
  const activeId = useChatStore((state) => state.activeId);
  const setModel = useChatStore((state) => state.setModel);
  const syncModel = useChatStore(state => state.syncModel);
  const modelSelection = useChatStore(state => state.modelSelection);
  const modelSelectionError = useChatStore(state => state.modelSelectionError);
  const [restoredSession, setRestoredSession] = useState<string|null>(null), [restoreAttempt, setRestoreAttempt] = useState(0);
  const pageMounted = useRef(true);
  useEffect(()=>{pageMounted.current=true;return()=>{pageMounted.current=false;};},[]);
  const generation = useGenerationStore((state) => state.active);
  const [capabilityError, setCapabilityError] = useState('');
  const [searchTarget, setSearchTarget] = useState<{ sessionId: string; messageId: string; request: number } | null>(null);
  const searchRequestRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const messagesResize = useRef<ResizeObserver>();
  const nearBottom = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const [settledChatKey, setSettledChatKey] = useState<string>();
  const streamingChatKey = useRef<string>();
  const pageRef = useRef<HTMLDivElement>(null);
  const intentEntry = `${location.key}:${location.search}`;
  // Capture the originating workspace once; a late metadata response cannot cross a workspace switch.
  const intentRef = useRef({ entry: intentEntry, intent: readModelChatIntent(location.search, location.key, workspaceId) });
  if (intentRef.current.entry !== intentEntry) intentRef.current = { entry: intentEntry, intent: readModelChatIntent(location.search, location.key, workspaceId) };
  const intent = intentRef.current.intent;
  const handledIntents = useRef(new Set<string>());
  const intentResolution = resolveModelChatIntent(intent, { models, modelsReady, modelsError, persistenceReady: ready, workspaceReady, workspaceId, historyState: location.state });
  const intentPending = !!intent && intentResolution.status !== 'consumed';
  const usableModels = useMemo(() => models.filter(model => model.enabled !== false), [models]);
  const session = sessions.find(item => item.id === activeId);
  const draftSessionId = useMemo(() => crypto.randomUUID(), [workspaceId, session?.id]);
  const composerSessionId = session?.id ?? draftSessionId;
  const chatKey = `${workspaceId}:${composerSessionId}`;
  const justSettled = settledChatKey === chatKey;
  const [draftRequest, setDraftRequest] = useState<{ id: string; key: string; text: string }>();
  const [memoryRevision, setMemoryRevision] = useState<MemoryRevisionRequest>();
  const [setup, setSetup] = useState<{ preferred?: ModelTarget & { id?: string }; workspaceId: string; sessionId?: string; draftId: string } | null>(null);
  const setupRef = useRef(setup);
  setupRef.current = setup;
  const openSetup = (preferred?: ModelTarget & { id?: string }) => setSetup({ preferred, workspaceId, sessionId: session?.id, draftId: draftSessionId });
  const { engines, operate, refetch: scanEngines, isFetching: scanningEngines, isPending: readingEngines } = useLocalEngines(projectPath, workspaceReady && modelsReady);
  const effectiveModel = selectedChatModel(models, session?.modelId ?? '', workspaceModelId);
  const modelChoices = useMemo(() => chatModelChoices(models, engines, effectiveModel?.id), [models, engines, effectiveModel]);
  const engine = localEngineForModel(engines, effectiveModel);
  const competingEngine = portableConflict(engines, engine);
  const grant = useEnginePreferences(state => effectiveModel && state.grants[effectiveModel.id]);
  const identity = effectiveModel && engine ? engineIdentity(effectiveModel, engine) : '';
  const permission = !!grant && grant === identity;
  const localAttempt = useRef('');
  const [localOperation, setLocalOperation] = useState<{ key: string; busy: boolean; error: string }>();
  useEffect(() => { setCapabilityError(''); }, [session?.id, session?.modelId, workspaceModelId, models]);
  const streaming = !!generation && generation.sessionId === session?.id;
  const generatingMessage = streaming ? session?.messages.find(message => message.id === generation.messageId) : undefined;
  const otherGeneration = !!generation && !streaming;
  const localStarting = localOperation?.key === identity && localOperation.busy || engine?.state === 'starting';
  const localChoice = effectiveModel && modelChoices.find(choice => choice.config?.id === effectiveModel.id);
  const localOffline = !!engine && !modelIsOnline(localChoice);
  useEffect(() => {
    if (streaming) {
      streamingChatKey.current = chatKey;
      setSettledChatKey(undefined);
      return;
    }
    if (streamingChatKey.current !== chatKey) return;
    streamingChatKey.current = undefined;
    const latestMessage = session?.messages[session.messages.length - 1];
    if (latestMessage?.role === 'assistant' && (!latestMessage.status || latestMessage.status === 'completed') && latestMessage.content) {
      setSettledChatKey(chatKey);
    }
  }, [streaming, chatKey, session?.messages]);
  useEffect(() => {
    if (!settledChatKey) return;
    const timer = setTimeout(() => setSettledChatKey(undefined), 1400);
    return () => clearTimeout(timer);
  }, [settledChatKey]);
  useEffect(() => {
    if (!identity) { localAttempt.current = ''; return; }
    if (!ready || !workspaceReady || !session || restoredSession !== session.id || effectiveModel?.enabled === false || !engine || !(engine.can_start ?? engine.installed) || !permission || setup || generation || competingEngine || localAttempt.current === identity) return;
    localAttempt.current = identity;
    if (engine.state !== 'stopped') return;
    setLocalOperation({ key: identity, busy: true, error: '' });
    void operate(engine, 'start', effectiveModel?.model_name).then(next => {
      setLocalOperation({ key: identity, busy: false, error: next.state === 'online' ? '' : next.error || tr("本地服务未能启动。") });
    }, error => setLocalOperation({ key: identity, busy: false, error: errMessage(error) }));
  }, [engine, identity, permission, setup, generation, operate, ready, workspaceReady, session?.id, restoredSession, effectiveModel?.enabled, competingEngine]);
  useEffect(()=>{
    if(!ready||!session||streaming||modelSelection||intentPending)return;
    let current=true;setRestoredSession(null);
    void syncModel(session.id).then(ok=>{if(current&&ok)setRestoredSession(session.id);});
    return()=>{current=false;};
  },[ready,session?.id,streaming,modelSelection,intentPending,syncModel,restoreAttempt,models]);
  const hasSearchTarget = searchTarget?.sessionId === session?.id && !!session?.messages.some((message) => message.id === searchTarget?.messageId);
  const onMessagesMount = useCallback((node: HTMLDivElement | null) => {
    messagesResize.current?.disconnect();
    const scroller = node?.parentElement;
    if (!node || !scroller || hasSearchTarget) return;
    const follow = () => {
      if (!nearBottom.current) return;
      if (readingSelection(scroller)) {
        if (scroller.scrollHeight > scroller.clientHeight + scroller.scrollTop + 1) {
          nearBottom.current = false;
          setShowLatest(true);
        }
        return;
      }
      scroller.scrollTop = scroller.scrollHeight;
    };
    follow();
    // Streamed Markdown lays out after the message store updates.
    messagesResize.current = new ResizeObserver(follow);
    messagesResize.current.observe(node);
  }, [hasSearchTarget]);

  const selectHistory = useCallback((sessionId: string, messageId?: string) => {
    useChatStore.getState().setActive(sessionId);
    // Choosing history explicitly cancels a pending model start instead of changing that conversation.
    if (intent && intentPending && sessionId) navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, {
      replace: true, state: consumedModelChatState(location.state, intent, workspaceId, sessionId),
    });
    nearBottom.current = !messageId;
    setShowLatest(false);
    setSearchTarget(messageId ? { sessionId, messageId, request: ++searchRequestRef.current } : null);
  }, [intent, intentPending, location.pathname, location.search, location.hash, location.state, navigate, workspaceId]);

  useEffect(() => {
    setMemoryRevision(undefined);
  }, [workspaceId, projectPath, session?.id]);

  useEffect(() => {
    if (!ready || !workspaceReady) return;
    const source = location.state?.memorySource;
    if (source?.workspaceId === workspaceId && allSessions.some(item => (item.workspaceId ?? 'local') === workspaceId && item.id === source.sessionId && item.messages.some(message => message.id === source.messageId))) {
      useChatStore.getState().setActive(source.sessionId);
      navigate('/chat', { replace: true, state: { historySelection: { sessionId: source.sessionId, messageId: source.messageId } } });
      return;
    }
    if (location.state?.memoryWorkspaceId === workspaceId && typeof location.state.memoryId === 'string') {
      setMemoryRevision({ id: location.key, instruction: '', memoryId: location.state.memoryId });
      navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
    }
  // Handle an explicit navigation handoff once, including after initial store hydration.
  }, [location.key, ready, workspaceReady, workspaceId]);

  useEffect(() => {
    const selection = location.state?.historySelection;
    if (!selection || selection.sessionId !== useChatStore.getState().activeId) {
      setSearchTarget(null);
      nearBottom.current = true;
      return;
    }
    nearBottom.current = false;
    setShowLatest(false);
    setSearchTarget({ sessionId: selection.sessionId, messageId: selection.messageId, request: ++searchRequestRef.current });
  }, [location.key, location.state]);

  const acceptModelIntent = useCallback(async (modelId: string) => {
    if (!intent || !ready || !workspaceReady || useWorkspaceStore.getState().activeId !== workspaceId) return;
    const state = useChatStore.getState();
    if (state.modelSelection) return;
    const selected = models.find(model => model.id === modelId && model.enabled !== false);
    if (!selected) return;
    const local = modelChoices.find(choice => choice.config?.id === selected.id)
      ?? modelChoices.find(choice => choice.key === modelConnectionKey(selected));
    if (local && needsModelSetup(local)) {
      handledIntents.current.add(intentEntry);
      setSetup({ preferred: selected, workspaceId, draftId: draftSessionId });
      return;
    }
    const current = activeWorkspaceSession(state.sessions, state.activeId, workspaceId);
    const plan = modelChatSessionPlan(current, workspaceId, useGenerationStore.getState().active?.sessionId ?? null);
    const sessionId = plan.create ? state.newSession() : plan.sessionId;
    if (!sessionId) return;
    handledIntents.current.add(intentEntry);
    useChatStore.getState().setActive(sessionId);
    if (!await useChatStore.getState().setModel(modelId)) return;
    if (!pageMounted.current || intentRef.current.entry !== intentEntry || useChatStore.getState().activeId !== sessionId || useWorkspaceStore.getState().activeId !== workspaceId) return;
    setSearchTarget(null);
    nearBottom.current = true;
    setShowLatest(false);
    navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, {
      replace: true, state: consumedModelChatState(location.state, intent, workspaceId, sessionId),
    });
  }, [intent, intentEntry, ready, workspaceReady, workspaceId, models, modelChoices, draftSessionId, navigate, location.pathname, location.search, location.hash, location.state]);

  useEffect(() => {
    if (!scanningEngines && !modelSelection && intent && intentResolution.status === 'ready' && !handledIntents.current.has(intentEntry)) void acceptModelIntent(intentResolution.model.id);
  }, [scanningEngines, modelSelection, intent, intentEntry, intentResolution.status, intentResolution.model?.id, acceptModelIntent]);
  useEffect(() => {
    if (!ready || !workspaceReady || intentPending || hasSearchTarget) return;
    const frame = requestAnimationFrame(() => pageRef.current?.querySelector<HTMLTextAreaElement>('textarea[data-chat-input]')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [ready, workspaceReady, session?.id, intentPending, hasSearchTarget]);
  useEffect(() => {
    if (hasSearchTarget) return;
    if (searchTarget) setSearchTarget(null);
    if (nearBottom.current && scrollRef.current && !readingSelection(scrollRef.current)) scrollRef.current.scrollTop = session?.messages.length ? scrollRef.current.scrollHeight : 0;
  }, [session?.messages, activeId, hasSearchTarget, searchTarget]);

  const send = useCallback((text: string, options?: Partial<ChatSubmitOptions> & { regenerateFrom?: string }) => {
    if (!ready || !workspaceReady || !usableModels.length || intentPending || modelSelection || localOffline || localStarting || (session && restoredSession !== session.id)) return false;
    const state = useChatStore.getState(), workspace = useWorkspaceStore.getState();
    const current = state.sessions.find(item => item.id === state.activeId && (item.workspaceId ?? 'local') === workspaceId);
    // Attachments are read asynchronously; recheck the live binding before any
    // history mutation rather than relying on the pre-read render closure.
    if (state.modelSelection || workspace.activeId !== workspaceId || current?.id !== session?.id) return false;
    const revision = !options?.agentMode && !options?.regenerateFrom && !options?.attachments?.length && !options?.artifact && !options?.sources?.length ? memoryRevisionInstruction(text) : null;
    if (revision !== null) {
      setMemoryRevision({ id: crypto.randomUUID(), instruction: revision });
      nearBottom.current = true;
      return true;
    }
    const currentDefault = workspace.workspaces.find(item => item.id === workspaceId)?.default_model_id ?? '';
    const controller = selectedChatModel(models, current?.modelId ?? '', currentDefault);
    const blocker = chatCapabilityBlocker(controller, !!options?.agentMode && !options.authorization?.collaboration);
    if (blocker) { setCapabilityError(blocker); return false; }
    setCapabilityError('');
    const id = current?.id ?? state.newSession(draftSessionId);
    const started = !!id && sendChat(id, text, { ...options, recipient: recipientScope(controller) });
    if (!started && options?.authorization?.collaboration) setCapabilityError(tr("会话模型或项目范围已变化，请重新核对协作分工。"));
    if (started) { setSearchTarget(null); nearBottom.current = true; setShowLatest(false); }
    return started;
  }, [session, models, workspaceId, ready, workspaceReady, usableModels.length, intentPending, modelSelection, restoredSession, draftSessionId, localOffline, localStarting]);
  async function useSetupModel(model: ModelConfig) {
    if (!pageMounted.current || !setup || setup !== setupRef.current || useWorkspaceStore.getState().activeId !== setup.workspaceId) throw new Error(tr("工作区已切换，请重新选择模型。"));
    const state = useChatStore.getState();
    const current = activeWorkspaceSession(state.sessions, state.activeId, workspaceId);
    let id = setup.sessionId ?? setup.draftId;
    if (intentPending && current?.messages.length) id = state.newSession(setup.draftId);
    else if (!current) id = state.newSession(id);
    else if (current.id !== id) {
      if (!intentPending) throw new Error(tr("会话已切换，请重新选择。"));
      id = current.id;
    }
    if (!id || !await useChatStore.getState().setModel(model.id)) throw new Error(useChatStore.getState().modelSelectionError || tr("无法切换模型"));
    if (setup !== setupRef.current || useWorkspaceStore.getState().activeId !== workspaceId) return;
    setSetup(null);
    void scanEngines();
    if (intentPending && intent) navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: consumedModelChatState(location.state, intent, workspaceId, id) });
  }
  function chooseModel(choice: LocalModelChoice) {
    if (!choice.config || needsModelSetup(choice)) {
      openSetup(choice.config ?? choice.target);
    } else if (intentPending) {
      void acceptModelIntent(choice.config.id);
    } else if (session || useChatStore.getState().newSession(draftSessionId)) {
      void setModel(choice.config.id);
    }
  }
  function dismissSetup() {
    setSetup(null);
    if (!intentPending) return;
    const search = new URLSearchParams(location.search);
    search.delete('model');
    navigate({ pathname: location.pathname, search: search.toString() }, { replace: true, state: location.state });
  }
  const lastAsstId = session ? [...session.messages].reverse().find((message) => message.role === "assistant")?.id : undefined;
  const latest = () => {
    setSearchTarget(null);
    nearBottom.current = true;
    setShowLatest(false);
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  };
  const title = taskDraft && !session?.messages.length ? tr("新建任务") : session?.messages.length ? session.title : tr("新对话");
  const lastUser = session?.messages.slice().reverse().find(message => message.role === 'user');
  const taskContext = lastUser && (lastUser.sourceProjectPath ?? '') === projectPath
    ? splitProjectReferences(lastUser.content).filter((_, index) => index % 2 === 0).join(' ').trim() : undefined;
  const freshChat = !taskDraft && !session?.messages.length;
  const briefVisible = freshChat && !memoryRevision;
  const lastMessage = session?.messages[session.messages.length - 1];
  const candidateSeed = lastMessage?.role === 'assistant' && Boolean(lastMessage.content) &&
    !lastMessage.streaming && (!lastMessage.status || lastMessage.status === 'completed') ? lastUser : undefined;
  const suggestion = useConversationSuggestion(workspaceId, projectPath, ready && workspaceReady && freshChat);
  const modelReadiness = chatModelReadiness({ model: effectiveModel, choice: localChoice, modelsReady, scanning: readingEngines, starting: localStarting, health });
  const lifecycleState: 'starting' | 'offline' | 'preparing' | 'waiting' | 'streaming' | 'settled' | 'idle' =
    localStarting ? 'starting'
      : streaming && generation ? generation.phase
      : localOffline ? 'offline'
      : justSettled ? 'settled'
      : 'idle';
  const lifecycleLabel =
    streaming && generation ? generationLabel(generatingMessage, generation.phase)
      : localStarting ? tr("正在启动本地模型…")
      : justSettled ? tr("回复已完成")
      : '';
  return (
    <div ref={pageRef} className="ns-chat flex h-full min-h-0" data-chat-state={lifecycleState}>
      <div className="ns-chat-column flex min-w-0 flex-1 flex-col">
        {!briefVisible && <ViewHeader title={title} className="ns-chat-view-header" />}
        {modelSelectionError && <div role="alert" className="ns-chat-rail ns-chat-status-strip text-signal"><span>{modelSelectionError}</span><Button variant="ghost" size="sm" onClick={() => { if (intentPending && intentResolution.status === 'ready') void acceptModelIntent(intentResolution.model.id); else setRestoreAttempt(value => value + 1); }}>{tr("重试读取或切换")}</Button></div>}
        {modelSelection && <p role="status" className="ns-chat-rail ns-chat-status-strip">{tr("正在验证模型连接…")}</p>}
        {(localOffline || localStarting) && <div className="ns-chat-rail ns-chat-status-strip">
          <span role="status" className="min-w-0">{localStarting ? tr("正在启动模型…") : localOperation?.key === identity && localOperation.error || ((engine ? localEngineName(engine) : tr("模型")) + (engine?.state === 'stopped' ? (" " + tr("未启动")) : (" " + tr("暂不可用"))))}</span>
          {!localStarting && <Button size="sm" variant="outline" disabled={!!generation || !!modelSelection} onClick={() => openSetup(effectiveModel)}>{tr("启动模型")}</Button>}
        </div>}
        {capabilityError && <p role="alert" className="ns-chat-rail ns-chat-status-strip text-signal">{capabilityError}</p>}
        {intentPending && intentResolution.message && (
          <div role={intentResolution.status === 'loading' ? 'status' : 'alert'} className="ns-chat-rail ns-chat-status-strip">
            <span className="min-w-0 flex-1">{intentResolution.message}</span>
            {intentResolution.status === 'unavailable' && <Button variant="outline" size="sm" onClick={() => { void loadModels(); }}>{tr("重试读取模型")}</Button>}
          </div>
        )}
        {otherGeneration && generation && (
          <div role="status" className="ns-chat-rail ns-chat-status-strip">
            <span className="min-w-0 flex-1 truncate">{tr("「{0}」正在生成", sessions.find((item) => item.id === generation.sessionId)?.title ?? tr("其他会话"))}</span>
            <Button variant="ghost" size="sm" onClick={() => {
              useWorkspaceStore.getState().select(generation.workspaceId ?? 'local');
              selectHistory(generation.sessionId);
            }}>{tr("返回生成中的会话")} <ArrowUpRight data-icon="inline-end" /></Button>
          </div>
        )}
        {hasSearchTarget && (
          <div className="ns-chat-rail ns-chat-status-strip"><span role="status" className="min-w-0 flex-1 text-text-2">{tr("已定位到匹配消息")}</span><Button variant="ghost" size="sm" onClick={latest}>{tr("返回最新消息")}</Button></div>
        )}
        <div className="ns-chat-stage relative flex min-h-0 flex-1 flex-col" data-fresh={briefVisible}>
          <div key={`messages:${chatKey}`} ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto" aria-label={tr("对话消息")} onScroll={() => {
            const element = scrollRef.current;
            if (!element) return;
            const gap = element.scrollHeight - element.scrollTop - element.clientHeight;
            const atBottom = gap <= 1 || (gap < 100 && !readingSelection(element));
            nearBottom.current = atBottom;
            setShowLatest(!briefVisible && !atBottom && !hasSearchTarget);
          }}>
            {briefVisible ? <div className="ns-chat-rail ns-chat-brief-rail">
              {ready && workspaceReady && project ? <ProjectBrief project={project} model={effectiveModel} readiness={modelReadiness} suggestion={suggestion}
                onDraft={text => setDraftRequest({ id: crypto.randomUUID(), key: chatKey, text })} />
                : <LoadingState label={tr("正在读取项目…")} />}
            </div> : !session?.messages.length && !memoryRevision ? (
              <div className="ns-chat-rail flex min-h-full items-center">
                <EmptyState title={tr("写下任务目标和完成条件。")} />
              </div>
            ) : (
              <Suspense fallback={<LoadingState label={tr("正在打开对话…")} />}>
                <div className="ns-chat-rail ns-chat-messages" ref={onMessagesMount}>
                  {session?.messages.map((message) => (
                    <MessageBubble key={message.id} message={message} workspaceId={session.workspaceId ?? 'local'} sessionId={session.id} highlightRequest={hasSearchTarget && searchTarget?.messageId === message.id ? searchTarget.request : undefined} scrollContainer={scrollRef}
                      onRegenerate={message.id === lastAsstId && !message.collaborationMode && message.agentEngine !== 2 && !generation && models.length ? () => send("", { regenerateFrom: message.id, agentMode: message.agentMode, reviewedActions: message.reviewedActions }) : undefined} />
                  ))}
                  <ConversationMemory key={chatKey} workspaceId={workspaceId} projectPath={projectPath} sessionId={session?.id} modelId={effectiveModel?.id} userMessage={candidateSeed} revisionRequest={memoryRevision} onCloseRevision={() => setMemoryRevision(undefined)} />
                </div>
              </Suspense>
            )}
          </div>
          {showLatest && !briefVisible && (
            <div className="ns-scroll-latest-wrap">
              <Button size="sm" variant="outline" className="ns-scroll-latest" onClick={latest}>
                <ArrowDown data-icon="inline-start" aria-hidden="true" />{tr("返回最新消息")}
              </Button>
            </div>
          )}
        </div>
        <ChatInput key={`composer:${chatKey}`} attachmentSessionId={composerSessionId} configuredModels={models} modelChoices={modelChoices} deepSeekOCRAvailable={deepSeekOCRAvailable} selectedModel={effectiveModel}
          modelOpenRequest={location.state?.openModelPicker === true ? location.key : undefined}
          onModelRequestHandled={() => {
            if (location.state?.openModelPicker !== true) return;
            const state = { ...location.state };
            delete state.openModelPicker;
            navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state });
          }}
          taskContext={taskContext}
          taskModeRequest={session && location.state?.prepareTask === session.id ? location.key : undefined}
          onTaskModeRequestHandled={() => {
            if (!session || location.state?.prepareTask !== session.id) return;
            const state = { ...location.state };
            delete state.prepareTask;
            navigate({ pathname: location.pathname, search: location.search, hash: location.hash }, { replace: true, state });
          }}
          onConfigureModel={() => openSetup(effectiveModel && isLocalModel(effectiveModel) ? effectiveModel : undefined)} initialAgentMode={taskDraft && !location.state?.collaborationTeam}
          initialCollaboration={taskDraft && location.state?.taskSessionId === session?.id && !session?.messages.length ? location.state?.collaborationTeam : undefined}
          initialText={taskDraft && location.state?.taskSessionId === session?.id && typeof location.state?.taskGoal === 'string' ? location.state.taskGoal : ''}
          lifecycleState={lifecycleState} lifecycleLabel={lifecycleLabel} modelReadiness={modelReadiness}
          draftRequest={draftRequest?.key === chatKey ? draftRequest : undefined}
          onModelChange={chooseModel} streaming={streaming} modelBusy={otherGeneration || !ready || !workspaceReady || !modelsReady || !!modelSelection || localStarting}
          busy={otherGeneration || !ready || !workspaceReady || intentPending || !!modelSelection || localStarting || (!!session && restoredSession !== session.id)} blocked={localOffline} onSend={send} onStop={() => { void cancelGeneration(); }} />
        <Dialog open={!!setup} onOpenChange={open => { if (!open) dismissSetup(); }}>
          {setup && <DialogContent className="ns-model-connection-dialog"><DialogTitle>{tr("选择模型")}</DialogTitle><DialogDescription className="sr-only">{tr("选择当前对话使用的本地模型。")}</DialogDescription>
            <Suspense fallback={<LoadingState label={tr("正在读取本机模型…")} />}><ModelConnectionWizard preferred={setup.preferred} onUse={useSetupModel} /></Suspense>
          </DialogContent>}
        </Dialog>
      </div>
    </div>
  );
}
