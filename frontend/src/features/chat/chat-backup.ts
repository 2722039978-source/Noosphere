import { tr } from '../../lib/language.ts';
import type { ChatSession } from './chat-store';
import { maxReasoningContentUnits } from './stream-runner';
import { validRewrite, validWritingHistory } from './collaboration/writing';

export const maxCitationSnapshots = 12;

export const attachmentMaxMiB = 200;
export const attachmentMaxBytes = attachmentMaxMiB * 1024 * 1024;

export interface ChatSnapshot { sessions: ChatSession[]; activeId: string | null }

export function splitProjectReferences(content: string) {
  return content.split(/(@\[[^\]\r\n]+:[1-9]\d*\])/u);
}

export function automaticSessionTitle(content: string) {
  return splitProjectReferences(content).filter((_, index) => index % 2 === 0).join(' ')
    .replace(/\s+/gu, ' ').trim() || tr("新会话");
}

export const sessionWorkspaceId = (session: ChatSession) => session.workspaceId ?? 'local';
export const sessionsInWorkspace = (sessions: ChatSession[], workspaceId: string) => sessions.filter(session => sessionWorkspaceId(session) === workspaceId);
export function activeWorkspaceSession(sessions: ChatSession[], activeId: string | null, workspaceId: string) {
  const scoped = sessionsInWorkspace(sessions, workspaceId);
  return scoped.find(session => session.id === activeId) ?? scoped[0] ?? null;
}

export function chatBackupPlatform(): string | undefined {
  const host = typeof navigator === 'undefined' ? '' : navigator.platform;
  if (/^Win/.test(host)) return 'windows';
  if (/^Mac/.test(host)) return 'macos';
  if (/^Linux/.test(host)) return 'linux';
  return undefined;
}

export function parseChatBackup(raw: string): ChatSnapshot & { sourcePlatform?: string } {
  const envelope = JSON.parse(raw);
  if (!envelope || (envelope.format && (envelope.format !== 'noosphere-chat-backup' || ![1, 2].includes(envelope.version)))) throw new Error(tr("不支持此备份版本。"));
  if (envelope.version === 2 && ![null, 'windows', 'macos', 'linux'].includes(envelope.source_platform)) throw new Error(tr("备份缺少有效的来源平台。"));
  const sourcePlatform = envelope.version === 2 ? envelope.source_platform as string | null : null;
  const snapshot = validateChatSnapshot(envelope.state);
  return sourcePlatform ? { ...snapshot, sourcePlatform } : snapshot;
}

