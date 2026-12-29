import { tr, localizeLabels } from '../lib/language.ts';
import { Link } from 'react-router-dom';
import { ChevronDown, Wrench } from 'lucide-react';
import { taskRecordPath } from '@/lib/task-client';
import { AgentDeliveryPanel } from './AgentDeliveryPanel';
import { AgentRunTimeline } from './AgentRunTimeline';
import { useEffect, useRef, useState } from 'react';
import { api, errMessage, type ContextCitation, type RunEvent } from '@/lib/api';
import { useRunRecord } from '@/hooks/useRunRecord';
import { isRunActive, RUN_STATUS_LABEL } from '@/lib/task-client';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { AgentActions } from './AgentActions';
import { Button } from './ui/button';
import { StatusDot } from './ui/status-dot';
import { SourceEvidenceButton } from './CodeLensEvidence';

interface Evidence { id: string; kind: string; title: string; file?: string; start_line?: number; end_line?: number; source_hash?: string; memory_id?: string; revision?: number; excerpt: string; observed_at: string }
interface Step { number: number; tool: string; duration_ms: number; result: { success: boolean; output?: string; error?: string; evidence?: Evidence[] } }
interface ModelStep { number: number; duration_ms: number; status: string }
interface Result { answer?: string; steps?: Step[]; evidence?: Evidence[]; model_calls?: number; model_steps?: ModelStep[]; tool_calls?: number; stop_reason?: string; model_id?: string }

const detailClass = 'rounded-panel border border-border-soft bg-bg-panel';
const summaryClass = 'cursor-pointer rounded-control px-3 py-2 text-label font-medium';
const modelStatus: Record<string, string> = localizeLabels({ completed: '完成', timeout: '超时', cancelled: '已取消', failed: '失败' });

export function AgentResultView({ result, events = [], showAnswer = true, showSteps = true, workspaceId }: { result: unknown; events?: RunEvent[]; showAnswer?: boolean; showSteps?: boolean; workspaceId?: string }) {
  const data = (result ?? {}) as Result;
  const steps = data.steps ?? events.filter(e => e.phase === 'tool_completed').map(e => e.data as Step).filter(s => s?.result);
  const evidence = data.evidence ?? steps.flatMap(s => s.result.evidence ?? []);
  const modelSteps = data.model_steps ?? events.filter(e => e.phase === 'agent_model_completed').map(e => e.data as ModelStep).filter(s => s?.number);
  return <div className="mt-3 flex min-w-0 flex-col gap-3 text-label text-text-2" data-testid="agent-evidence">
    {showAnswer && data.answer && <div>
      <h4 className="font-semibold text-text-1">{tr("模型结论")}</h4>
      <p className="mt-2 whitespace-pre-wrap text-answer text-text-1">{data.answer}</p>
    </div>}
    <p>{tr("已执行")} {data.tool_calls ?? steps.length} {tr("次工具调用")}{data.model_calls != null ? (" " + tr("· {0} 次模型调用", data.model_calls)) : ''}
      {data.model_id && <> · <code>{data.model_id}</code></>}
    </p>
    {modelSteps.length > 0 && <ul aria-label={tr("模型请求耗时")}>{modelSteps.map(step => (
      <li key={step.number}>{tr("第 {0} 次模型请求 ·", step.number)} <span className="font-mono">{(step.duration_ms / 1000).toFixed(1)} {tr("秒")}</span> · {modelStatus[step.status] ?? step.status}</li>
    ))}</ul>}
    {showSteps && steps.map(step => <details className="group rounded-control border border-border-hairline" key={step.number}>
      <summary className="ns-well flex min-h-9 cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 rounded-control px-3 py-1.5 [&::-webkit-details-marker]:hidden">
        <Wrench aria-hidden="true" className="size-3.5 shrink-0 text-text-3" /><code className="min-w-0 flex-1 wrap-anywhere">{step.tool}</code>
        <span className="inline-flex items-center gap-1.5"><StatusDot status={step.result.success ? 'ok' : 'err'} className="size-1.5" />{step.result.success ? tr("完成") : tr("失败")}</span>
        {Number.isFinite(step.duration_ms) && <span className="font-mono">{step.duration_ms} ms</span>}
        <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 group-open:rotate-180" />
      </summary>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap px-3 py-2 font-mono">{step.result.output || step.result.error || tr("结果见下方证据")}</pre>
    </details>)}
    <h4 className="font-semibold">{tr("工具采集的证据 ·")} {evidence.length} {tr("条")}</h4>
    {evidence.map(item => <details className={detailClass} key={item.id}>
      <summary className={summaryClass}>
        [{item.id}] {item.file ? <code>{item.file}{item.start_line ? `:${item.start_line}–${item.end_line}` : ''}</code> : item.title}
      </summary>
      <div className="grid min-w-0 gap-2 px-3 pb-3">
        <p>{item.kind} · <time dateTime={item.observed_at} className="font-mono">{item.observed_at}</time></p>
        {item.source_hash && <p className="break-all">SHA-256 <code>{item.source_hash}</code></p>}
        {item.memory_id && <p>{tr("记忆")} <code>{item.memory_id}</code> {tr("· 版本")} {item.revision}</p>}
        {workspaceId && item.file && item.start_line && item.end_line && (
          <SourceEvidenceButton workspaceId={workspaceId} label={tr("打开源码引用")}
            location={{ file: item.file, start_line: item.start_line, end_line: item.end_line, source_hash: item.source_hash }} />
        )}
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono">{item.excerpt}</pre>
      </div>
    </details>)}
    {!evidence.length && <p>{tr("尚无工具证据。")}</p>}
    {data.stop_reason && data.stop_reason !== 'completed' && <p>{tr("停止原因：")}{data.stop_reason}</p>}
  </div>;
}

