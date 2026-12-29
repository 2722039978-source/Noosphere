import { tr, localizeLabels } from '../../lib/language.ts';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useBackend } from '@/hooks/useBackend';
import { api, errMessage, type ModelConfig, type ModelDiagnostic } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ProtocolFields } from './ProtocolFields';
import { ConnectionDiagnostics } from './ConnectionDiagnostics';
import './model-connection.css';

const providers = localizeLabels([
  { id: 'deepseek', name: 'DeepSeek', url: 'https://api.deepseek.com/v1' },
  { id: 'openai', name: 'OpenAI', url: 'https://api.openai.com/v1' },
  { id: 'claude', name: 'Anthropic / Claude', url: 'https://api.anthropic.com/v1' },
  { id: 'gemini', name: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta' },
  { id: 'openai_compatible', name: 'OpenAI 兼容', url: '' },
  { id: 'ollama', name: 'Ollama', url: 'http://127.0.0.1:11434' },
  { id: 'openvino', name: 'OpenVINO', url: '' },
]);

export function ModelForm({ onSaved, onCancel, initial }: {
  onSaved: (model: ModelConfig) => void | Promise<void>;
  onCancel?: () => void;
  initial?: ModelConfig;
}) {
  const { addModel, loadModels } = useBackend();
  const [form, setForm] = useState<ModelConfig>(() => initial ? { ...initial, api_key: '' } : {
    id: `model-${crypto.randomUUID()}`, name: '', provider: 'openai_compatible',
    base_url: '', model_name: '', enabled: true, api_key: '', deployment: '',
  });
  const [makeDefault, setMakeDefault] = useState(Boolean(initial?.is_default));
  const [working, setWorking] = useState('');
  const [result, setResult] = useState<ModelDiagnostic>();
  const [error, setError] = useState('');
  const inFlight = useRef(false);
  const listId = useId();
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [advancedOpen, setAdvancedOpen] = useState(() => !providers.find(p => p.id === form.provider)?.url);
  const update = (patch: Partial<ModelConfig>) => {
    setForm(previous => {
      const changedTarget = (['provider', 'model_name', 'base_url'] as const).some(key => patch[key] !== undefined && patch[key] !== previous[key]);
      const reset = changedTarget ? { protocol_options: {}, supports_temperature: null, reset_temperature_support: true,
        temperature: undefined, max_tokens: 0, max_tokens_field: '', tool_transport: '', metadata: undefined, context_length: undefined } : {};
      return { ...previous, ...reset, ...patch };
    });
    if (patch.provider !== undefined || patch.base_url !== undefined || patch.api_key !== undefined ||
        patch.protocol_options !== undefined || patch.supports_temperature !== undefined || patch.max_tokens_field !== undefined || patch.tool_transport !== undefined || patch.model_name !== undefined && result?.inference !== 'skipped') {
      setResult(undefined);
    }
    setError('');
  };
  const choice = providers.find(provider => provider.id === form.provider);
  const draft = (): ModelConfig => ({ ...form, capabilities: undefined, credential: undefined, is_default: Boolean(initial?.is_default), id: form.id.trim(), name: form.name.trim() || form.model_name.trim(), base_url: form.base_url.trim(), model_name: form.model_name.trim() });

  async function run(infer: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setWorking(infer ? tr("正在验证真实推理…") : tr("正在扫描模型…"));
    setError(''); setResult(undefined);
    const model = draft();
    try {
      const checked = await api.probeModel(model, infer);
      if (!mounted.current) return;
      setResult(checked);
      if (!infer || checked.inference !== 'succeeded' || checked.status !== 'ok') return;
      await addModel({ ...model });
      if (!mounted.current) return;
      if (model.enabled !== false && makeDefault && !initial?.is_default) {
        await api.selectModel({ scope: 'global', workspace_id: useWorkspaceStore.getState().activeId, session_id: '', model_id: model.id });
        if (!mounted.current) return;
        await loadModels();
      }
      if (mounted.current) await onSaved(model);
    } catch (problem) { if (mounted.current) setError(errMessage(problem)); }
    finally { inFlight.current = false; if (mounted.current) setWorking(''); }
  }
  function submit(event: FormEvent) { event.preventDefault(); void run(true); }
  return <form onSubmit={submit} aria-label={initial ? tr("编辑模型接入") : tr("新增模型接入")} className="grid min-w-0 gap-4">
    <fieldset disabled={!!working} className="grid min-w-0 gap-3">
      <label className="ns-model-field">{tr("服务商")}<select className="ns-model-select" value={form.provider} onChange={event => {
        const provider = providers.find(item => item.id === event.target.value);
        if (provider && !provider.url) setAdvancedOpen(true);
        if (provider) update({ provider: provider.id, base_url: provider.url, model_name: '', api_key: '', protocol_options: {}, supports_temperature: null, reset_temperature_support: true, max_tokens_field: '', tool_transport: '' });
      }}>{!choice && <option value={form.provider}>{form.provider}</option>}{providers.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}</select></label>
      {!['ollama', 'openvino'].includes(form.provider) && <label className="ns-model-field">{tr("API 密钥")}<Input type="password" autoComplete="off" value={form.api_key ?? ''} placeholder={initial ? tr("留空保留已保存的密钥") : tr("按需填写")} onChange={event => update({ api_key: event.target.value })} /></label>}
      {initial?.credential && !form.api_key && <p role="status" className="text-label text-text-2">{initial.credential.reason}</p>}
      <label className="ns-model-field">{tr("接口地址")}
        <Input type="url" className="font-mono" value={form.base_url} placeholder="https://api.example.com/v1"
          onChange={event => update({ base_url: event.target.value })} />
      </label>
      <div className="flex flex-wrap items-end gap-2">
        <label className="ns-model-field min-w-0 flex-[1_1_12rem]">{tr("模型 ID")}<Input required className="font-mono" value={form.model_name} placeholder={tr("输入 ID，或扫描后选择")} list="ns-provider-models" onChange={event => update({ model_name: event.target.value })} /><datalist id="ns-provider-models">{result?.models?.map(model => <option key={model.id} value={model.id}>{model.name}</option>)}</datalist></label>
        <Button type="button" variant="outline" disabled={!form.base_url.trim()} onClick={() => void run(false)}>{tr("扫描模型")}</Button>
      </div>
      {result?.models && result.models.length > 0 && <label className="ns-model-field">{tr("发现的模型")}<select className="ns-model-select" value={result.models.some(model => model.id === form.model_name) ? form.model_name : ''} onChange={event => update({ model_name: event.target.value })}><option value="">{tr("请选择")}</option>{result.models.map(model => <option key={model.id} value={model.id}>{model.id}</option>)}</select></label>}
      <details className="ns-model-details" open={!choice?.url || undefined}>
        <summary>{tr("高级连接参数")}</summary>
        <div className="grid min-w-0 gap-3 px-3 pb-3">
          <label className="ns-model-field">{tr("显示名称")}<Input value={form.name} placeholder={tr("默认使用模型 ID")} onChange={event => update({ name: event.target.value })} /></label>
          <div className="grid gap-2 sm:grid-cols-2"><label className="ns-model-field">{tr("厂商")}<Input value={form.vendor ?? ''} placeholder={tr("可选")} onChange={event => update({ vendor: event.target.value })} /></label><label className="ns-model-field">{tr("模型系列")}<Input value={form.model_family ?? ''} placeholder={tr("可选")} onChange={event => update({ model_family: event.target.value })} /></label></div>
          <ProtocolFields model={form} update={update} />
          {initial?.enabled === false && <label className="flex items-center gap-2 text-label text-text-2"><input type="checkbox" checked={form.enabled !== false} onChange={event => update({ enabled: event.target.checked })} />{tr("启用此模型")}</label>}
          <label className="flex items-center gap-2 text-label text-text-2"><input type="checkbox" className="accent-primary" checked={makeDefault} disabled={Boolean(initial?.is_default)} onChange={event => setMakeDefault(event.target.checked)} />{tr("设为全局默认")}</label>
        </div>
      </details>
    </fieldset>
    {result && <ConnectionDiagnostics result={result} />}
    {error && <p role="alert" className="wrap-anywhere text-label text-signal">{error}</p>}
    {working && <p role="status" className="text-label text-text-2">{working}</p>}
    <div className="flex flex-wrap justify-end gap-2">
      {onCancel && <Button type="button" variant="ghost" disabled={!!working} onClick={onCancel}>{tr("取消")}</Button>}
      <Button type="submit" disabled={!!working || !form.base_url.trim() || !form.model_name.trim()}>{initial ? tr("验证并保存") : tr("连接模型")}</Button>
    </div>
  </form>;
}
