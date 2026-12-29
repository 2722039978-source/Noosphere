import { tr } from '../../lib/language.ts';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { api, errMessage, type WorkspaceRun } from '@/lib/api';
import { isRunActive, RUN_STATUS_LABEL, waitForWorkspaceRun } from '@/lib/task-client';
import { useWorkspaceStore } from '@/stores/workspace-store';

type DiagnosisResult = Awaited<ReturnType<typeof api.devopsLoop>>;

export function DiagnosticAgentPanel() {
  const [issue, setIssue] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<DiagnosisResult>();
  const [error, setError] = useState('');
  const [task, setTask] = useState<WorkspaceRun>();
  const [cancelling, setCancelling] = useState(false);
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const observation = useRef<AbortController | null>(null);

  useEffect(() => {
    setBusy(false);
    setTask(undefined);
    setResult(undefined);
    setError('');
    setCancelling(false);
    return () => {
      observation.current?.abort();
      observation.current = null;
    };
  }, [workspaceId]);

  function isCurrent() {
    return useWorkspaceStore.getState().activeId === workspaceId;
  }

  function checkTask(run: WorkspaceRun, id?: string) {
    if (run.workspace_id !== workspaceId || run.kind !== 'diagnosis' || (id && run.id !== id)) {
      throw new Error(tr("诊断任务归属不匹配，请在原项目中重新打开。"));
    }
    return run;
  }

  async function runDiagnosis() {
    const question = issue.trim();
    if (observation.current || !question || !isCurrent()) return;
    const controller = new AbortController();
    observation.current = controller;
    setBusy(true);
    setError('');
    setResult(undefined);
    setTask(undefined);
    let cancelled = false;
    try {
      const submitted = checkTask(await api.submitWorkspaceRun(workspaceId, 'diagnosis', (tr("诊断 ·") + " ") + question.slice(0, 60), { issue: question }));
      if (controller.signal.aborted || !isCurrent()) return;
      setTask(submitted);
      const completed = await waitForWorkspaceRun(submitted.id, async id => checkTask(await api.getWorkspaceRun(id), id), {
        signal: controller.signal,
        onUpdate: next => {
          cancelled = next.status === 'cancelled';
          if (isCurrent()) setTask(next);
        },
      });
      if (isCurrent()) setResult(completed.result as DiagnosisResult);
    } catch (problem) {
      if (!cancelled && !controller.signal.aborted && isCurrent()) setError(errMessage(problem));
    } finally {
      if (observation.current === controller) {
        observation.current = null;
        setBusy(false);
      }
    }
  }

  async function cancel() {
    if (!task || cancelling || !isCurrent()) return;
    setCancelling(true);
    try {
      const cancelled = checkTask(await api.cancelWorkspaceRun(task.id), task.id);
      if (isCurrent()) setTask(cancelled);
    } catch (problem) {
      if (isCurrent()) setError(errMessage(problem));
    } finally {
      if (isCurrent()) setCancelling(false);
    }
  }

  return <section className="grid gap-3 border-b border-border-soft pb-5" aria-label={tr("按问题诊断")}>
    <h2 className="text-view font-semibold">{tr("按问题诊断")}</h2>
    <p className="text-label text-text-2">{tr("描述故障，运行只读检查。")}</p>
    <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void runDiagnosis(); }}>
      <Input aria-label={tr("诊断问题")} value={issue} disabled={busy} maxLength={4000} onChange={event => setIssue(event.target.value)}
        placeholder={tr("例如，检查 Spooler 服务的状态")} className="min-w-48 flex-1" />
      <Button type="submit" disabled={busy || !issue.trim()}>{busy ? tr("诊断中…") : tr("开始诊断")}</Button>
      {task && isRunActive(task) && <Button type="button" variant="outline" disabled={cancelling} onClick={() => void cancel()}>
        {cancelling ? tr("取消中…") : tr("取消诊断")}
      </Button>}
    </form>
    {error && <p role="alert" className="text-label text-signal">{error}</p>}
    {(busy || task?.status === 'cancelled') && <p role="status" className="text-label text-text-3">
      {task?.status === 'cancelled' ? tr("诊断已取消。") : task ? RUN_STATUS_LABEL[task.status] : tr("正在提交")}
    </p>}
    {task && <Button variant="link" size="sm" className="justify-self-start px-0" asChild>
      <Link to={NOTEBOOK_ROUTES.tasks + '?task=' + encodeURIComponent(task.id)}>{tr("查看任务记录")}</Link>
    </Button>}
    {result && <div className="space-y-2">
      <p className="whitespace-pre-wrap text-answer">{result.answer}</p>
      {result.trace?.map((step, index) => <details key={index} className="rounded-panel border border-border-soft bg-bg-panel p-3">
        <summary className="cursor-pointer rounded-control text-label"><code>{step.action}</code> · {step.result?.success ? tr("完成") : tr("未完成")}</summary>
        <div className="mt-2 space-y-2 text-label text-text-2">
          {step.thought && <p>{step.thought}</p>}
          {(step.result?.output || step.result?.error) && (
            <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-mono">{step.result.output || step.result.error}</pre>
          )}
        </div>
      </details>)}
    </div>}
  </section>;
}
