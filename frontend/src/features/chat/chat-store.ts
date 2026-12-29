import { tr } from '../../lib/language.ts';
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createIndexedChatStorage } from "./indexed-chat-storage";
import { parseChatBackup, mergeChatBackup, validateChatSnapshot, sessionWorkspaceId, automaticSessionTitle, chatBackupPlatform } from "./chat-backup";
import { chooseWorkspaceSession } from './workspace-recency';
import { useWorkspaceStore } from "@/stores/workspace-store";
import { api, errMessage, type ChatAttachment, type ContextCitation } from "@/lib/api";
import type { MessageScope } from './collaboration/history';
import type { CollaborationMode } from '@/lib/collaboration';
import type { RewriteTarget, WritingHistory } from './collaboration/writing';

export type MessageStatus = "preparing" | "streaming" | "registered" | "disconnected" | "completed" | "cancelled" | "failed" | "interrupted";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoningContent?: string;
  reasoningStartedAt?: number;
  reasoningLastAt?: number;
  sourceProjectPath?: string;
  evidenceSnapshotOnly?: boolean;
  attachments?: ChatAttachment[];
  memoryCandidateDismissed?: boolean;
  /** 恢复时将未完成生成标记为 interrupted，不自动重新调用模型。 */
  streaming?: boolean;
  status?: MessageStatus;
  error?: string;
  /** RAG 注入的上下文条数 */
  contextCount?: number;
  citations?: ContextCitation[];
  contextWarnings?: string[];
  retrievalMode?: 'lexical' | 'semantic';
  agentMode?: boolean;
  reviewedActions?: boolean;
  agentRunId?: string;
  agentEngine?: 2;
  agentProgress?: string;
  collaborationMode?: CollaborationMode;
  shareScope?: MessageScope;
  writing?: WritingHistory;
  rewrite?: RewriteTarget;
  createdAt: number;
}

export interface ChatSession {
  id: string;
  /** Unscoped historic archives belong to the local workspace. */
  workspaceId?: string;
  title: string;
  titleEdited?: boolean;
  messages: ChatMessage[];
  modelId: string;
  createdAt: number;
  updatedAt: number;
}

interface ChatState {
  sessions: ChatSession[];
  activeId: string | null;

  newSession: (draftId?: string) => string;
  removeSession: (id: string) => void;
  renameSession: (id: string, title: string) => boolean;
  setActive: (id: string) => void;
  restoreWorkspaceSession: (workspaceId: string) => void;
  modelSelection: { sessionId: string; workspaceId: string } | null;
  modelSelectionError: string | null;
  setModel: (modelId: string) => Promise<boolean>;
  syncModel: (sessionId: string) => Promise<boolean>;

  appendMessage: (sessionId: string, msg: ChatMessage) => void;
  appendToken: (sessionId: string, msgId: string, token: string, reasoning?: string) => void;
  finishMessage: (sessionId: string, msgId: string, error?: string) => void;
  updateMessage: (sessionId: string, msgId: string, patch: Partial<ChatMessage>) => void;
  removeMessageFrom: (sessionId: string, msgId: string) => void;
  clearStreamingFlags: () => void;
}

// An index for list views that do not display partial token content. It expires
// naturally when a batch finishes or any non-token operation replaces the array.
const sessionLists = new WeakMap<ChatSession[], ChatSession[]>();
export const selectSessionList = (state: Pick<ChatState, 'sessions'>) => sessionLists.get(state.sessions) ?? state.sessions;

export function selectStreamMessage(state: Pick<ChatState, 'sessions'>, sessionId: string, messageId: string) {
  const messages = state.sessions.find(session => session.id === sessionId)?.messages;
  if (!messages) return;
  const last = messages[messages.length - 1];
  return last?.id === messageId ? last : messages.find(message => message.id === messageId);
}

const uid = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let selectionEpoch = 0;
let lastRestoreError: { sessionId: string; message: string } | undefined;