interface ConversationScope {
  sessionId?: string;
  sourceProjectPath?: string;
  observing: boolean;
}

export function AgentTaskRecord({ runId, workspaceId, expanded = false, showAnswer = false, conversation, onAnswer }: {
  runId: string;
  workspaceId: string;
  expanded?: boolean;
  showAnswer?: boolean;
  conversation?: ConversationScope;
  onAnswer?: (answer: string, citations?: ContextCitation[]) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(expanded);
  const [nearby, setNearby] = useState(false);
  const [controlError, setControlError] = useState('');
  const [stopping, setStopping] = useState(false);
  const delivered = useRef<string>();
  const projectPath = useWorkspaceStore(state => state.activeId === workspaceId
    ? state.workspaces.find(item => item.id === workspaceId)?.project_path
    : undefined);
  const mayLoadInline = Boolean(conversation?.sessionId && projectPath !== undefined
    && (conversation.sourceProjectPath === undefined || conversation.sourceProjectPath === projectPath));
  const observing = conversation?.observing === true;
  const canLoad = open || (mayLoadInline && nearby && !observing);
  const observation = useRunRecord(workspaceId, runId, canLoad);

  useEffect(() => {
    const element = host.current;
    if (!mayLoadInline || nearby || !element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setNearby(true);
    }, { rootMargin: '240px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [mayLoadInline, nearby]);

  const run = observation.data?.run;
  const current = run?.kind === 'agent' && run.id === runId && run.workspace_id === workspaceId ? run : undefined;
  const error = controlError || (run && !current ? tr("读取到的任务与当前记录不匹配。")
    : observation.error ? tr("任务观察已断开，后台任务未被取消。 {0}", errMessage(observation.error)) : '');
  const completedAnswer = current?.status === 'completed' ? (current.result as {answer?: unknown} | null)?.answer : undefined;
  useEffect(() => {
    if (!current || !onAnswer || observing || delivered.current === current.id ||
      (current.session_id && conversation?.sessionId !== current.session_id) ||
      typeof completedAnswer !== 'string' || !completedAnswer) return;
    delivered.current = current.id;
    onAnswer(completedAnswer, current.collaboration?.citations);
  }, [current, completedAnswer, conversation?.sessionId, observing, onAnswer]);
  const sourcePath = current?.project?.path ?? conversation?.sourceProjectPath;
  const actionInOrigin = current && mayLoadInline && conversation?.sessionId === current.session_id
    && sourcePath !== undefined && sourcePath === projectPath;
  const active = Boolean(current && isRunActive(current));
  const pathMatches = projectPath !== undefined && (sourcePath === undefined || sourcePath === projectPath);
  const liveEvidenceWorkspace = pathMatches ? workspaceId : undefined;
  const runEvents = observation.data?.events ?? [];

  async function stop() {
    if (!current || stopping || useWorkspaceStore.getState().activeId !== workspaceId) return;
    setStopping(true);
    setControlError('');
    try {
      await api.cancelWorkspaceRun(current.id);
      await observation.refetch();
    } catch (problem) { setControlError(errMessage(problem)); }
    finally { setStopping(false); }
  }

  return <div ref={host} className="mt-3 flex min-w-0 flex-col gap-3">
    {current?.engine_version !== 2 && actionInOrigin && <AgentActions key={runId} workspaceId={workspaceId} projectPath={sourcePath} runId={runId} taskActive={active || observing} />}
    {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-label text-signal">{error}
      <Button variant="outline" size="sm" disabled={observation.isFetching} onClick={() => {
        setControlError(''); setOpen(true); void observation.refetch();
      }}>{observation.error ? tr("重连任务") : tr("重新读取")}</Button>
    </div>}
    {current?.collaboration ? <div className="min-w-0">
      {current.error && <p role="alert" className="text-label text-signal wrap-anywhere">{current.error}</p>}
      <AgentDeliveryPanel run={current} events={runEvents} showAnswer={showAnswer} />
      <Link className="text-label text-text-2 underline underline-offset-4" to={taskRecordPath(runId)}>{tr("打开任务并调整执行")}</Link>
    </div> : <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className={detailClass}>
      <summary className={summaryClass}>{tr("执行记录")}{current ? ` · ${RUN_STATUS_LABEL[current.status]}` : ''}</summary>
      {open && <div className="px-3 pb-3 text-ui text-text-2">
        {!current && !error && <p role="status">{tr("正在读取已保存的任务…")}</p>}
        {current && <>
          <p role="status">{runEvents[runEvents.length - 1]?.message || RUN_STATUS_LABEL[current.status]}</p>
          {current.engine_version !== 2 && active && !observing && pathMatches && <Button variant="outline" size="sm" className="mt-2"
            disabled={stopping} onClick={() => void stop()}>{tr("取消任务")}</Button>}
          {current.error && <p role="alert" className="mt-2 text-signal">{current.error}</p>}
          {current.engine_version === 2 ? <><Link className="text-sm underline" to={taskRecordPath(runId)}>{tr("打开任务并调整执行")}</Link><AgentDeliveryPanel run={current} events={runEvents} showAnswer={showAnswer} />{!current.collaboration_mode && runEvents.length > 0 && <AgentRunTimeline events={runEvents} />}</> : <AgentResultView result={current.result} events={runEvents} showAnswer={showAnswer} workspaceId={liveEvidenceWorkspace} />}
          {current.engine_version !== 2 && !conversation && <AgentActions key={runId} workspaceId={workspaceId} projectPath={sourcePath} runId={runId} taskActive={active} />}
        </>}
      </div>}
    </details>}
  </div>;
}
