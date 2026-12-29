import { tr } from '../../../lib/language.ts';
import { useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Copy, Download, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { errMessage, type WorkspaceRun } from '@/lib/api';
import type { CollaborationRecord } from '@/lib/collaboration';
import { taskRecordPath } from '@/lib/task-client';
import { ApplyRewrite, RewriteForm } from './Rewrite';
import { versions, writingDiff, writingSource, type RewriteTarget, type WritingChange, type WritingSource } from './writing';
import { savePending, saveWriting, useWritingContext } from './writing-store';

function ExportText({ text, id }: { text: string; id: string }) {
  const [status, setStatus] = useState('');
  async function copy() {
    try { await navigator.clipboard.writeText(text); setStatus(tr("正文已复制")); }
    catch { setStatus(tr("无法访问剪贴板，请手动选择正文复制。")); }
  }
  function download() {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = 'Noosphere-' + id.replace(/[^A-Za-z0-9_-]/g, '_') + '.md';
      link.click();
    } catch (error) { setStatus(errMessage(error)); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  return <>
    <Button size="sm" variant="ghost" disabled={!text} onClick={() => void copy()}><Copy aria-hidden="true" />{tr("复制正文")}</Button>
    <Button size="sm" variant="ghost" disabled={!text} onClick={download}><Download aria-hidden="true" />{tr("导出 Markdown")}</Button>
    {status && <span role="status">{status}</span>}
  </>;
}

function Diff({ before, after }: { before: string; after: string }) {
  const blocks = useMemo(() => writingDiff(before, after), [before, after]);
  return <div aria-label={tr("正文差异")} className="max-h-60 overflow-auto rounded-control border border-border-soft p-2 text-ui leading-6 whitespace-pre-wrap wrap-anywhere">
    {blocks.map(({ kind, text }, i) => kind === 'remove'
      ? <del key={i} className="block text-signal">− {text}</del>
      : kind === 'add' ? <ins key={i} className="block text-ok">+ {text}</ins> : <span key={i} className="block">{text}</span>)}
  </div>;
}

function WritingEditor({ run, source }: { run: WorkspaceRun; source: WritingSource }) {
  const { message, session, editable } = useWritingContext(run);
  const log = message?.writing;
  const { current, all, previous } = versions(source, log);
  const [target, setTarget] = useState('final');
  const compare = all.get(target) ?? all.get('final')!;
  const [compared, setCompared] = useState({ current: 'draft', target: 'final' });
  const [selection, setSelection] = useState<RewriteTarget>();
  const [feedback, setFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const working = log?.pending ?? current.text;
  const pending = log?.pending !== undefined;
  const stale = compared.current !== current.id || compared.target !== compare.id || pending;
  const steps = run.collaboration?.steps || [];
  const review = [...steps].reverse().find(step => step.id === 'edit' && step.status === 'completed');
  const notes = [...steps].reverse().find(step => step.id === 'final' && step.status === 'completed')?.notes;
  const branch = session?.messages.slice().reverse().find(m => m.rewrite?.runId === run.id && m.agentRunId);
  function change(text: string) {
    if (!message || !editable) return;
    setSelection(undefined);
    setFeedback('');
    try { savePending(run, message, source, text); } catch (error) { setFeedback(errMessage(error)); }
  }
  async function commit(kind: WritingChange['kind'], text: string) {
    if (!message || !editable || saving) return;
    setSelection(undefined);
    setSaving(true);
    try {
      await saveWriting(run, message, source, current.id, kind, text);
      setFeedback(tr("已保存新版本。旧稿可在版本列表恢复。"));
      setTarget(kind === 'adopt' ? 'draft' : 'final');
    } catch (error) { setFeedback(errMessage(error)); }
    finally { setSaving(false); }
  }
  function rewrite() {
    const editor = field.current;
    if (!editor || pending) return;
    const start = editor.selectionStart, end = editor.selectionEnd;
    if (!working.slice(start, end).trim()) { setFeedback(tr("请先在正文中选取一段文字。")); editor.focus(); return; }
    setFeedback('');
    setSelection({ start, end, runId: run.id, source: source.source, current: current.id });
  }
  return <div className="space-y-2 pt-2" aria-label={tr("写作版本")}>
    <p className="text-text-3">{tr("当前为")}{current.title}{pending && (" " + tr("· 有未定稿的手改"))}{tr("。采用或保存后，原对话将使用该版本继续追问。")}</p>
    {!editable && <p>{tr("当前只可查看。可复制、导出或返回原会话修改。")}</p>}
    <textarea aria-label={tr("当前正文")} ref={field} rows={6} readOnly={!editable || saving} value={working}
      className="ns-team-field max-h-80 min-h-28 w-full resize-y p-2 text-ui leading-6"
      onChange={event => change(event.target.value)} />
    <div className="flex flex-wrap gap-1.5">
      {editable && <>
        <Button size="sm" disabled={!pending || saving || !working.trim()} onClick={() => void commit('manual', working)}>{tr("保存手改")}</Button>
        <Button size="sm" variant="outline" onClick={rewrite} disabled={pending || saving}>{tr("选段重写")}</Button>
        {previous && <Button size="sm" variant="outline" disabled={pending || saving} onClick={() => void commit('restore', previous.text)}>{tr("撤回上次改动")}</Button>}
      </>}
      <ExportText text={working} id={run.id + '-' + current.id} />
    </div>
    {feedback && <p role="status">{feedback}</p>}
    {selection && <RewriteForm run={run} target={selection} text={working.slice(selection.start, selection.end)} close={() => setSelection(undefined)} />}
    {branch?.agentRunId && <Link className="block underline underline-offset-4" to={taskRecordPath(branch.agentRunId)}>{tr("查看最近的选段重写")}</Link>}
    <div className="flex flex-wrap items-center gap-2 border-t border-border-soft pt-2">
      <label className="inline-flex min-w-0 items-center gap-2">{tr("比较版本")}
        <select aria-label={tr("比较版本")} className="ns-team-field flex-1" value={target} onChange={e => setTarget(e.target.value)}>
          {[...all.values()].map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>
      {stale && <Button size="sm" variant="outline" disabled={pending} onClick={() => setCompared({ current: current.id, target: compare.id })}>{tr("重新对比")}</Button>}
      {editable && <Button size="sm" disabled={stale || saving || current.text === compare.text}
        onClick={() => void commit(compare.id === 'final' ? 'adopt' : 'restore', compare.text)}>
        {compare.id === 'final' ? tr("采用修订稿") : compare.id === 'draft' ? tr("恢复原稿") : tr("恢复所选版本")}
      </Button>}
    </div>
    {stale ? <p role="status" className="text-warn">{pending ? tr("有未保存的手改，请先保存再对比。") : tr("比较对象或正文已变化，请重新对比后再采用。")}</p> :
      <><p>{current.title} → {compare.title} {tr("· 删除和新增分别由 − 和 + 标记")}</p><Diff before={working} after={compare.text} /></>}
    {review?.content && <details><summary className="cursor-pointer">{tr("编辑意见")}</summary>
      <p className="max-h-60 overflow-auto whitespace-pre-wrap wrap-anywhere">{review.content}</p></details>}
    {notes && <details><summary className="cursor-pointer">{tr("修改理由与未采纳意见")}</summary>
      <p className="max-h-60 overflow-auto whitespace-pre-wrap wrap-anywhere">{notes}</p></details>}
  </div>;
}

export function WritingPanel({ run, record }: { run: WorkspaceRun; record: CollaborationRecord }) {
  const [open, setOpen] = useState(false);
  const { message } = useWritingContext(run);
  const source = writingSource(run);
  const answer = (run.result as { answer?: string } | null)?.answer;
  if (!source) return answer ? <ExportText text={answer} id={run.id} /> : null;
  const log = message?.writing;
  let invalid = '';
  try { versions(source, log); } catch (error) { invalid = errMessage(error); }
  const current = log?.entries.length && !invalid ? message?.content : source.revised;
  return <div className="space-y-1.5 border-t border-border-soft pt-1.5">
    {message?.rewrite && !record.history && <ApplyRewrite run={run} target={message.rewrite} text={current || source.revised} />}
    <div className="flex flex-wrap items-center gap-1">
      <Button size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Pencil aria-hidden="true" />{open ? tr("收起版本") : tr("对比与修改")}
      </Button>
      {!open && <ExportText text={current || source.revised} id={run.id} />}
      {!!log?.entries.length && <span>{tr("已保存")} {log.entries.length} {tr("个版本")}</span>}
      {log?.pending !== undefined && <span className="text-warn">{tr("有手改草稿")}</span>}
    </div>
    {open && (invalid ? <p role="alert">{invalid}</p> : <WritingEditor run={run} source={source} />)}
  </div>;
}