export const useChatPersistence = create<{ error: string | null; ready: boolean }>(() => ({ error: null, ready: false }));
const chatStorage = createIndexedChatStorage<Pick<ChatState, "sessions" | "activeId">>({
  factory: () => indexedDB,
  legacy: () => localStorage,
  validate: validateChatSnapshot,
  onError: (error) => useChatPersistence.setState({ error: error ? tr("会话存储未完成，原始历史已保留。请检查存储空间或备份后重启。") : null }),
});
export const flushChatPersistence = () => chatStorage.flush();
export const isChatPersistenceDirty = () => chatStorage.isDirty();

export async function importChatBackup(raw: string) {
  if (!useChatPersistence.getState().ready) throw new Error(tr("请等待会话加载完成。"));
  const incoming = parseChatBackup(raw);
  const existing = new Set(useChatStore.getState().sessions.map(session => session.id));
  const sessions = incoming.sessions.filter(session => !existing.has(session.id));
  const restored = new Map<string, string>();
  for (const id of new Set(sessions.map(sessionWorkspaceId))) {
    // A conversation export carries archived IDs but no installation identity.
    // Give it a new scope even when the operating system and IDs match.
    const workspace = await useWorkspaceStore.getState().save({ name: tr("导入工作区 {0}", id.slice(0, 12)), project_path: '', default_model_id: '' });
    restored.set(id, workspace.id);
  }
  const normalized = { ...incoming, sessions: sessions.map(session => ({
    ...session,
    workspaceId: restored.get(sessionWorkspaceId(session)),
    modelId: '',
    messages: session.messages.map(message => ({
      ...message,
      sourceProjectPath: undefined,
      agentRunId: undefined,
      agentEngine: undefined,
      rewrite: undefined,
      ...(message.shareScope ? { shareScope: { controller: '', origin: '', model: '', localOnly: true } } : {}),
      evidenceSnapshotOnly: true,
      ...(message.agentRunId && !message.content && (message.streaming || message.status === 'registered' || message.status === 'disconnected')
        ? { streaming: false, status: 'interrupted' as const, error: tr("会话备份未包含任务结果，请在原工作区查看任务记录。") }
        : message.streaming ? { streaming: false, status: 'interrupted' as const, error: tr("导入的未完成回复已中断") } : {}),
    })),
  })) };
  // Read current state after the asynchronous recovery: navigating/receiving a
  // reply while importing must not be overwritten or marked interrupted.
  useChatStore.setState(mergeChatBackup(useChatStore.getState(), normalized));
  if (!await flushChatPersistence()) throw new Error(tr("导入尚未保存，请重试保存。"));
  return { recoveredWorkspaces: restored.size };
}

export function exportChatBackup() {
  if (!useChatPersistence.getState().ready) throw new Error(tr("请等待会话加载完成。"));
  const { sessions, activeId } = useChatStore.getState();
  return JSON.stringify({ format:'noosphere-chat-backup',version:2,source_platform:chatBackupPlatform() ?? null,state:{sessions,activeId} },null,2);
}

