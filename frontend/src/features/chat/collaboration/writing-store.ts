import { tr } from '../../../lib/language.ts';
import type { WorkspaceRun } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { flushChatPersistence, selectSessionList, useChatStore, type ChatMessage, type ChatSession } from '../chat-store';
import { commitWriting, versions, type WritingChange, type WritingSource } from './writing';

export function findWritingMessage(session: ChatSession | undefined, runId: string) {
  return session?.messages.find(m => m.agentRunId === runId && m.role === 'assistant' && !m.evidenceSnapshotOnly);
}

export function useWritingContext(run: WorkspaceRun) {
  const session = useChatStore(state => selectSessionList(state).find(s => s.id === run.session_id &&
    (s.workspaceId || 'local') === run.workspace_id));
  const sameProject = useWorkspaceStore(state => state.activeId === run.workspace_id &&
    (state.workspaces.find(w => w.id === state.activeId)?.project_path ?? '') === (run.project?.path ?? ''));
  const message = findWritingMessage(session, run.id);
  return { message, session, editable: !!message && sameProject && !run.collaboration?.history };
}

function liveMessage(run: WorkspaceRun, expected: ChatMessage) {
  const state = useWorkspaceStore.getState();
  const session = useChatStore.getState().sessions.find(s => s.id === run.session_id && (s.workspaceId || 'local') === run.workspace_id);
  const current = findWritingMessage(session, run.id);
  if (!current || current.id !== expected.id || current.writing !== expected.writing ||
    run.collaboration?.history || state.activeId !== run.workspace_id ||
    (state.workspaces.find(w => w.id === state.activeId)?.project_path ?? '') !== (run.project?.path ?? '')) {
    throw new Error(tr("会话或稿件版本已变化，请重新核对。"));
  }
  return current;
}

export function savePending(run: WorkspaceRun, expected: ChatMessage, source: WritingSource, text: string) {
  const message = liveMessage(run, expected);
  const log = message.writing ?? { source: source.source, entries: [] };
  const { current } = versions(source, log);
  useChatStore.getState().updateMessage(run.session_id, message.id,
    { writing: { ...log, pending: text === current.text ? undefined : text } });
}

export async function saveWriting(run: WorkspaceRun, expected: ChatMessage, source: WritingSource, expectedId: string,
  kind: WritingChange['kind'], text: string, fromRun?: string) {
  const message = liveMessage(run, expected);
  const writing = commitWriting(source, message.writing, expectedId, kind, text, fromRun);
  useChatStore.getState().updateMessage(run.session_id, message.id, { content: text, writing });
  if (!await flushChatPersistence()) throw new Error(tr("本次修改尚未写入会话存储，请复制或导出正文。"));
}
