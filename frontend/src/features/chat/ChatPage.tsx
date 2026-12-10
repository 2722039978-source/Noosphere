import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUpRight, Bookmark, CircleCheck, CodeXml, FolderOpen } from "lucide-react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useBackend } from "@/hooks/useBackend";
import { useChatStore, selectSessionList, useChatPersistence } from "./chat-store";
import { cancelGeneration, sendChat, useGenerationStore } from "./chat-runtime";
import { ChatInput, type ChatSubmitOptions } from "./ChatInput";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/BrandMark";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { LoadingState } from "@/components/ui/feedback";
import { useWorkspaceStore } from "@/stores/workspace-store";
import { useUiStore } from '@/stores/ui-store';
import { activeWorkspaceSession, sessionsInWorkspace } from "./chat-backup";
import { consumedModelChatState, modelChatSessionPlan, readModelChatIntent, resolveModelChatIntent } from './model-chat-intent';
import { chatCapabilityBlocker, selectedChatModel } from '@/lib/model-capabilities';
import { generationLabel } from './chat-progress';
import { api, errMessage, type ModelConfig } from '@/lib/api';
import { engineIdentity, useEnginePreferences, useLocalEngines } from '@/features/gateway/local-engine';
import { isLocalModel, localEngineForModel, localEngineName, localModelChoices, modelConnectionKey, modelIsOnline, needsModelSetup, portableConflict, type LocalModelChoice, type ModelTarget } from '@/features/gateway/local-model-match';
import { ConversationMemory, memoryRevisionInstruction, type MemoryRevisionRequest } from './ConversationMemory';
import { commitPendingChatDeletes } from './SessionSidebar';
import './chat-layout.css';

const MessageBubble = lazy(() => import("./MessageBubble").then((module) => ({ default: module.MessageBubble })));
const ModelConnectionWizard = lazy(() => import('@/features/gateway/ModelConnectionWizard').then(module => ({ default: module.ModelConnectionWizard })));
const TaskConversation = lazy(() => import('./TaskConversation').then(module => ({ default: module.TaskConversation })));

export function ChatPage() {
  const location = useLocation();
  const workspaceId = useWorkspaceStore(state => state.activeId);
  useEffect(() => { window.addEventListener("pagehide", commitPendingChatDeletes); return () => { window.removeEventListener("pagehide", commitPendingChatDeletes); commitPendingChatDeletes(); }; }, []);
  const task = new URLSearchParams(location.search).get('task');
  if (task && task !== 'new') return <Suspense fallback={<LoadingState label="正在打开任务…" />}><TaskConversation key={`${workspaceId}:${task}`} runId={task} /></Suspense>;
  return <ChatConversation taskDraft={task === 'new'} />;
}

