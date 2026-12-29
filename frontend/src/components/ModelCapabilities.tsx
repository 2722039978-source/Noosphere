import { tr, localizeLabels } from '../lib/language.ts';
import { Badge } from '@/components/ui/badge';
import type { ModelConfig } from '@/lib/api';
import { capabilityFor, capabilityLabel, modelFeature, type CapabilityKey } from '@/lib/model-capabilities';

const capabilities: [CapabilityKey, string][] = localizeLabels([
  ['chat', '对话'],
  ['agent_tools', 'Agent 工具'],
  ['native_evaluation', '原生测评'],
]);

const features = localizeLabels([
  ['vision', '视觉输入'],
  ['tools', '模型工具调用'],
  ['streaming', '流式响应'],
  ['reasoning', '推理输出'],
  ['structured_output', '结构化输出'],
] as const);

export function ModelCapabilities({ model, compact = false }: { model: ModelConfig; compact?: boolean }) {
  return (
    <section className="ns-model-capabilities grid min-w-0 gap-3" aria-label={(tr("模型能力") + " ") + (model.name || model.model_name)}>
      <div className="ns-model-capability-badges flex flex-wrap gap-2">
        {capabilities.map(([key]) => {
          const item = capabilityFor(model, key);
          return (
            <Badge key={key} variant={item?.available ? 'ok' : 'outline'} data-capability={key}
              data-available={item?.available ? 'yes' : 'no'}
              title={item?.reason || tr("未取得服务端能力说明，不能据此判断支持范围。")}>
              {capabilityLabel(key, item)}
            </Badge>
          );
        })}
      </div>
      {!compact && (
        <details className="text-label text-text-2">
          <summary className="w-fit cursor-pointer rounded-control py-1 font-medium">{tr("能力范围与不可用原因")}</summary>
          <dl className="mt-2 divide-y divide-border-soft">
            {capabilities.map(([key, label]) => (
              <CapabilityRow key={key} label={label}
                description={capabilityFor(model, key)?.reason || tr("未取得服务端能力说明，请刷新连接信息或检查后端版本。")} />
            ))}
            {features.map(([key, label]) => {
              const feature = modelFeature(model, key);
              const status = feature.supported == null ? tr("未知") : feature.supported ? tr("支持") : tr("不支持");
              return <CapabilityRow key={key} label={label} description={status + ' · ' + feature.source} />;
            })}
          </dl>
          <p className="mt-3">{tr("能力说明表示本应用已接入的协议范围。连接是否在线、模型是否正确响应或调用工具，需要实际验证；原生测评还需发现身份、注册版本并检查执行环境。")}</p>
        </details>
      )}
    </section>
  );
}

function CapabilityRow({ label, description }: { label: string; description: string }) {
  return (
    <div className="grid gap-1 py-2 sm:grid-cols-[80px_minmax(0,1fr)] sm:gap-2">
      <dt className="font-medium">{label}</dt>
      <dd className="wrap-anywhere text-text-3">{description}</dd>
    </div>
  );
}