// Validate structure without serializing or imposing a lifetime size cap;
// exported archives must remain importable as they accumulate conversations.
export function validateChatSnapshot(value: unknown): ChatSnapshot {
  const state = value as ChatSnapshot;
  if (!state || !Array.isArray(state.sessions) || (state.activeId !== null && typeof state.activeId !== 'string')) throw new Error(tr("会话备份格式无效。"));
  const ids = new Set<string>();
  for (const session of state.sessions) {
    if (!session || typeof session.id !== 'string' || !session.id || ids.has(session.id) || typeof session.title !== 'string' || typeof session.modelId !== 'string' || !Number.isFinite(session.createdAt) || !Number.isFinite(session.updatedAt) || !Array.isArray(session.messages)) throw new Error(tr("会话数据不完整或 ID 重复。"));
    if (session.titleEdited !== undefined && typeof session.titleEdited !== 'boolean') throw new Error(tr("会话标题状态无效。"));
    if (session.workspaceId !== undefined && (typeof session.workspaceId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(session.workspaceId))) throw new Error(tr("会话工作区标识无效。"));
    ids.add(session.id);
    const messages = new Set<string>();
    for (const message of session.messages) {
      if (!message || typeof message.id !== 'string' || !message.id || messages.has(message.id) || !['user','assistant'].includes(message.role) || typeof message.content !== 'string' || !Number.isFinite(message.createdAt)) throw new Error(tr("消息数据无效。"));
      if (message.reasoningContent !== undefined && (message.role !== 'assistant' || typeof message.reasoningContent !== 'string' ||
          message.reasoningContent.length > maxReasoningContentUnits)) throw new Error(tr("思考内容格式无效。"));
      if (message.sourceProjectPath !== undefined && (typeof message.sourceProjectPath !== 'string' || message.sourceProjectPath.length > 32767)) throw new Error(tr("消息来源项目无效。"));
      if (message.evidenceSnapshotOnly !== undefined && typeof message.evidenceSnapshotOnly !== 'boolean') throw new Error(tr("导入的证据状态无效。"));
      if (message.attachments !== undefined && (!Array.isArray(message.attachments) || message.attachments.length > 3 || message.attachments.some(file =>
        !file || typeof file.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(file.id) || typeof file.name !== 'string' || file.name.length > 1040 ||
        typeof file.source_hash !== 'string' || !/^[a-f0-9]{64}$/.test(file.source_hash) || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > attachmentMaxBytes ||
        file.ocr_required !== undefined && typeof file.ocr_required !== 'boolean'))) throw new Error(tr("附件引用格式无效。"));
      if (message.memoryCandidateDismissed !== undefined && typeof message.memoryCandidateDismissed !== 'boolean') throw new Error(tr("记忆候选状态无效。"));
      if (message.retrievalMode !== undefined && !['lexical', 'semantic'].includes(message.retrievalMode)) throw new Error(tr("检索模式无效。"));
      if (message.contextWarnings !== undefined && (!Array.isArray(message.contextWarnings) || message.contextWarnings.length > 8 || message.contextWarnings.some(w => typeof w !== 'string' || w.length > 8192))) throw new Error(tr("引用提示格式无效。"));
      if (message.citations !== undefined && (!Array.isArray(message.citations) || message.citations.length > maxCitationSnapshots || message.citations.some(c => {
        if (!c || !['code', 'memory', 'artifact', 'attachment'].includes(c.kind)) return true;
        if (c.kind === 'artifact' && (typeof c.artifact_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(c.artifact_id))) return true;
        if (c.kind === 'attachment' && (typeof c.attachment_id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(c.attachment_id))) return true;
        for (const key of ['id', 'title', 'excerpt', 'workspace_id'] as const) if (typeof c[key] !== 'string' || c[key].length > 20000) return true;
        for (const key of ['file', 'source_hash', 'symbol', 'memory_id', 'project_id'] as const) if (c[key] !== undefined && (typeof c[key] !== 'string' || c[key]!.length > 20000)) return true;
        for (const key of ['start_line', 'end_line', 'revision', 'page'] as const) if (c[key] !== undefined && (!Number.isSafeInteger(c[key]) || c[key]! < 0)) return true;
        return false;
      }))) throw new Error(tr("引用快照格式无效。"));
      messages.add(message.id);
      if (message.agentRunId !== undefined && (typeof message.agentRunId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(message.agentRunId))) throw new Error(tr("Agent 任务标识无效。"));
      if (message.reviewedActions !== undefined && typeof message.reviewedActions !== 'boolean') throw new Error(tr("操作模式格式无效。"));
      if (message.agentEngine !== undefined && message.agentEngine !== 2) throw new Error(tr("Agent 版本无效。"));
      if (message.collaborationMode !== undefined && !['code', 'research', 'writing'].includes(message.collaborationMode)) throw new Error(tr("协作类型无效。"));
      if (message.writing !== undefined && !validWritingHistory(message.writing)) throw new Error(tr("写作版本格式无效。"));
      if (message.rewrite !== undefined && !validRewrite(message.rewrite)) throw new Error(tr("写作选段无效。"));
      if (message.shareScope !== undefined && (!message.shareScope || typeof message.shareScope.localOnly !== 'boolean' ||
        message.shareScope.fingerprint !== undefined && typeof message.shareScope.fingerprint !== 'string' ||
        ['controller', 'origin', 'model'].some(key => typeof message.shareScope?.[key as 'controller' | 'origin' | 'model'] !== 'string'))) throw new Error(tr("协作资料范围无效。"));
      if (message.agentMode !== undefined && typeof message.agentMode !== 'boolean') throw new Error(tr("Agent 模式格式无效。"));
      if (message.agentProgress !== undefined && (typeof message.agentProgress !== 'string' || message.agentProgress.length > 8192)) throw new Error(tr("Agent 进度格式无效。"));
    }
  }
  const sessions = state.sessions.map(session => {
    const firstQuestion = session.messages.find(message => message.role === 'user')?.content;
    if (session.titleEdited || !firstQuestion || session.title !== firstQuestion.slice(0, 24)) return session;
    const title = automaticSessionTitle(firstQuestion);
    return title === session.title ? session : { ...session, title };
  });
  return { sessions, activeId: state.activeId !== null && ids.has(state.activeId) ? state.activeId : state.sessions[0]?.id ?? null };
}

export function mergeChatBackup(current: ChatSnapshot, incoming: ChatSnapshot): ChatSnapshot {
  const known = new Set(current.sessions.map((session) => session.id));
  // Existing IDs win: imports never silently replace a local conversation.
  return { sessions: [...current.sessions, ...incoming.sessions.filter((session) => !known.has(session.id))], activeId: current.activeId ?? incoming.activeId };
}
