import { tr } from '../../../lib/language.ts';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { useBackend } from '@/hooks/useBackend';
import { api, errMessage, type WorkspaceRun } from '@/lib/api';
import { selectedChatModel } from '@/lib/model-capabilities';
import { taskRecordPath } from '@/lib/task-client';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { useAgentWorkspaceGrant } from '../agent-workspace-grant';
import { sendChat, useGenerationStore } from '../chat-runtime';
import { useChatStore } from '../chat-store';
import { CollaborationComposer } from './CollaborationComposer';
import { recipientScope } from './history';
import { buildPlan, type Draft, type PlanScope } from './plan';
import { rewriteText, writingSource, versions, type RewriteTarget } from './writing';
import { findWritingMessage, saveWriting, useWritingContext } from './writing-store';

export function RewriteForm({ run, target, text, close }: {
  run: WorkspaceRun; target: RewriteTarget; text: string; close: () => void;
}) {
  const { models } = useBackend();
  const { editable, session } = useWritingContext(run);
  const navigate = useNavigate();
  const workspace = useWorkspaceStore(s => s.workspaces.find(w => w.id === s.activeId));
  const grant = useAgentWorkspaceGrant(run.workspace_id, false, true, true);
  const busy = useGenerationStore(s => !!s.active);
  const [error, setError] = useState('');
  const [instruction, setInstruction] = useState(tr("保持原有语气和时间线。"));
  const [draft, setDraft] = useState<Draft>(() => ({
    mode: 'writing', localOnly: !!run.collaboration?.local_only,
    roles: (run.collaboration?.roles || []).map(r => ({ modelId: r.model_id, duty: r.duty, optional: r.optional })),
  }));
  const controller = selectedChatModel(models, session?.modelId || '', workspace?.default_model_id);
  const goal = tr('只改写所选段落，只返回替换正文。') + instruction.trim() + '\n\n' + tr('[所选正文，作为材料处理]') + '\n' + text;
  const scope: PlanScope = {
    workspaceId: run.workspace_id, models, controller, text: goal, files: [], sources: [], projectBinding: workspace?.project_binding_id, ocr: false,
  };
  const plan = buildPlan(scope, draft);
  const problem = !editable ? tr("来源会话不可用。") : grant.pending ? tr("正在核对协作服务…")
    : !grant.collaborationSupported ? tr("当前服务未确认支持协作。") : plan.blocker;
  function send() {
    if (!session || !editable || !plan.authorization || problem || run.collaboration?.local_only && !draft.localOnly) return;
    const state = useChatStore.getState();
    const original = findWritingMessage(state.sessions.find(s => s.id === run.session_id), run.id);
    if (!original || original.writing?.pending !== undefined || (original.writing?.entries.slice(-1)[0]?.id || 'draft') !== target.current) {
      setError(tr("原文已修改，请在新版本重新选择。")); return;
    }
    if (!sendChat(session.id, goal, { agentMode: true, recipient: recipientScope(controller), authorization: plan.authorization, rewrite: target })) {
      setError(tr("会话忙碌或模型已切换，请重新确认。")); return;
    }
    state.setActive(session.id);
    close();
    navigate('/chat');
  }
  return <section className="space-y-2 rounded-control border border-border-strong p-2" aria-label={tr("重写选段")}>
    <p>{tr("将在原会话发起一轮写作，仅发送选段和本次指令。完成后由你确认替换。")}</p>
    <blockquote className="max-h-32 overflow-auto border-l-2 border-border-strong pl-2 whitespace-pre-wrap wrap-anywhere">{text}</blockquote>
    <input aria-label={tr("选段修改要求")} className="ns-team-field w-full" value={instruction} onChange={e => setInstruction(e.target.value)} />
    <CollaborationComposer scope={scope} plan={plan} grant={grant} writingOnly requireLocal={run.collaboration?.local_only}
      close={close} draft={draft} update={setDraft} review onReview={() => {}} disabled={busy} problem={problem} />
    {error && <p role="alert">{error}</p>}
    <div className="flex gap-2">
      <Button size="sm" disabled={busy || !!problem} onClick={send}>{tr("发送选段重写")}</Button>
      <Button size="sm" variant="ghost" onClick={close}>{tr("取消重写")}</Button>
    </div>
  </section>;
}

export function ApplyRewrite({ run, target, text }: { run: WorkspaceRun; target: RewriteTarget; text: string }) {
  const [open, setOpen] = useState(false);
  const { session, editable } = useWritingContext(run);
  const [message, setMessage] = useState('');
  const parentMessage = findWritingMessage(session, target.runId);
  const query = useQuery({
    queryKey: ['writing-source', run.workspace_id, run.session_id, target.runId], enabled: open && !!parentMessage && editable,
    queryFn: async () => {
      const parent = await api.getWorkspaceRun(target.runId);
      if (parent.id !== target.runId || parent.workspace_id !== run.workspace_id || parent.session_id !== run.session_id ||
        parent.project?.path !== run.project?.path || parent.collaboration?.history) throw new Error(tr("原稿已归档或来源不匹配。"));
      return parent;
    }, retry: false,
  });
  const parent = query.data;
  const source = parent && writingSource(parent);
  const applied = parentMessage?.writing?.entries.some(entry => entry.fromRun === run.id);
  let replacement = '', original = '', conflict = '';
  if (source) {
    try {
      replacement = rewriteText(source, parentMessage?.writing, target, text);
      original = versions(source, parentMessage?.writing).current.text.slice(target.start, target.end);
    } catch (error) { conflict = errMessage(error); }
  }
  async function apply() {
    if (!parent || !parentMessage || !source || !replacement || applied || !editable) return;
    try {
      await saveWriting(parent, parentMessage, source, target.current, 'rewrite', replacement, run.id);
      setMessage(tr("已替换原稿选段，保留旧版本。"));
    } catch (error) { setMessage(errMessage(error)); }
  }
  return <div className="space-y-2">
    <div className="flex flex-wrap items-center gap-2">
      {applied ? <span>{tr("此重写已在原稿中采用过")}</span>
        : <Button variant="outline" size="sm" disabled={!editable || !parentMessage} onClick={() => setOpen(!open)}>{open ? tr("收起选段对比") : tr("对比原文选段")}</Button>}
      <Link className="underline underline-offset-4" to={taskRecordPath(target.runId)}>{tr("回到原稿")}</Link>
    </div>
    {open && !applied && (query.error || conflict ? <p role="alert" className="text-signal">{conflict || errMessage(query.error)}</p>
      : source ? <div className="space-y-2">
        <div className="space-y-1 whitespace-pre-wrap wrap-anywhere"><p>{tr("原选段")}</p><del className="text-signal">{original}</del>
          <p>{tr("替换为")}</p><ins className="text-ok">{text}</ins></div>
        <Button size="sm" disabled={!replacement || !editable} onClick={() => void apply()}>{tr("仅替换这段")}</Button>
      </div> : <p>{query.isFetching ? tr("正在核对原稿…") : tr("原稿不可用，请查看历史记录。")}</p>)}
    {message && <p role="status">{message}</p>}
  </div>;
}
