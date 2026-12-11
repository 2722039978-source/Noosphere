import { useMemo, useState, type ReactNode } from 'react';
import { ChevronRight, Flag, ListTree, PackageCheck, ShieldCheck, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import type { RunEvent, WorkspaceRun } from '@/lib/api';
import { isRunActive, RUN_STATUS_LABEL } from '@/lib/task-client';
import { cn } from '@/lib/utils';
import { runTimelineSteps, type RunTimelineStep } from './run-timeline-steps';

function runTone(status: WorkspaceRun['status']) {
  if (status === 'completed') return 'info';
  if (status === 'failed' || status === 'interrupted' || status === 'waiting_approval') return 'err';
  if (isRunActive({ status })) return 'warn';
  return 'outline';
}

const nodeTones = {
  info: 'border-optics bg-optics text-surface-card',
  err: 'border-signal-light bg-signal-tint text-signal',
  warn: 'border-amber bg-amber-tint text-amber-ink',
  outline: 'border-border-strong bg-surface-well text-text-2',
};

export function RunStatus({ status, label }: { status: WorkspaceRun['status']; label?: string }) {
  return <Badge variant={runTone(status)} className="rounded-pill">
    <span className="size-1.5 rounded-dot bg-current" aria-hidden="true" />
    {label ?? RUN_STATUS_LABEL[status] ?? status}
  </Badge>;
}

function TimelineSection({ title, icon: Icon, tone = 'outline', children }: {
  title: string; icon: LucideIcon; tone?: ReturnType<typeof runTone>; children: ReactNode;
}) {
  return <section className="ns-card relative grid min-w-0 gap-3 rounded-panel border border-border-seam p-3 sm:p-4">
    <span aria-hidden="true" className={cn('absolute top-3 -left-6 grid size-6 -translate-x-1/2 place-items-center rounded-pill border sm:-left-8', nodeTones[tone])}>
      <Icon className="size-3.5 stroke-[1.6]" />
    </span>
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
    <span className="min-w-0 flex-[1_1_10rem] wrap-anywhere text-ui">{step.label}</span>
    <span className="ml-auto flex flex-wrap items-center justify-end gap-2">
      {step.status && <Badge className="rounded-pill" variant={step.status === '失败' ? 'err'
        : step.status === '运行中' ? 'warn' : step.status === '已完成' ? 'info' : 'outline'}>{step.status}</Badge>}
      {step.duration !== undefined && <span className="shrink-0 font-mono text-meta text-text-3">{step.duration} ms</span>}
      <StepWhen value={step.time} />
    </span>
  </>;
}

function StepRow({ step }: { step: RunTimelineStep }) {
  const [open, setOpen] = useState(false);
  if (step.payload == null) return <p className="flex min-h-9 flex-wrap items-center gap-2 px-2 py-1.5">
    <span className="mx-1.5 size-1 shrink-0 rounded-dot bg-text-3" aria-hidden="true" /><StepSummary step={step} />
  </p>;
  return <details className="group/step open:bg-surface-shell" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="flex min-h-9 cursor-pointer list-none flex-wrap items-center gap-2 rounded-control px-2 py-1.5 hover:bg-secondary">
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 stroke-[1.5] text-text-3 group-open/step:rotate-90" />
      <StepSummary step={step} />
    </summary>
    {open && <pre className="ns-well mx-2 mb-2 max-h-60 overflow-auto rounded-control border border-border-seam p-3 font-mono text-label text-text-2 whitespace-pre-wrap wrap-anywhere">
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
  return <section aria-label="任务时间线" className="ml-3 grid gap-5 border-l border-border-strong pl-6 sm:pl-8">
    <TimelineSection title="目标" icon={Flag} tone="info">
      {goal ? <p className="text-answer whitespace-pre-wrap wrap-anywhere">{goal}</p> : <p className="text-ui text-text-3">这条任务未保存目标。</p>}
    </TimelineSection>
    <TimelineSection title="步骤" icon={ListTree} tone={runTone(run.status)}>
      {steps.length ? <ol aria-label="执行步骤" className="ns-well min-w-0 divide-y divide-border-soft rounded-control border border-border-seam">
        {steps.map(step => <li key={step.key}><StepRow step={step} /></li>)}
      </ol> : <p className="text-ui text-text-3">{active ? '等待执行步骤。' : '这条任务未保存执行步骤。'}</p>}
      {progressAction}
    </TimelineSection>
    {approvals && <TimelineSection title="执行控制" icon={ShieldCheck} tone={run.status === 'waiting_approval' ? 'err' : 'outline'}>{approvals}</TimelineSection>}
    <TimelineSection title="结果" icon={PackageCheck} tone={active ? 'outline' : runTone(run.status)}>{result}</TimelineSection>
  </section>;
}
