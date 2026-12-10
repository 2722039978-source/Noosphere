import { useMemo, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { RunEvent, WorkspaceRun } from '@/lib/api';
import { isRunActive } from '@/lib/task-client';
import { runTimelineSteps, type RunTimelineStep } from './run-timeline-steps';

function TimelineSection({ title, children }: { title: string; children: ReactNode }) {
  return <section className="relative grid gap-2 before:absolute before:top-2 before:-left-5 before:size-2 before:-translate-x-1/2 before:rounded-dot before:border before:border-border-strong before:bg-bg-app">
    <h2 className="text-ui font-semibold">{title}</h2>
    {children}
  </section>;
}

function StepWhen({ value }: { value?: string }) {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return <time dateTime={value} className="shrink-0 font-mono text-meta text-text-3">
    {new Date(timestamp).toLocaleTimeString([], { hour12: false })}
  </time>;
}

function StepSummary({ step }: { step: RunTimelineStep }) {
  return <>
    <span className="min-w-0 flex-1 truncate text-ui" title={step.label}>{step.label}</span>
    {step.status && <span className={step.status === '失败' ? 'shrink-0 text-label text-signal' : 'shrink-0 text-label text-text-2'}>{step.status}</span>}
    {step.duration !== undefined && <span className="hidden shrink-0 font-mono text-meta text-text-3 sm:inline">{step.duration} ms</span>}
    <StepWhen value={step.time} />
  </>;
}

function StepRow({ step }: { step: RunTimelineStep }) {
  const [open, setOpen] = useState(false);
  if (step.payload == null) return <p className="flex min-h-8 items-center gap-2 px-2"><StepSummary step={step} /></p>;
  return <details className="group/step" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 rounded-control px-2 hover:bg-secondary">
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 stroke-[1.5] text-text-3 group-open/step:rotate-90" />
      <StepSummary step={step} />
    </summary>
    {open && <pre className="mx-2 mb-2 max-h-60 overflow-auto rounded-panel border border-border-soft bg-bg-panel p-3 font-mono text-label text-text-2 whitespace-pre-wrap wrap-anywhere">
      {typeof step.payload === 'string' ? step.payload : JSON.stringify(step.payload, null, 2)}
    </pre>}
  </details>;
}

export function RunTimeline({ run, events, goal, approvals, progressAction, result }: {
  run: WorkspaceRun;
  events: readonly RunEvent[];
  goal: string;
  approvals?: ReactNode;
  progressAction?: ReactNode;
  result: ReactNode;
}) {
  const active = isRunActive(run);
  const steps = useMemo(() => runTimelineSteps(events, run.result, active), [events, run.result, active]);
  return <section aria-label="任务时间线" className="ml-1 grid gap-6 border-l border-border-soft pl-5">
    <TimelineSection title="目标">
      {goal ? <p className="text-answer whitespace-pre-wrap wrap-anywhere">{goal}</p> : <p className="text-ui text-text-3">这条任务未保存目标。</p>}
    </TimelineSection>
    <TimelineSection title="步骤">
      {steps.length ? <ol aria-label="执行步骤" className="divide-y divide-border-subtle">
        {steps.map(step => <li key={step.key}><StepRow step={step} /></li>)}
      </ol> : <p className="text-ui text-text-3">{active ? '等待执行步骤。' : '这条任务未保存执行步骤。'}</p>}
      {progressAction}
    </TimelineSection>
    {approvals}
    <TimelineSection title="结果">{result}</TimelineSection>
  </section>;
}
