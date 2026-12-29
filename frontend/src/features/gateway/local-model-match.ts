import { tr } from '../../lib/language.ts';
import type { DiscoveredModel, LocalEngine, ModelConfig } from '@/lib/api';

export type ModelTarget = Pick<ModelConfig, 'provider' | 'base_url' | 'model_name'>;

function localUrl(raw: string) {
  try {
    const url = new URL(raw);
    const local = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
    if (local && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) return url;
  } catch { /* The configuration can still be edited from model management. */ }
}

export function isLocalModel(model: ModelTarget) {
  const url = localUrl(model.base_url);
  return Boolean(url && model.model_name.trim() && !/\/(?:chat\/completions|generateContent|messages)\/?$/.test(url.pathname));
}

function loopbackEndpoint(raw: string, provider: string) {
  const url = localUrl(raw);
  if (!url) return '';
  const host = url.protocol === 'http:' && url.hostname === 'localhost' ? '127.0.0.1' : url.hostname;
  let path = url.pathname.replace(/\/+$/, '');
  if (provider === 'ollama' && path === '/v1') path = '';
  return url.protocol + '//' + host + (url.port ? ':' + url.port : '') + path;
}

export function modelNameKey(provider: string, name: string) {
  const tag = name.slice(name.lastIndexOf('/') + 1);
  return provider === 'ollama' && tag && !tag.includes(':') ? name + ':latest' : name;
}

export function modelConnectionKey(model: ModelTarget) {
  return JSON.stringify([model.provider, loopbackEndpoint(model.base_url, model.provider) || model.base_url, modelNameKey(model.provider, model.model_name)]);
}

export function localEngineForModel(engines: LocalEngine[], model?: Pick<ModelConfig, 'base_url' | 'provider'>) {
  if (!model) return undefined;
  const endpoint = loopbackEndpoint(model.base_url, model.provider);
  return endpoint ? engines.find(engine => engine.provider === model.provider && loopbackEndpoint(engine.base_url, engine.provider) === endpoint) : undefined;
}

export interface LocalModelChoice {
  key: string;
  name: string;
  target: ModelTarget;
  config?: ModelConfig;
  engine?: LocalEngine;
  model?: DiscoveredModel;
}

export function localEngineName(engine: LocalEngine) {
  return engine.name.replace(/（llama\.cpp）$/, '');
}

export function localModelChoices(configs: ModelConfig[], engines: LocalEngine[], preferredId?: string) {
  const choices = new Map<string, LocalModelChoice>();
  const rank = (model: ModelConfig) => (model.enabled === false ? 0 : 4) + (model.id === preferredId ? 2 : 0) + (model.is_default ? 1 : 0);
  for (const config of configs) {
    if (!isLocalModel(config)) continue;
    const key = modelConnectionKey(config);
    const prior = choices.get(key)?.config;
    if (prior && rank(prior) >= rank(config)) continue;
    const engine = localEngineForModel(engines, config);
    if (engine?.id === 'custom_llama' && !engine.models.some(item => item.id === config.model_name)) continue;
    const name = (config.name || config.model_name).replace(/（llama\.cpp）$/, '');
    choices.set(key, { key, name, target: config, config, engine });
  }
  for (const engine of engines) {
    for (const model of engine.models) {
      const target = { provider: engine.provider, base_url: engine.base_url, model_name: model.id };
      const key = modelConnectionKey(target);
      const config = choices.get(key)?.config;
      const name = ((engine.id === 'custom_llama' && model.name) || config?.name || model.name || model.id).replace(/（llama\.cpp）$/, '');
      choices.set(key, { key, name, target, config, engine, model });
    }
  }
  const counts = new Map<string, number>();
  for (const { name } of choices.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...choices.values()].map(choice => (counts.get(choice.name) ?? 0) > 1 ? {
    ...choice, name: [choice.name, choice.target.model_name, localUrl(choice.target.base_url)?.host || choice.target.base_url].join(' · '),
  } : choice);
}

export function chatModelChoices(models: ModelConfig[], engines: LocalEngine[], preferredId?: string) {
  const choices = localModelChoices(models, engines, preferredId);
  const effectiveModel = models.find(model => model.id === preferredId);
  const candidates = effectiveModel ? [effectiveModel, ...models] : models;
  // Runtime discovery is endpoint-based. Model selection is by stable connection
  // ID, including aliases that share one endpoint but have different settings.
  const seen = new Set(choices.map(choice => choice.config?.id));
  const endpoints = new Map(choices.map(choice => [choice.key, choice]));
  for (const config of candidates) {
    if (seen.has(config.id)) continue;
    const endpoint = modelConnectionKey(config);
    const match = endpoints.get(endpoint);
    // Keep one picker entry per managed engine/weight. An explicit binding is
    // still selected by localModelChoices' preferred-ID ranking above.
    if (isLocalModel(config) && (!match || match.engine)) continue;
    const key = match ? JSON.stringify(['connection', config.id]) : endpoint;
    const item = { ...match, key, name: config.name || config.model_name, config, target: config };
    seen.add(config.id);
    if (!match) endpoints.set(endpoint, item);
    choices.push(item);
  }
  const counts = new Map<string, number>();
  for (const { name } of choices) counts.set(name, (counts.get(name) ?? 0) + 1);
  return choices.map(choice => choice.config && (counts.get(choice.name) ?? 0) > 1
    ? { ...choice, name: choice.name + ' · ' + choice.config.id } : choice);
}

const managedGguf = new Set(['bonsai', 'deepseek_local', 'custom_llama']);

export function portableConflict(engines: LocalEngine[], engine?: LocalEngine) {
  if (!engine || !managedGguf.has(engine.id)) return undefined;
  return engines.find(item => item.id !== engine.id && managedGguf.has(item.id) &&
    (item.state === 'online' || item.state === 'starting' || item.code === 'PORT_IN_USE'));
}

export function modelIsOnline(choice?: LocalModelChoice) {
  return choice?.engine?.state === 'online' && (choice.engine.id !== 'custom_llama' || choice.model?.loaded === true && !choice.model.needs_restart && choice.engine.managed);
}

export function needsModelSetup(choice: LocalModelChoice) {
  return !choice.config || Boolean(choice.engine && (!modelIsOnline(choice) || !choice.model));
}

export function modelChoiceStatus(choice: LocalModelChoice) {
  if (choice.config?.enabled === false) return tr("已停用");
  if (choice.model?.needs_restart) return tr("需重启");
  switch (choice.engine?.state) {
    case 'starting': return tr("启动中");
    case 'stopped': return tr("未启动");
    case 'missing': return tr("未找到引擎");
    case 'unavailable': return tr("暂不可用");
    case 'online': return choice.engine.id === 'custom_llama' && !modelIsOnline(choice) ? tr("未启动") : choice.model?.loaded ? tr("已加载") : choice.model ? tr("可加载") : tr("待验证");
    default: return tr("已配置");
  }
}
