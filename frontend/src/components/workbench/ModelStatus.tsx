import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { isLocalModel } from '@/features/gateway/local-model-match';
import type { ModelConfig } from '@/lib/api';
import { cn } from '@/lib/utils';

export type ModelReadiness = 'loading' | 'starting' | 'ready' | 'offline' | 'unknown';

export interface ModelTelemetry {
  tokensPerSecond?: number;
  vram?: { usedBytes: number; totalBytes: number };
}

const readinessLabels: Record<ModelReadiness, string> = {
  loading: '读取中',
  starting: '启动中',
  ready: '已就绪',
  offline: '不可用',
  unknown: '状态未确认',
};

export function ModelStatus({ model, readiness, telemetry, control }: {
  model?: ModelConfig;
  readiness?: ModelReadiness;
  telemetry?: ModelTelemetry;
  control?: ReactNode;
}) {
  const local = model ? isLocalModel(model) : false;
  const rate = telemetry?.tokensPerSecond;
  const validRate = typeof rate === 'number' && Number.isFinite(rate) && rate > 0;
  const vram = telemetry?.vram;
  const measuredVram = local && readiness === 'ready' && vram &&
    Number.isFinite(vram.usedBytes) && vram.usedBytes >= 0 &&
    Number.isFinite(vram.totalBytes) && vram.totalBytes > 0;
  const highVram = measuredVram && vram.usedBytes / vram.totalBytes > 0.9;
  const name = model?.name?.trim() || model?.model_name?.trim();

  return <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-text-3" aria-label="模型状态">
    {control ?? <span className="min-w-0 truncate font-medium text-text-1">{name || '未选择模型'}</span>}
    {model && <span>{local ? '本地' : 'API'}</span>}
    {readiness && (model || readiness === 'loading') && (
      <span className={readiness === 'offline' ? 'text-signal' : undefined}>
        {readinessLabels[readiness]}
      </span>
    )}
    {validRate && <span className="whitespace-nowrap font-mono">{rate.toFixed(1)} tok/s</span>}
    {measuredVram && (
      <Link to="/models/status" className={cn('whitespace-nowrap rounded-control font-mono underline underline-offset-4', highVram ? 'text-signal' : 'text-text-3')}
        aria-label={`显存 ${(vram.usedBytes / 1e9).toFixed(1)} / ${(vram.totalBytes / 1e9).toFixed(1)} GB，${highVram ? '使用率超过 90%，' : ''}查看运行状态`}>
        显存 {(vram.usedBytes / 1e9).toFixed(1)}/{(vram.totalBytes / 1e9).toFixed(1)} GB
      </Link>
    )}
  </div>;
}