export const useChatStore = create<ChatState>()(
  persist(
    (set, get) => ({
      sessions: [],
      activeId: null,
      modelSelection: null,
      modelSelectionError: null,

      newSession: (draftId) => {
        if (!useChatPersistence.getState().ready) return '';
        const workspace = useWorkspaceStore.getState();
        const id = draftId ?? uid();
        if (get().sessions.some(session => session.id === id)) return '';
        const s: ChatSession = {
          id,
          workspaceId: workspace.activeId,
          title: tr("新会话"),
          messages: [],
          modelId: "",
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        set((st) => ({ sessions: [s, ...st.sessions], activeId: id }));
        workspace.rememberChat(workspace.activeId, id);
        flushChatPersistence();
        return id;
      },

      renameSession: (id, title) => {
        const normalized = title.trim();
        if (!useChatPersistence.getState().ready || !normalized || [...normalized].length > 120) return false;
        const current = get().sessions.find(session => session.id === id);
        if (!current) return false;
        if (current.titleEdited && current.title === normalized) return true;
        set(state => ({
          sessions: state.sessions.map(session => session.id === id ? { ...session, title: normalized, titleEdited: true } : session),
        }));
        void flushChatPersistence();
        return true;
      },

      removeSession: (id) => {
        const removed = get().sessions.find(session => session.id === id);
        if (!removed) return;
        const workspace = useWorkspaceStore.getState();
        const workspaceId = sessionWorkspaceId(removed);
        const remove = () => {
          const current = useWorkspaceStore.getState();
          if (current.lastChatByWorkspace[workspaceId] === id) current.rememberChat(workspaceId, null);
          set(state => ({ sessions: state.sessions.filter(session => session.id !== id) }));
          if (get().activeId === id) get().restoreWorkspaceSession(current.activeId);
          flushChatPersistence();
        };
        if (!removed.messages.some(message => message.attachments?.length)) { remove(); return; }
        void api.deleteSessionAttachments(workspaceId, id).then(remove, error => {
          useChatPersistence.setState({ error: tr("附件未能清理，已保留会话，可重试删除：{0}", errMessage(error)) });
        });
      },

      setActive: (activeId) => {
        const session = get().sessions.find(item => item.id === activeId);
        const workspace = useWorkspaceStore.getState();
        if (!session || sessionWorkspaceId(session) !== workspace.activeId) return;
        if (get().activeId !== activeId) set({ activeId });
        workspace.rememberChat(workspace.activeId, activeId);
      },

      restoreWorkspaceSession: workspaceId => {
        const workspace = useWorkspaceStore.getState();
        if (workspace.activeId !== workspaceId || !useChatPersistence.getState().ready) return;
        const { activeId, sessions } = get();
        const restored = chooseWorkspaceSession(sessions, workspaceId, workspace.lastChatByWorkspace[workspaceId] ?? null, activeId)?.id ?? null;
        if (restored !== activeId) set({ activeId: restored });
        workspace.rememberChat(workspaceId, restored);
      },

      setModel: async (modelId) => {
        const { activeId } = get();
        if (!activeId || !useChatPersistence.getState().ready || get().modelSelection) return false;
        const session = get().sessions.find(item => item.id === activeId);
        if (!session || sessionWorkspaceId(session) !== useWorkspaceStore.getState().activeId) return false;
        if (session.messages.some(message => message.streaming)) {
          set({ modelSelectionError: tr("会话正在执行任务，请等待完成或停止后再切换模型。") });
          return false;
        }
        const workspaceId = sessionWorkspaceId(session);
        selectionEpoch++;
        lastRestoreError = undefined;
        set({ modelSelection: { sessionId: activeId, workspaceId }, modelSelectionError: null });
        try {
          const result = await api.selectModel({ scope: 'session', workspace_id: workspaceId, session_id: activeId, model_id: modelId });
          if (!result.bound || !result.model_id || result.workspace_id !== workspaceId || result.session_id !== activeId) throw new Error(tr("模型绑定响应不完整，请重新读取会话状态。"));
          set(st => ({ sessions: st.sessions.map(s => s.id === activeId && sessionWorkspaceId(s) === workspaceId ? { ...s, modelId: result.model_id, updatedAt: Date.now() } : s) }));
          if (!await flushChatPersistence()) set({ modelSelectionError: tr("模型已在后端切换，会话本地缓存未保存；请重试保存，重启后将从后端恢复绑定。") });
          return true;
        } catch (error) {
          set({ modelSelectionError: errMessage(error) });
          return false;
        } finally { set({ modelSelection: null }); }
      },

      syncModel: async (sessionId) => {
        const session = get().sessions.find(s => s.id === sessionId);
        if (!session || !useChatPersistence.getState().ready || get().modelSelection) return false;
        const workspaceId = sessionWorkspaceId(session), epoch = selectionEpoch;
        try {
          const result = await api.getModelSelection(workspaceId, sessionId);
          if (epoch !== selectionEpoch) return false;
          if (result.workspace_id !== workspaceId || result.session_id !== sessionId || (result.bound && !result.model_id)) throw new Error(tr("模型绑定响应不完整，请重试。"));
          if (result.bound && get().sessions.some(s => s.id === sessionId && sessionWorkspaceId(s) === workspaceId && s.modelId !== result.model_id)) {
            set(st => ({ sessions: st.sessions.map(s => s.id === sessionId && sessionWorkspaceId(s) === workspaceId ? { ...s, modelId: result.model_id } : s) }));
            await flushChatPersistence();
          }
          if (lastRestoreError?.sessionId === sessionId && get().modelSelectionError === lastRestoreError.message) {
            lastRestoreError = undefined;
            set({ modelSelectionError: null });
          }
          return true;
        } catch (error) {
          if (epoch === selectionEpoch) {
            lastRestoreError = { sessionId, message: tr("无法恢复会话模型：{0}", errMessage(error)) };
            set({ modelSelectionError: lastRestoreError.message });
          }
          return false;
        }
      },

      appendMessage: (sessionId, msg) => {
        set((st) => ({
          sessions: st.sessions.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  title:
                    !s.titleEdited && (s.title === "新会话" || s.title === "New chat") && msg.role === "user"
                      ? automaticSessionTitle(msg.content)
                      : s.title,
                  messages: [...s.messages, msg],
                  updatedAt: Date.now(),
                }
              : s
          ),
        }));
        flushChatPersistence();
      },

      updateMessage: (sessionId, msgId, patch) => set((st) => ({
        sessions: st.sessions.map((s) => s.id === sessionId ? {
          ...s,
          messages: s.messages.map((m) => m.id === msgId ? { ...m, ...patch, id: m.id, role: m.role } : m),
        } : s),
      })),

      appendToken: (sessionId, msgId, token, reasoning) => set(state => {
        const index = state.sessions.findIndex(s => s.id === sessionId);
        if (index < 0 || (!token && !reasoning)) return state;
        const session = state.sessions[index];
        const messageIndex = session.messages[session.messages.length - 1]?.id === msgId ? session.messages.length - 1 : session.messages.findIndex(m => m.id === msgId);
        if (messageIndex < 0) return state;
        const messages = session.messages.slice();
        const message = messages[messageIndex];
        messages[messageIndex] = { ...message, content: message.content + token,
          ...(reasoning ? { reasoningContent: (message.reasoningContent ?? '') + reasoning, reasoningStartedAt: message.reasoningStartedAt ?? Date.now(), reasoningLastAt: Date.now() } : {}) };
        const sessions = state.sessions.slice();
        sessions[index] = { ...session, messages, updatedAt: Date.now() };
        sessionLists.set(sessions, selectSessionList(state));
        return { sessions };
      }),

      finishMessage: (sessionId, msgId, error) => {
        set((st) => ({
          sessions: st.sessions.map((s) =>
            s.id === sessionId
              ? {
                  ...s,
                  messages: s.messages.map((m) =>
                    m.id === msgId
                      ? { ...m, streaming: false, status: error ? "failed" : "completed", error }
                      : m
                  ),
                }
              : s
          ),
        }));
        flushChatPersistence();
      },

      removeMessageFrom: (sessionId, msgId) =>
        set((st) => ({
          sessions: st.sessions.map((s) => {
            if (s.id !== sessionId) return s;
            const idx = s.messages.findIndex((m) => m.id === msgId);
            return idx < 0 ? s : { ...s, messages: s.messages.slice(0, idx) };
          }),
        })),

      clearStreamingFlags: () => {
        // IndexedDB compares session references. Keep settled history untouched on startup.
        const current = get().sessions;
        let restored: ChatSession[] | undefined;
        current.forEach((session, index) => {
          if (!session.messages.some(message => message.streaming)) return;
          restored ??= current.slice();
          restored[index] = {
            ...session,
            messages: session.messages.map(message => {
              if (!message.streaming) return message;
              // The desktop can close after the durable ACK and before the
              // send callback. An ACK alone says nothing about delivery.
              if (message.agentRunId && message.agentEngine === 2) {
                return { ...message, streaming: false, status: message.content ? 'completed' : 'registered', error: undefined };
              }
              if (message.agentRunId) {
                return { ...message, streaming: false, status: 'disconnected', error: tr("上次任务观察已断开，请打开执行记录重连。") };
              }
              return { ...message, streaming: false, status: 'interrupted', error: tr("上次生成已中断") };
            }),
          };
        });
        if (restored) set({ sessions: restored });
      },
    }),
    {
      name: "noosphere-chat-v1",
      storage: chatStorage,
      partialize: ({ sessions, activeId }) => ({ sessions, activeId }),
      onRehydrateStorage: () => (state, error) => { useChatPersistence.setState({ready:!error}); if (!error) state?.clearStreamingFlags(); },
    }
  )
);

export const newMsgId = uid;
