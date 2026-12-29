import { tr, localizeLabels } from './language.ts';
import type { Capability, ModelConfig } from './api';

export type CapabilityKey = 'chat' | 'agent_tools' | 'native_evaluation';
const names = localizeLabels({ chat: '对话', agent_tools: 'Agent 工具', native_evaluation: '原生测评' });
/** Never derive protocol support from vendor labels, endpoint names or branding. */
export function capabilityFor(model: Pick<ModelConfig, 'capabilities'> | undefined, key: CapabilityKey): Capability | null {
  const caps = model?.capabilities;
  if (!caps || caps.schema_version !== 1 || caps.source !== 'gateway-adapter-policy-v1') return null;
  const item = caps[key];
  if (!item || typeof item.supported !== 'boolean' || typeof item.available !== 'boolean' || !item.code || !item.reason || !['not_checked', 'requires_discovery', 'not_applicable'].includes(item.verification) || item.available && !item.supported) return null;
  return item;
}
export function capabilityLabel(key: CapabilityKey, item: Capability | null): string {
  if (!item) return tr("{0}能力未知", names[key]);
  if (!item.supported) return tr("不支持{0}", names[key]);
  if (!item.available) return tr("{0}暂不可用", names[key]);
  if (key === 'native_evaluation' && item.verification === 'requires_discovery') return tr("原生测评待核验");
  return tr("支持{0}", names[key]);
}
export function agentCapability(model?: Pick<ModelConfig, 'capabilities'>) {
  const item = capabilityFor(model, 'agent_tools');
  // Older backends keep their existing server-checked path. The UI labels this
  // unknown; absence of a declaration never becomes a positive support claim.
  return { known: !!item, blocked: !!item && !item.available, reason: item?.reason || tr("尚未取得 Agent 能力说明，执行前仍由后端校验。可刷新连接信息。") };
}
export function selectedChatModel(models: ModelConfig[], modelID: string, workspaceDefault = '') {
  return modelID ? models.find(model => model.id === modelID)
    : workspaceDefault ? models.find(model => model.id === workspaceDefault)
    : models.find(model => model.is_default && model.enabled !== false) ?? models.find(model => model.enabled !== false);
}
/** Shared by the composer, welcome prompts and history regeneration, before history is changed. */
export function chatCapabilityBlocker(model: ModelConfig | undefined, agentMode: boolean): string {
  if (!model) return tr("所选模型连接不可用，请重新选择模型。");
  if (model.enabled === false) return tr("所选模型连接已停用。");
  const cap = capabilityFor(model, agentMode ? 'agent_tools' : 'chat');
  return cap && !cap.available ? cap.reason : '';
}

export function modelFeature(model: ModelConfig | undefined, key: 'vision' | 'tools' | 'reasoning' | 'streaming' | 'structured_output') {
  if (key === 'vision' && model?.metadata?.source === 'llama.cpp' && model.model_name.startsWith('gguf-') && model.metadata.features?.vision === 'unsupported') {
    return { supported: false, source: tr("运行中的 llama.cpp") };
  }
  const override = model?.protocol_options?.[key];
  if (override != null) return { supported: override, source: tr("连接配置") };
  const reported = key === 'vision' || key === 'tools' || key === 'reasoning' ? model?.metadata?.features?.[key] : undefined;
  if (reported != null) return { supported: reported === 'supported', source: tr("服务端声明") };
  if (key === 'vision' && model?.provider === 'deepseek' &&
      ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'].includes(model.model_name.trim().toLowerCase())) {
    return { supported: true, source: tr("DeepSeek 模型能力") };
  }
  return { supported: undefined, source: tr("尚无声明") };
}

export function imageInputBlocker(model: ModelConfig | undefined, _agentMode?: boolean) {
  if (!model || !['openai', 'openai_compatible', 'ollama', 'deepseek', 'claude', 'anthropic', 'gemini', 'google'].includes(model.provider)) return tr("当前网关协议尚未接入图像输入，请更换模型或移除图像。");
  if (modelFeature(model, 'vision').supported !== true) return tr("当前模型尚未确认支持图像，请更换模型、检查视觉配置或移除图像。");
  return '';
}