function ChatConversation({ taskDraft }: { taskDraft: boolean }) {
  const ready = useChatPersistence((state) => state.ready);
  const { models, modelsReady, modelsError, deepSeekOCRAvailable, loadModels } = useBackend();
  const location = useLocation();
  const navigate = useNavigate();
  const allSessions = useChatStore(selectSessionList);
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const workspaceName = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId)?.name ?? '本地工作区');
  const projectPath = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId)?.project_path ?? '');
  const workspaceModelId = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId)?.default_model_id ?? '');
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
  const [example, setExample] = useState<{ text: string; key: number; scope: string }>();
  const [capabilityError, setCapabilityError] = useState('');
  const [searchTarget, setSearchTarget] = useState<{ sessionId: string; messageId: string; request: number } | null>(null);
  const searchRequestRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const [justSettled, setJustSettled] = useState(false);
  const settledTimer = useRef<ReturnType<typeof setTimeout>>();
  const scrollFrame = useRef(0);
  const lastScrollTop = useRef(0);
  const wasStreamingRef = useRef(false);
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
  const session = useChatStore(state => state.sessions.find(item => item.id === activeId && (item.workspaceId ?? 'local') === workspaceId));
  const draftSessionId = useMemo(() => crypto.randomUUID(), [workspaceId, session?.id]);
  const composerSessionId = session?.id ?? draftSessionId;
  const chatKey = `${workspaceId}:${composerSessionId}`;
  const headerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const page = pageRef.current;
    const header = headerRef.current;
    const composer = page?.querySelector<HTMLElement>('.ns-chat-composer');
    if (!page || !header || !composer) return;
    const measure = () => {
      page.style.setProperty('--chat-header-height', header.offsetHeight + 'px');
      page.style.setProperty('--chat-composer-height', composer.offsetHeight + 'px');
      if (nearBottom.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    observer.observe(composer);
    return () => observer.disconnect();
  }, [chatKey]);
  const [memoryRevision, setMemoryRevision] = useState<MemoryRevisionRequest>();
  const [setup, setSetup] = useState<{ preferred?: ModelTarget & { id?: string }; workspaceId: string; sessionId?: string; draftId: string } | null>(null);
  const setupRef = useRef(setup);
  setupRef.current = setup;
  const openSetup = (preferred?: ModelTarget & { id?: string }) => setSetup({ preferred, workspaceId, sessionId: session?.id, draftId: draftSessionId });
  const { engines, operate, refetch: scanEngines, isFetching: scanningEngines } = useLocalEngines(projectPath, workspaceReady && modelsReady);
  const effectiveModel = selectedChatModel(models, session?.modelId ?? '', workspaceModelId);
  const modelChoices = useMemo(() => {
    const choices = localModelChoices(models, engines, effectiveModel?.id);
    const candidates = effectiveModel ? [effectiveModel, ...models] : models;
    const seen = new Set(choices.map(choice => choice.key));
    for (const config of candidates) {
      if (isLocalModel(config)) continue;
      const key = modelConnectionKey(config);
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push({ key, name: config.name || config.model_name, config, target: config });
    }
    return choices;
  }, [models, engines, effectiveModel]);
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
  const localChoice = effectiveModel && modelChoices.find(choice => choice.key === modelConnectionKey(effectiveModel));
  const localOffline = !!engine && !modelIsOnline(localChoice);
  useEffect(() => {
    wasStreamingRef.current = false;
    setJustSettled(false);
    lastScrollTop.current = 0;
    return () => { clearTimeout(settledTimer.current); cancelAnimationFrame(scrollFrame.current); scrollFrame.current = 0; };
  }, [workspaceId, session?.id]);
  useEffect(() => {
    if (streaming) {
      clearTimeout(settledTimer.current);
      wasStreamingRef.current = true;
      setJustSettled(false);
      return;
    }
    if (!wasStreamingRef.current) return;
    wasStreamingRef.current = false;
    const latestMessage = session?.messages[session.messages.length - 1];
    if (latestMessage?.role === 'assistant' && (!latestMessage.status || latestMessage.status === 'completed') && latestMessage.content) {
      setJustSettled(true);
      settledTimer.current = setTimeout(() => setJustSettled(false), 1400);
    }
  }, [streaming, session?.id, session?.messages]);
  useEffect(() => {
    if (!identity) { localAttempt.current = ''; return; }
    if (!ready || !workspaceReady || !session || restoredSession !== session.id || effectiveModel?.enabled === false || !engine || !(engine.can_start ?? engine.installed) || !permission || setup || generation || competingEngine || localAttempt.current === identity) return;
    localAttempt.current = identity;
    if (engine.state !== 'stopped') return;
    setLocalOperation({ key: identity, busy: true, error: '' });
    void operate(engine, 'start', effectiveModel?.model_name).then(next => {
      setLocalOperation({ key: identity, busy: false, error: next.state === 'online' ? '' : next.error || '本地服务未能启动。' });
    }, error => setLocalOperation({ key: identity, busy: false, error: errMessage(error) }));
  }, [engine, identity, permission, setup, generation, operate, ready, workspaceReady, session?.id, restoredSession, effectiveModel?.enabled, competingEngine]);
  useEffect(()=>{
    if(!ready||!session||streaming||modelSelection||intentPending)return;
    let current=true;setRestoredSession(null);
    void syncModel(session.id).then(ok=>{if(current&&ok)setRestoredSession(session.id);});
    return()=>{current=false;};
  },[ready,session?.id,streaming,modelSelection,intentPending,syncModel,restoreAttempt,models]);
  const hasSearchTarget = searchTarget?.sessionId === session?.id && !!session?.messages.some((message) => message.id === searchTarget?.messageId);
  const contentObserver = useRef<ResizeObserver>();
  const onMessagesMount = useCallback((node: HTMLDivElement | null) => {
    contentObserver.current?.disconnect();
    if (!node) return;
    const follow = () => {
      if (nearBottom.current && !hasSearchTarget && scrollRef.current) {
        scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        lastScrollTop.current = scrollRef.current.scrollTop;
      }
    };
    follow();
    // Markdown sampling, fonts and disclosure panels can grow after the token update.
    contentObserver.current = new ResizeObserver(follow);
    contentObserver.current.observe(node);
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
    const local = modelChoices.find(choice => choice.key === modelConnectionKey(selected));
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
    const frame = requestAnimationFrame(() => { if (document.activeElement === document.body) pageRef.current?.querySelector<HTMLTextAreaElement>('textarea[aria-label="输入问题"]')?.focus({ preventScroll: true }); });
    return () => cancelAnimationFrame(frame);
  }, [ready, workspaceReady, session?.id, intentPending, hasSearchTarget]);
  useEffect(() => {
    if (hasSearchTarget) return;
    if (searchTarget) setSearchTarget(null);
    if (nearBottom.current && scrollRef.current) scrollRef.current.scrollTop = session?.messages.length ? scrollRef.current.scrollHeight : 0;
  }, [session?.messages, activeId, hasSearchTarget, searchTarget]);

  const send = useCallback((text: string, options?: Partial<ChatSubmitOptions> & { regenerateFrom?: string }) => {
    if (!ready || !workspaceReady || !usableModels.length || intentPending || modelSelection || localOffline || localStarting || (session && restoredSession !== session.id)) return false;
    const state = useChatStore.getState(), workspace = useWorkspaceStore.getState();
    const current = state.sessions.find(item => item.id === state.activeId && (item.workspaceId ?? 'local') === workspaceId);
    // Attachments are read asynchronously; recheck the live binding before any
    // history mutation rather than relying on the pre-read render closure.
    if (state.modelSelection || workspace.activeId !== workspaceId || current?.id !== session?.id) return false;
    const revision = !options?.agentMode && !options?.regenerateFrom && !options?.attachments?.length && !options?.artifact ? memoryRevisionInstruction(text) : null;
    if (revision !== null) {
      setMemoryRevision({ id: crypto.randomUUID(), instruction: revision });
      nearBottom.current = true;
      return true;
    }
    const currentDefault = workspace.workspaces.find(item => item.id === workspaceId)?.default_model_id ?? '';
    const blocker = chatCapabilityBlocker(selectedChatModel(models, current?.modelId ?? '', currentDefault), !!options?.agentMode);
    if (blocker) { setCapabilityError(blocker); return false; }
    setCapabilityError('');
    const id = current?.id ?? state.newSession(draftSessionId);
    const started = !!id && sendChat(id, text, options);
    if (started) { setSearchTarget(null); nearBottom.current = true; setShowLatest(false); }
    return started;
  }, [session, models, workspaceId, ready, workspaceReady, usableModels.length, intentPending, modelSelection, restoredSession, draftSessionId, localOffline, localStarting]);
  async function useSetupModel(model: ModelConfig) {
    if (!pageMounted.current || !setup || setup !== setupRef.current || useWorkspaceStore.getState().activeId !== setup.workspaceId) throw new Error('工作区已切换，请重新选择模型。');
    const state = useChatStore.getState();
    const current = activeWorkspaceSession(state.sessions, state.activeId, workspaceId);
    let id = setup.sessionId ?? setup.draftId;
    if (intentPending && current?.messages.length) id = state.newSession(setup.draftId);
    else if (!current) id = state.newSession(id);
    else if (current.id !== id) {
      if (!intentPending) throw new Error('会话已切换，请重新选择。');
      id = current.id;
    }
    if (!id || !await useChatStore.getState().setModel(model.id)) throw new Error(useChatStore.getState().modelSelectionError || '无法切换模型');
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
  const title = taskDraft && !session?.messages.length ? '新建任务' : session && (session.messages.length || session.titleEdited) ? session.title : '新对话';
  const lastUser = session?.messages.slice().reverse().find(message => message.role === 'user');
  const freshChat = !taskDraft && !session?.messages.length;
  const lifecycleState: 'starting' | 'offline' | 'preparing' | 'waiting' | 'streaming' | 'settled' | 'idle' =
    localStarting ? 'starting'
      : streaming && generation ? generation.phase
      : localOffline ? 'offline'
      : justSettled ? 'settled'
      : 'idle';
  const lifecycleLabel =
    streaming && generation ? generationLabel(generatingMessage, generation.phase)
      : localStarting ? '正在启动本地模型…'
      : justSettled ? '回复已完成'
      : '';
  const scrollToLatest = () => {
    setSearchTarget(null);
    nearBottom.current = true;
    setShowLatest(false);
    if (scrollRef.current) {
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: reduced ? 'auto' : 'smooth' });
    }
  };
  return (
    <div ref={pageRef} className="ns-chat flex h-full min-h-0" data-chat-state={lifecycleState}>
      <div className="ns-chat-column flex min-w-0 flex-1 flex-col">
        <div ref={headerRef} className="ns-chat-overlay-header">
        {freshChat ? <h1 className="sr-only">新对话</h1> : <header className="ns-chat-session-header shrink-0 border-b border-border-subtle">
          <div className="ns-chat-rail ns-chat-header-inner">
            <div className="min-w-0 flex-1">
              <div className="ns-chat-header-kicker">
                <span className="truncate">{workspaceName}</span>
                {effectiveModel && <>
                  <i aria-hidden="true" />
                  <span className="truncate">{effectiveModel.name || effectiveModel.model_name}</span>
                </>}
              </div>
              <h1 className="mt-0.5 truncate text-text-1" title={title}>{title}</h1>
            </div>
            {lifecycleState !== 'idle' && lifecycleState !== 'offline' && (
              <div className="ns-chat-header-state" data-state={lifecycleState}>
                {lifecycleState === 'settled'
                  ? <CircleCheck size={13} aria-hidden="true" />
                  : <span className="ns-mini-orbit" data-mode={lifecycleState === 'streaming' ? 'streaming' : 'active'} aria-hidden="true"><i /><b /></span>}
                <span>{lifecycleState === 'settled' ? '已完成' : lifecycleState === 'streaming' ? '流式输出' : lifecycleState === 'starting' ? '启动模型' : lifecycleState === 'preparing' ? '检索上下文' : '等待首字'}</span>
              </div>
            )}
          </div>
        </header>}
        {modelSelectionError && <div role="alert" className="ns-chat-rail ns-form-error my-2"><span>{modelSelectionError}</span><Button variant="ghost" size="sm" onClick={()=>{if(intentPending&&intentResolution.status==='ready')void acceptModelIntent(intentResolution.model.id);else setRestoreAttempt(value=>value+1);}}>重试读取或切换</Button></div>}
        {modelSelection && <p role="status" className="ns-chat-rail ns-chat-status-strip"><span className="ns-mini-orbit" aria-hidden="true"><i /><b /></span>正在验证模型连接…</p>}
        {(localOffline || localStarting) && <div className="ns-chat-rail ns-chat-engine-banner" data-starting={localStarting}>
          <span role="status" className="flex min-w-0 items-center gap-2.5">
            {localStarting ? <span className="ns-mini-orbit" aria-hidden="true"><i /><b /></span> : <i className="ns-engine-dot" aria-hidden="true" />}
            <span className="truncate">{localStarting ? '正在启动模型…' : localOperation?.key === identity && localOperation.error || ((engine ? localEngineName(engine) : '模型') + (engine?.state === 'stopped' ? ' 未启动' : ' 暂不可用'))}</span>
          </span>
          {!localStarting && <Button size="sm" variant="outline" disabled={!!generation || !!modelSelection} onClick={() => openSetup(effectiveModel)}>启动模型</Button>}
        </div>}
        {capabilityError && <p role="alert" className="ns-chat-rail ns-form-error my-2">{capabilityError}</p>}
        {intentPending && intentResolution.message && (
          <div role={intentResolution.status === 'loading' ? 'status' : 'alert'} className="ns-chat-rail ns-chat-status-strip">
            {intentResolution.status === 'loading' && <span className="ns-mini-orbit" aria-hidden="true"><i /><b /></span>}
            <span className="min-w-0 flex-1">{intentResolution.message}</span>
            {intentResolution.status === 'unavailable' && <Button variant="outline" size="sm" onClick={() => { void loadModels(); }}>重试读取模型</Button>}
          </div>
        )}
        {otherGeneration && generation && (
          <div role="status" className="ns-chat-rail ns-chat-status-strip">
            <span className="ns-mini-orbit" data-mode="streaming" aria-hidden="true"><i /><b /></span>
            <span className="min-w-0 flex-1 truncate">「{sessions.find((item) => item.id === generation.sessionId)?.title ?? "其他会话"}」正在生成</span>
            <Button variant="ghost" size="sm" onClick={() => {
              useWorkspaceStore.getState().select(generation.workspaceId ?? 'local');
              selectHistory(generation.sessionId);
            }}>返回生成中的会话 <ArrowUpRight data-icon="inline-end" /></Button>
          </div>
        )}
        {hasSearchTarget && (
          <div className="ns-chat-rail ns-chat-status-strip"><span role="status" className="min-w-0 flex-1 text-text-2">已定位到匹配消息</span><Button variant="ghost" size="sm" onClick={latest}>返回最新消息</Button></div>
        )}
        </div>
        <div className="ns-chat-stage relative flex min-h-0 flex-1 flex-col">
          <div key={`messages:${chatKey}`} ref={scrollRef} className="ns-project-chat-transition relative min-h-0 flex-1 overflow-y-auto" aria-label="对话消息" onScroll={() => {
            const element = scrollRef.current;
            if (!element) return;
            if (element.scrollTop < lastScrollTop.current - 1 && element.scrollHeight - element.scrollTop - element.clientHeight >= 100) nearBottom.current = false;
            if (scrollFrame.current) return;
            scrollFrame.current = requestAnimationFrame(() => {
              scrollFrame.current = 0;
              const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
              if (atBottom) nearBottom.current = true;
              else if (element.scrollTop < lastScrollTop.current - 1) nearBottom.current = false;
              lastScrollTop.current = element.scrollTop;
              setShowLatest(!nearBottom.current && !hasSearchTarget);
            });
          }}>
            {!session?.messages.length && !memoryRevision ? (
              <div className="ns-chat-rail ns-chat-empty flex min-h-full flex-col justify-center">
                <div className="ns-welcome-emblem" aria-hidden="true">
                  <i className="ns-welcome-ring ns-welcome-ring-a" />
                  <i className="ns-welcome-ring ns-welcome-ring-b" />
                  <BrandMark className="ns-welcome-mark" size="lg" />
                </div>
                <p className="ns-welcome-kicker">
                  <span>{workspaceName}</span>
                  {effectiveModel && <>
                    <i aria-hidden="true" />
                    <span>{effectiveModel.name || effectiveModel.model_name}</span>
                  </>}
                </p>
                <h2 className="text-text-1">{taskDraft ? '今天要完成什么？' : '开始对话'}</h2>
                {taskDraft && <p className="ns-welcome-description">写下任务目标，可随时从侧栏查看执行进度与操作审批。</p>}
                {!taskDraft && <>
                  <p className="ns-welcome-description">与 AI 协作，完成代码分析、任务执行与项目长期记忆。</p>
                  <div aria-label="示例问题" className="ns-chat-examples">
                    {['帮我梳理项目结构', '解释这段代码', '整理本次会议的待办事项'].map(text => <button key={text} type="button" disabled={!ready || !workspaceReady}
                      onClick={() => setExample({ text, key: Date.now(), scope: chatKey })}>{text}</button>)}
                  </div>
                  <div className="ns-welcome-actions" aria-label="对话快捷操作">
                    <Link to="/codelens" className="ns-welcome-card">
                      <span className="ns-welcome-card-icon"><CodeXml aria-hidden="true" /></span>
                      <span className="ns-welcome-card-body"><strong>分析代码</strong><small>索引与定位源码符号</small></span>
                    </Link>
                    <button type="button" className="ns-welcome-card" disabled={!ready || !workspaceReady} onClick={() => {
                      if (useChatStore.getState().newSession()) navigate('/chat?task=new');
                    }}>
                      <span className="ns-welcome-card-icon"><CircleCheck aria-hidden="true" /></span>
                      <span className="ns-welcome-card-body"><strong>执行任务</strong><small>后台追踪与操作审批</small></span>
                    </button>
                    <button type="button" className="ns-welcome-card" disabled={!workspaceReady} onClick={() => useUiStore.getState().setProjectPickerOpen(true)}>
                      <span className="ns-welcome-card-icon"><FolderOpen aria-hidden="true" /></span>
                      <span className="ns-welcome-card-body"><strong>整理项目</strong><small>切换目录与默认模型</small></span>
                    </button>
                    <Link to="/nebula" className="ns-welcome-card">
                      <span className="ns-welcome-card-icon"><Bookmark aria-hidden="true" /></span>
                      <span className="ns-welcome-card-body"><strong>管理记忆</strong><small>维护项目约定与决策</small></span>
                    </Link>
                  </div>
                </>}
              </div>
            ) : (
              <Suspense fallback={<LoadingState label="正在打开对话…" />}>
                <div className="ns-chat-rail ns-chat-messages" ref={onMessagesMount}>
                  {session?.messages.map((message) => (
                    <MessageBubble key={message.id} message={message} workspaceId={session.workspaceId ?? 'local'} sessionId={session.id} highlightRequest={hasSearchTarget && searchTarget?.messageId === message.id ? searchTarget.request : undefined} scrollContainer={scrollRef}
                      onRegenerate={message.id === lastAsstId && !generation && models.length ? () => send("", { regenerateFrom: message.id, agentMode: message.agentMode, reviewedActions: message.reviewedActions }) : undefined} />
                  ))}
                  <ConversationMemory key={chatKey} workspaceId={workspaceId} projectPath={projectPath} sessionId={session?.id} modelId={effectiveModel?.id} userMessage={lastUser} revisionRequest={memoryRevision} onCloseRevision={() => setMemoryRevision(undefined)} />
                </div>
              </Suspense>
            )}
          </div>
          {showLatest && (
            <div className="ns-scroll-latest-wrap">
              <Button size="sm" variant="outline" className="ns-scroll-latest" onClick={scrollToLatest}>
                <ArrowDown data-icon="inline-start" aria-hidden="true" />返回最新消息
              </Button>
            </div>
          )}
        </div>
        <ChatInput key={`composer:${chatKey}`} attachmentSessionId={composerSessionId} modelChoices={modelChoices} selectedModel={effectiveModel}
          example={example?.scope === chatKey ? example : undefined}
          deepSeekOCRAvailable={deepSeekOCRAvailable}
          onConfigureModel={() => openSetup(effectiveModel && isLocalModel(effectiveModel) ? effectiveModel : undefined)} initialAgentMode={taskDraft}
          initialText={taskDraft && location.state?.taskSessionId === session?.id && typeof location.state?.taskGoal === 'string' ? location.state.taskGoal : ''}
          lifecycleState={lifecycleState} lifecycleLabel={lifecycleLabel}
          onModelChange={chooseModel} streaming={streaming} modelBusy={otherGeneration || !ready || !workspaceReady || !modelsReady || !!modelSelection || localStarting}
          busy={otherGeneration || !ready || !workspaceReady || intentPending || !!modelSelection || localStarting || (!!session && restoredSession !== session.id)} blocked={localOffline} onSend={send} onStop={() => { void cancelGeneration(); }} />
        <Dialog open={!!setup} onOpenChange={open => { if (!open) dismissSetup(); }}>
          {setup && <DialogContent className="ns-model-connection-dialog"><DialogTitle>选择模型</DialogTitle><DialogDescription className="sr-only">选择当前对话使用的本地模型。</DialogDescription>
            <Suspense fallback={<LoadingState label="正在读取本机模型…" />}><ModelConnectionWizard preferred={setup.preferred} onUse={useSetupModel} /></Suspense>
          </DialogContent>}
        </Dialog>
      </div>
    </div>
  );
}
