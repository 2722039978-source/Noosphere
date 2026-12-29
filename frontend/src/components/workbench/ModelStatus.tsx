import { tr, localizeLabels } from '../../lib/language.ts';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { isLocalModel, modelIsOnline, type LocalModelChoice } from '@/features/gateway/local-model-match';
import type { ModelConfig } from '@/lib/api';
import { chatCapabilityBlocker } from '@/lib/model-capabilities';
import { cn } from '@/lib/utils';
import { StatusDot } from '@/components/ui/status-dot';

export type ModelReadiness = 'loading' | 'starting' | 'ready' | 'offline' | 'unknown';

export interface ModelTelemetry {
  tokensPerSecond?: number;
  vram?: { usedBytes: number; totalBytes: number };
}

export const readinessLabels: Record<ModelReadiness, string> = localizeLabels({
  loading: '读取中',
  starting: '启动中',
  ready: '已就绪',
  offline: '不可用',
  unknown: '状态未确认',
});

export function chatModelReadiness({ model, choice, modelsReady, scanning, starting, health }: {
  model?: ModelConfig;
  choice?: LocalModelChoice;
  modelsReady: boolean;
  scanning: boolean;
  starting?: boolean;
  health: string;
}): ModelReadiness {
  if (health === 'offline' || health === 'error' || model && chatCapabilityBlocker(model, false)) return 'offline';
  if (!modelsReady) return 'loading';
  if (starting || choice?.engine?.state === 'starting') return 'starting';
  if (!model || !isLocalModel(model)) return 'unknown';
  if (choice?.engine) return modelIsOnline(choice) ? 'ready' : 'offline';
  return scanning ? 'loading' : 'unknown';
}

export function ModelStatus({ model, readiness, telemetry, control, className, showVram = true }: {
  model?: ModelConfig;
  readiness?: ModelReadiness;
  telemetry?: ModelTelemetry;
  control?: ReactNode;
  className?: string;
  showVram?: boolean;
}) {
  const local = model ? isLocalModel(model) : false;
  const rate = telemetry?.tokensPerSecond;
  const validRate = typeof rate === 'number' && Number.isFinite(rate) && rate > 0;
  const vram = telemetry?.vram;
  const measuredVram = local && readiness === 'ready' && vram &&
    Number.isFinite(vram.usedBytes) && vram.usedBytes >= 0 &&
    Number.isFinite(vram.totalBytes) && vram.totalBytes > 0 && vram.usedBytes <= vram.totalBytes;
  const highVram = measuredVram && vram.usedBytes / vram.totalBytes > 0.9;
  const name = model?.name?.trim() || model?.model_name?.trim();

  return <div className={cn('flex min-w-0 flex-wrap items-center justify-end gap-x-2 gap-y-1 text-meta text-text-3', className)} aria-label={tr("模型状态")}>
    {control ?? <span className="min-w-0 truncate font-medium text-text-1">{name || tr("未选择模型")}</span>}
    {model && <span>{local ? tr("本地") : 'API'}</span>}
    {readiness && (model || readiness === 'loading') && (
      <span className={cn('inline-flex shrink-0 items-center gap-1.5', readiness === 'offline' && 'text-signal')}>
        <StatusDot status={readiness === 'ready' ? 'ok' : readiness === 'offline' ? 'err' : readiness === 'starting' ? 'warn' : 'idle'} className="size-1.5" />
        {readinessLabels[readiness]}
      </span>
    )}
    {validRate && <span className="whitespace-nowrap font-mono">{rate.toFixed(1)} tok/s</span>}
    {showVram && measuredVram && (
      <Link to="/models/status" className={cn('whitespace-nowrap rounded-control font-mono underline underline-offset-4', highVram ? 'text-signal' : 'text-text-3')}
        aria-label={tr("显存 {0} / {1} GB，{2}查看运行状态", (vram.usedBytes / 1e9).toFixed(1), (vram.totalBytes / 1e9).toFixed(1), highVram ? tr('使用率超过 90%，') : '')}>
        {tr("显存")} {(vram.usedBytes / 1e9).toFixed(1)}/{(vram.totalBytes / 1e9).toFixed(1)} GB
      </Link>
    )}
    {showVram && local && readiness === 'ready' && !measuredVram && <Link to="/models/status" className="shrink-0 rounded-control text-text-3 underline underline-offset-4">{tr("显存未采样")}</Link>}
  </div>;
}
