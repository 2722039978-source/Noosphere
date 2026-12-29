import { tr } from '../../lib/language.ts';
import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { ModelSpacePage } from '@/components/workbench/ModelSpacePage';
import { asModelEngineeringError } from '@/lib/model-engineering-client';
import { Button } from '@/components/ui/button';
import './model-engineering.css';

export function LabShell({ title, subtitle, experimentNav, actions, children }: {
  title: string; subtitle?: string; experimentNav?: boolean; actions?: ReactNode; children: ReactNode;
}) {
  return <ModelSpacePage title={title} description={subtitle} actions={actions}>
    {experimentNav && <nav aria-label={tr("实验与数据集")} className="flex gap-2 border-b border-border-soft pb-2">
      <Button asChild variant="ghost" size="sm" className="aria-[current=page]:bg-secondary aria-[current=page]:underline">
        <NavLink end to={NOTEBOOK_ROUTES.experiments}>{tr("实验")}</NavLink>
      </Button>
      <Button asChild variant="ghost" size="sm" className="aria-[current=page]:bg-secondary aria-[current=page]:underline">
        <NavLink end to={NOTEBOOK_ROUTES.datasets}>{tr("数据集")}</NavLink>
      </Button>
    </nav>}
    <div className="ns-model-engineering min-w-0 space-y-6">{children}</div>
  </ModelSpacePage>;
}
export function LabError({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  if (!error) return null;
  const e = asModelEngineeringError(error);
  return <div role="alert" className="ns-lab-error"><strong>{e.code || tr("连接或操作失败")}</strong><p>{e.message}</p>
    {e.details?.current_revision !== undefined && <p>{tr("当前服务端版本：")}{e.details.current_revision}{tr("，请刷新后重新决定。")}</p>}
    {typeof e.details?.validation === 'string' && <p>{tr("校验原因：")}{e.details.validation}</p>}
    {e.details?.gates?.map((g, i) => <p key={i}>{g.id} · {g.status} · {g.reason}</p>)}
    {onRetry && <Button size="sm" variant="outline" onClick={onRetry}>{tr("重试同一请求")}</Button>}</div>;
}
export function JsonView({ value, title = tr("查看原始证据") }: { value: unknown; title?: string }) {
  return <details className="ns-lab-details"><summary>{title}</summary><pre>{JSON.stringify(value, null, 2)}</pre></details>;
}
