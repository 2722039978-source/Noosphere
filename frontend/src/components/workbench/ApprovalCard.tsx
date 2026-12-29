import { tr, localizeLabels } from '../../lib/language.ts';
import { useContext, useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { InspectorContext } from '@/components/workbench/Inspector';
import type { AgentAction } from '@/lib/api';
import { errMessage } from '@/lib/api';
import { cn } from '@/lib/utils';

export type ApprovalDecision = 'approve' | 'reject' | 'cancel' | 'rollback';

const kinds = localizeLabels({ file: '文件修改', test: '项目测试', service: '服务操作' });
const statuses: Record<string, string> = localizeLabels({
  pending: '待审批', applying: '写入中', running: '执行中', applied: '已执行',
  completed: '测试命令已完成', failed: '执行失败', rejected: '已拒绝', cancelled: '已取消',
  rolled_back: '已恢复', interrupted: '执行中断，需核查', rolling_back: '恢复中',
  historical: '历史记录', obsolete: '文件版本已变化',
});

function statusLabel(action: AgentAction) {
  return statuses[action.restored_status || action.status] ?? tr("状态未知");
}

const EMPTY_FILE_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

function snapshotText(value?: string, hash?: string) {
  if (typeof value === 'string') return value;
  if (hash === EMPTY_FILE_SHA256) return '';
}

function changedLines(before: string, after: string) {
  const lines = (text: string) => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
  const original = lines(before);
  const proposed = lines(after);
  let first = 0;
  while (first < Math.min(original.length, proposed.length) && original[first] === proposed[first]) first++;
  let originalEnd = original.length;
  let proposedEnd = proposed.length;
  while (originalEnd > first && proposedEnd > first && original[originalEnd - 1] === proposed[proposedEnd - 1]) {
    originalEnd--;
    proposedEnd--;
  }
  return { first, removed: original.slice(first, originalEnd), added: proposed.slice(first, proposedEnd) };
}

function ChangePreview({ action }: { action: AgentAction }) {
  const before = action.existed ? snapshotText(action.before, action.before_hash) : '';
  const after = snapshotText(action.after, action.after_hash);
  const diff = useMemo(() => before === undefined || after === undefined ? undefined : changedLines(before, after), [before, after]);
  const snapshots = [
    { title: tr("修改前"), content: action.existed ? before : tr("（文件不存在）") },
    { title: tr("修改后"), content: after },
  ];
  const previewLimit = 120;
  const groups = diff ? [
    { kind: 'removed', sign: '−', label: tr("删除"), lines: diff.removed },
    { kind: 'added', sign: '+', label: tr("新增"), lines: diff.added },
  ] : [];
  return <div className="grid min-w-0 gap-2">
    {diff && (diff.removed.length || diff.added.length ? <div tabIndex={0} role="region" aria-label={tr("文件差异")}
      className="ns-well max-h-56 overflow-auto rounded-card border border-border-seam py-2 font-mono text-meta">
      {groups.flatMap(group => group.lines.slice(0, previewLimit).map((line, index) => <div key={group.kind + index}
        data-change={group.kind} className="flex min-w-max gap-2 px-3 leading-5 even:bg-bg-panel">
        <span aria-hidden="true" className="w-11 shrink-0 text-right text-text-3">{diff.first + index + 1} {group.sign}</span>
        <span className="sr-only">{group.label}{tr("第 {0} 行", diff.first + index + 1)}</span>
        <code className="whitespace-pre">{line.replace(/(?:\r\n|\r|\n)$/, '') || ' '}</code>
      </div>))}
    </div> : <p className="text-label text-text-3">{tr("前后文件内容一致。")}</p>)}
    {groups.some(group => group.lines.length > previewLimit) && <p className="text-label text-text-3">{tr("新增和删除各预览前")} {previewLimit} {tr("行。完整内容可展开查看。")}</p>}
    <details className="rounded-control">
      <summary className="cursor-pointer rounded-control text-label font-medium">{tr("完整文件对照")}</summary>
      <div className="mt-2 grid min-w-0 gap-3">
        {snapshots.map(snapshot => <div key={snapshot.title} className="min-w-0">
          <h5 className="mb-1 text-label font-medium">{snapshot.title}</h5>
          {snapshot.content === undefined
            ? <p className="text-label text-text-3">{tr("未提供文件内容。")}</p>
            : <pre tabIndex={0} aria-label={snapshot.title + tr("内容")}
              className="ns-well max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-card border border-border-seam p-3 font-mono text-meta">
              {snapshot.content || tr("（空文件）")}
            </pre>}
        </div>)}
      </div>
    </details>
  </div>;
}

function OperationFacts({ action, edits }: { action: AgentAction; edits: readonly AgentAction[] }) {
  return <>
    {action.kind === 'file' ? (
      <div className="grid gap-2">
        <p className="text-label text-text-2">{action.existed ? tr("替换现有文件中的匹配文本") : tr("创建新文件")}{tr("。执行和恢复时会核对文件版本。")}</p>
        <ChangePreview action={action} />
      </div>
    ) : (
      <div className="grid gap-2">
        <h5 className="text-label font-medium">{tr("完整命令")}</h5>
        {action.command ? (
          <pre tabIndex={0} aria-label={tr("完整命令")} className="ns-well max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-card border border-border-seam p-3 font-mono text-ui">
            {action.command}
          </pre>
        ) : <p className="text-label text-text-3">{tr("未提供命令。")}</p>}
        {action.kind === 'test' ? (
          <div className="grid gap-1 text-label text-text-2">
            {action.path && <p>{tr("执行目录")} <span className="break-all font-mono">{action.path}</span></p>}
            <p>{tr("测试会执行项目代码，可能写入文件或访问网络。停止操作会终止测试进程，测试产生的副作用需手动处理。")}</p>
          </div>
        ) : (
          <div className="grid gap-1 text-label text-text-2">
            {action.service && <p>{tr("服务")} <span className="font-mono">{action.service}</span></p>}
            {(action.previous || action.target) && <p>{tr("状态")} <span className="font-mono">{action.previous || '—'} → {action.target || '—'}</span></p>}
            <p>{tr("服务状态变化可能影响依赖它的应用。操作使用当前权限，权限不足时会返回错误。")}</p>
          </div>
        )}
      </div>
    )}
    {action.kind === 'test' && edits.length > 0 && <div className="grid gap-1 text-label text-text-2">
      <h5 className="font-medium">{tr("验证前需完成本任务的文件修改")}</h5>
      <ul className="ml-4 list-disc">
        {edits.map(edit => <li key={edit.id} className="break-all"><span className="font-mono">{edit.path}</span> · {statusLabel(edit)}</li>)}
      </ul>
    </div>}
  </>;
}

export function ApprovalCard({ action, edits = [], inScope, onDecision, onModify }: {
  action: AgentAction;
  edits?: readonly AgentAction[];
  inScope: boolean;
  onDecision: (decision: ApprovalDecision) => Promise<void>;
  onModify: (adjustment: string) => void;
}) {
  const headingId = useId();
  const editId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const modifyButton = useRef<HTMLButtonElement>(null);
  const adjustmentInput = useRef<HTMLTextAreaElement>(null);
  const lock = useRef(false);
  const inspector = useContext(InspectorContext);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [adjustment, setAdjustment] = useState('');
  const [error, setError] = useState('');

  const pending = !action.restored_history && action.status === 'pending';
  const running = !action.restored_history && action.status === 'running';
  const canRestore = !action.restored_history && action.kind !== 'test' && ['applied', 'interrupted'].includes(action.status);
  const hasReviewDetails = action.kind === 'file'
    ? Boolean(action.path && (!action.existed || snapshotText(action.before, action.before_hash) !== undefined) &&
      snapshotText(action.after, action.after_hash) !== undefined)
    : Boolean(action.command?.trim());
  const canApprove = pending && inScope && hasReviewDetails && !action.blocked_reason && !busy;
  const title = kinds[action.kind] ?? tr("操作");
  const intent = action.reason?.trim() || tr("未提供操作说明。");

  async function decide(decision: ApprovalDecision, trigger: HTMLButtonElement) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await onDecision(decision);
      requestAnimationFrame(() => {
        if ((document.activeElement === document.body && !trigger.isConnected) || document.activeElement === trigger) {
          heading.current?.focus({ preventScroll: true });
        }
      });
    } catch (problem) {
      setError(errMessage(problem));
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) (trigger.isConnected ? trigger : heading.current)?.focus({ preventScroll: true });
      });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function showInspection(event: MouseEvent<HTMLButtonElement>) {
    inspector?.openInspection({
      title: action.kind === 'file' ? tr("文件改动") : tr("审批详情"),
      description: (action.kind === 'file' ? action.path : action.service) || title,
      content: <div className="grid gap-3">
        <p className="whitespace-pre-wrap">{intent}</p>
        <p className="break-all font-mono text-meta text-text-3">{action.project_path}</p>
        <OperationFacts action={action} edits={edits} />
      </div>,
    }, event.currentTarget);
  }

  function openEdit() {
    setError('');
    setEditing(true);
    requestAnimationFrame(() => adjustmentInput.current?.focus());
  }

  function closeEdit() {
    setEditing(false);
    modifyButton.current?.focus();
  }

  return <article aria-labelledby={headingId} aria-busy={busy}
    className={cn('ns-card grid gap-3 rounded-card border border-border-seam p-4 text-ui', pending && 'border-t-[3px] border-t-signal-light')}>
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h4 ref={heading} id={headingId} tabIndex={-1} className="rounded-control font-semibold">{title}</h4>
      <span className="flex flex-wrap items-center gap-2">
        <Badge variant={pending ? 'pending' : action.status === 'failed' || action.status === 'interrupted' ? 'err' : 'outline'}>
          {statusLabel(action)}
        </Badge>
        {action.restored_history && <span className="text-meta text-text-3">{tr("历史记录")}</span>}
      </span>
    </header>
    <p className="whitespace-pre-wrap break-words">{intent}</p>
    <div className="grid gap-1">
      <h5 className="text-label font-medium">{tr("影响的文件")}</h5>
      {action.kind === 'file' && action.path ? <ul className="flex flex-wrap gap-1 break-all font-mono text-label"><li className="ns-well rounded-control border border-border-seam px-2 py-0.5">{action.path}</li></ul>
        : <p className="text-label text-text-3">{tr("未提供受影响文件清单。")}</p>}
    </div>
    {action.project_path && <p className="break-all text-meta text-text-3">{tr("项目")} <span className="font-mono">{action.project_path}</span></p>}
    {pending && <OperationFacts action={action} edits={edits} />}
    {!pending && !inspector && <details className="rounded-control">
      <summary className="cursor-pointer rounded-control text-label text-text-2">{tr("查看操作详情")}</summary>
      <div className="mt-2"><OperationFacts action={action} edits={edits} /></div>
    </details>}
    {action.exit_code != null && <p className="text-label">{tr("退出码")} <span className="font-mono">{action.exit_code}</span></p>}
    {action.output && <pre tabIndex={0} aria-label={tr("执行输出")} className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-panel border border-border-soft bg-bg-app p-3 font-mono text-meta">{action.output}</pre>}
    {action.error && <p role="alert" className="whitespace-pre-wrap break-words text-label text-signal">{action.error}</p>}
    {action.restored_history && <p className="text-label text-text-3">{tr("此操作来自备份。需要执行时，请生成新的提案。")}</p>}
    {!inScope && (pending || running || canRestore) && (
      <p role="status" className="text-label text-text-2">{tr("项目目录已变化。打开原项目后可处理这条提案。")}</p>
    )}
    {action.blocked_reason && <p role="status" className="text-label text-text-2">{action.blocked_reason}</p>}
    {error && <p role="alert" className="text-label text-signal">{error}</p>}
    <div className="flex flex-wrap items-center gap-2">
      {pending && <>
        <Button size="sm" type="button" variant="destructive" disabled={!canApprove} onClick={event => { void decide('approve', event.currentTarget); }}>{tr("批准")}</Button>
        <Button ref={modifyButton} size="sm" type="button" variant="outline" disabled={!inScope || busy}
          aria-expanded={editing && inScope} aria-controls={editing && inScope ? editId : undefined} onClick={editing ? closeEdit : openEdit}>{tr("修改")}</Button>
        <Button size="sm" type="button" variant="outline" disabled={!inScope || busy} onClick={event => { void decide('reject', event.currentTarget); }}>{tr("拒绝")}</Button>
      </>}
      {running && <Button size="sm" type="button" variant="outline" disabled={!inScope || busy}
        onClick={event => { void decide('cancel', event.currentTarget); }}>{tr("停止执行")}</Button>}
      {canRestore && <Button size="sm" type="button" variant="outline" disabled={!inScope || busy}
        onClick={event => { void decide('rollback', event.currentTarget); }}>{action.kind === 'file' ? tr("恢复原文件") : tr("恢复原服务状态")}</Button>}
      {inspector && <Button size="sm" type="button" variant="ghost" onClick={showInspection}>{action.kind === 'file' ? tr("在检查器查看改动") : tr("在检查器查看详情")}</Button>}
    </div>
    {editing && pending && inScope && <div id={editId} className="grid gap-2 rounded-panel border border-border-soft bg-bg-panel p-3">
      <label htmlFor={editId + '-adjustment'} className="font-medium">{tr("希望如何调整这项操作？")}</label>
      <textarea ref={adjustmentInput} id={editId + '-adjustment'} value={adjustment} onChange={event => setAdjustment(event.target.value)}
        rows={3} maxLength={2000} className="w-full resize-y rounded-control border border-border-strong bg-bg-input p-2 text-ui" />
      <p className="text-label text-text-2">{tr("修改内容会带入新的任务草稿。原提案仍留在这里等待审批。")}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" type="button" variant="ghost" onClick={closeEdit}>{tr("取消修改")}</Button>
        <Button size="sm" type="button" disabled={!adjustment.trim() || busy} onClick={() => {
          setError('');
          try { onModify(adjustment.trim()); } catch (problem) { setError(errMessage(problem)); }
        }}>{tr("准备修改后的任务")}</Button>
      </div>
    </div>}
  </article>;
}
