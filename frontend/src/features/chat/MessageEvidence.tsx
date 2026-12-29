import { tr, localizeLabels } from '../../lib/language.ts';
import { useCallback, useState } from 'react';
import { api, errMessage, type ContextCitation, type SourceLocation } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import type { ChatMessage } from './chat-store';
import { ArtifactEvidence, SourceEvidence } from '@/components/CodeLensEvidence';
import { Button } from '@/components/ui/button';
import { useInspector } from '@/components/workbench/Inspector';
import { citationLabel } from './message-citations';

const kindLabel = localizeLabels({ code: '源码', attachment: '附件', memory: '项目记忆', artifact: '编译产物' });
const sourceHash = /^[a-f0-9]{64}$/i;
const artifactID = /^[A-Za-z0-9_-]{1,128}$/;

function positive(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0;
}

function sourceLocation(citation: ContextCitation): SourceLocation | undefined {
  const { file, source_hash, start_line, end_line } = citation;
  if (citation.kind !== 'code' || typeof file !== 'string' || !file || typeof source_hash !== 'string' || !sourceHash.test(source_hash)
    || !positive(start_line) || !positive(end_line) || end_line < start_line) return;
  return { file, start_line, end_line: Math.min(end_line, start_line + 199), source_hash };
}

function citationDescription(citation: ContextCitation) {
  if (positive(citation.page)) return tr("{0} · 第 {1} 页", kindLabel[citation.kind], citation.page);
  if (positive(citation.start_line)) {
    const range = positive(citation.end_line) && citation.end_line > citation.start_line
      ? tr("第 {0} 至 {1} 行", citation.start_line, citation.end_line) : tr("第 {0} 行", citation.start_line);
    return `${kindLabel[citation.kind]} · ${range}`;
  }
  if (positive(citation.revision)) return tr("{0} · 版本 {1}", kindLabel[citation.kind], citation.revision);
  return kindLabel[citation.kind];
}

function SavedEvidence({ citation, snapshotOnly }: { citation: ContextCitation; snapshotOnly: boolean }) {
  const pdf = citation.kind === 'attachment' && (positive(citation.page) || /\.pdf$/i.test(citation.title));
  return <>
    {snapshotOnly ? <p className="text-label text-text-3">{tr("此会话保存了历史节选。项目原件和附件需要从原目录或完整备份核对。")}</p>
      : pdf ? <p className="text-label text-text-3">{tr("原页预览暂不可用。此处显示保存的文字节选。")}</p>
      : <p className="text-label text-text-3">{tr("保存的节选")}</p>}
    {typeof citation.source_hash === 'string' && sourceHash.test(citation.source_hash) &&
      <p className="break-all text-meta text-text-3">{tr("文件 SHA-256")} <code className="font-mono">{citation.source_hash}</code></p>}
    {citation.excerpt ? <pre className="max-h-[65dvh] overflow-auto rounded-panel border border-border-soft bg-bg-panel p-3 font-mono text-label leading-5 text-text-2 whitespace-pre-wrap wrap-anywhere">{citation.excerpt}</pre>
      : <p className="text-label text-text-3">{tr("此记录只含来源信息。")}</p>}
  </>;
}

export function useOpenMessageCitation(message: Pick<ChatMessage, 'evidenceSnapshotOnly' | 'sourceProjectPath'>, workspaceId?: string) {
  const { openInspection } = useInspector();
  const { evidenceSnapshotOnly, sourceProjectPath } = message;
  return useCallback((citation: ContextCitation, trigger: HTMLButtonElement) => {
    const state = useWorkspaceStore.getState();
    const active = state.workspaces.find(item => item.id === state.activeId);
    const sameWorkspace = !!workspaceId && workspaceId === state.activeId && citation.workspace_id === workspaceId;
    const samePath = !!active?.project_path && sourceProjectPath === active.project_path;
    const sameProject = citation.project_id === undefined || citation.project_id === active?.project_id;
    const live = !evidenceSnapshotOnly && sameWorkspace && samePath && sameProject;
    const original = live && typeof citation.project_id === 'string' && citation.project_id === active?.project_id ? sourceLocation(citation) : undefined;
    const id = citation.kind === 'artifact' && typeof citation.artifact_id === 'string' && artifactID.test(citation.artifact_id) ? citation.artifact_id : undefined;
    const title = typeof citation.file === 'string' && citation.file ? citation.file : citation.title;

    openInspection({
      title: title || citationLabel(citation),
      description: citationDescription(citation),
      projectDirectory: original ? active?.project_path : undefined,
      content: original && workspaceId ? <SourceEvidence key={`${workspaceId}:${original.file}:${original.start_line}:${original.end_line}:${original.source_hash}`}
        workspaceId={workspaceId} location={original} snapshot={citation.excerpt} focusCited />
        : live && workspaceId && id ? <>
          <ArtifactEvidence key={`${workspaceId}:${id}`} workspaceId={workspaceId} id={id} />
          <SavedEvidence citation={citation} snapshotOnly={false} />
        </> : <SavedEvidence citation={citation} snapshotOnly={!!evidenceSnapshotOnly || !sameWorkspace || !samePath || !sameProject} />,
    }, trigger);
  }, [evidenceSnapshotOnly, openInspection, sourceProjectPath, workspaceId]);
}

export function MessageEvidence({ message, workspaceId, sessionId }: { message: ChatMessage; workspaceId?: string; sessionId?: string }) {
  const [state, setState] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  async function save() {
    if (!workspaceId || !sessionId || busy) return;
    const workspace = useWorkspaceStore.getState();
    const projectPath = workspace.workspaces.find(item => item.id === workspaceId)?.project_path ?? '';
    if (workspace.activeId !== workspaceId || (message.sourceProjectPath ?? '') !== projectPath) {
      setState(tr("此回复的项目来源与当前工作区不匹配。"));
      return;
    }
    setBusy(true);
    try {
      const item = await api.saveKnowledge(workspaceId, {
        content: message.content, category: 'solution', status: 'proposed', expected_project_path: projectPath,
        source: { kind: 'chat', session_id: sessionId, message_id: message.id, excerpt: message.content.slice(0, 1000) },
      });
      setSaved(true);
      setState(item.status === 'proposed' ? tr("已保存为待确认，可在记忆区查看。") : tr("已关联现有记忆。"));
    }
    catch (error) { setState(tr("保存失败：{0}", errMessage(error))); }
    finally { setBusy(false); }
  }
  const canSave = !message.streaming && (!message.status || message.status === 'completed') && message.content && workspaceId && sessionId;
  if (!message.contextWarnings?.length && !canSave && !state) return null;
  return <div className="mt-2 space-y-1 text-label leading-5 text-text-3">
    {message.contextWarnings?.map((warning, index) => <p role="status" key={index}>{warning}</p>)}
    {canSave && <Button variant="link" size="sm" type="button" className="h-auto justify-start px-0 py-1 text-label underline underline-offset-4"
      disabled={busy || saved} onClick={() => void save()}>{busy ? tr("正在保存…") : tr("整理为待确认记忆")}</Button>}
    {state && <p role="status">{state}</p>}
  </div>;
}
