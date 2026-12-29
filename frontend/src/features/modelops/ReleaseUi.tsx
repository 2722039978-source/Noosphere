import { tr } from '../../lib/language.ts';
import { useId, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { asModelEngineeringError } from '@/lib/model-engineering-client';
import { cn } from '@/lib/utils';

export const releaseField = 'grid min-w-0 gap-1 text-label text-text-2';
export const releaseControl = 'w-full min-w-0 rounded-control border border-border-strong bg-bg-input px-3 py-2 text-ui text-text-1';
export const releaseActions = 'flex flex-wrap items-center gap-2';
export const releaseLink = 'inline-flex rounded-control font-medium text-text-1 underline underline-offset-4';
export const releaseDetail = 'min-w-0 rounded-control border-t border-border-soft pt-2 text-label text-text-2';
export const releaseSummary = 'w-fit max-w-full cursor-pointer break-words rounded-control py-1 font-medium text-text-1';

export function ReleaseSection({ title, label, actions, children, className }: {
  title: string;
  label?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return <section aria-label={label} aria-labelledby={label ? undefined : id} className={cn('ns-card grid min-w-0 gap-3 rounded-panel border border-border-seam p-4', className)}>
    <header className="flex flex-wrap items-start justify-between gap-2">
      <h2 id={id} className="text-view font-semibold">{title}</h2>
      {actions}
    </header>
    {children}
  </section>;
}

export function ReleaseEvidence({ value, title = tr("查看原始证据") }: { value: unknown; title?: string }) {
  return <details className={releaseDetail}>
    <summary className={releaseSummary}>{title}</summary>
    <pre tabIndex={0} aria-label={title} className="ns-well mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-control border border-border-seam p-3 font-mono text-meta">
      {JSON.stringify(value, null, 2)}
    </pre>
  </details>;
}

export function ReleaseError({ error, onRetry }: { error?: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const problem = asModelEngineeringError(error);
  return <div role="alert" className="grid min-w-0 justify-items-start gap-1 rounded-panel border border-signal/30 bg-signal-tint p-3 text-label text-signal-tint-ink">
    <strong className="font-medium">{problem.code ? <code>{problem.code}</code> : tr("连接或操作失败")}</strong>
    <p className="break-words">{problem.message}</p>
    {problem.details?.current_revision !== undefined && <p>{tr("当前服务端版本")} <code>{problem.details.current_revision}</code>{tr("，请刷新后重新决定。")}</p>}
    {typeof problem.details?.validation === 'string' && <p className="break-words">{tr("校验原因")} {problem.details.validation}</p>}
    {problem.details?.gates?.map((gate, index) => <p key={index} className="break-words"><code>{gate.id}</code> · {gate.status} · {gate.reason}</p>)}
    {onRetry && <Button type="button" size="sm" variant="outline" onClick={onRetry}>{tr("重试同一请求")}</Button>}
  </div>;
}
