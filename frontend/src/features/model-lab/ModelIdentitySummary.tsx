import type { ModelConfig } from '@/lib/api';
import { resolveModelIdentity } from './model-identity';

export function ModelIdentitySummary({ model }: { model: ModelConfig }) {
  const identity = resolveModelIdentity(model);
  return <dl className="grid min-w-0 grid-cols-2 gap-3 wrap-anywhere text-label [&_dd]:mt-1 [&_dt]:text-text-3">
    <div><dt>厂商与系列</dt><dd>{identity.vendor} / {identity.family}</dd></div>
    <div><dt>协议与部署</dt><dd>{identity.label}</dd></div>
    <div><dt>推理服务模型 ID</dt><dd><code>{model.model_name}</code></dd></div>
    <div><dt>参数与量化</dt><dd>{model.metadata?.parameter_size || '未提供'} / {model.metadata?.quantization || (identity.deployment === 'api' ? '不适用' : '未提供')}</dd></div>
    <div><dt>部署上下文</dt><dd>{model.context_length ? <code>{model.context_length.toLocaleString()} tokens</code> : '未提供'}</dd></div>
    {model.metadata?.context_length && <div><dt>架构上下文上限</dt><dd><code>{model.metadata.context_length.toLocaleString()} tokens</code></dd></div>}
    {model.metadata?.source && <div><dt>身份信息来源</dt><dd>{model.metadata.source}</dd></div>}
  </dl>;
}
