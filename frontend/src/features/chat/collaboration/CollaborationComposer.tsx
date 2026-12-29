import { language, tr } from '../../../lib/language.ts';
import { useState, type ReactNode } from 'react';
import { ChevronDown, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { errMessage, type ModelConfig } from '@/lib/api';
import type { Material } from '@/lib/collaboration';
import { chatCapabilityBlocker, imageInputBlocker } from '@/lib/model-capabilities';
import { AgentGrantPrompt, type useAgentWorkspaceGrant } from '../agent-workspace-grant';
import {
  canExecute, destinationName, localDestination, materialLabel, modeLabel, pickRole, roleLabel,
  updateMode, type Draft, type ModeChoice, type Plan, type PlanScope, type RoleProfile,
} from './plan';
import { readPresets, writePreset } from './presets';
import './collaboration.css';

export function ConnectionOptions({ models, selected, localOnly, execute }: {
  models: ModelConfig[]; selected: string; localOnly: boolean; execute: boolean;
}) {
  return <>
    {!models.some(model => model.id === selected) && <option value={selected} disabled>
      {selected ? (tr("连接不可用 ·") + " ") + selected : tr("选择连接")}
    </option>}
    {models.map(model => {
      const reason = chatCapabilityBlocker(model, false) || (localOnly && !localDestination(model) ? tr("限本机") :
        execute && !canExecute(model) ? tr("未确认工具能力") : '');
      return <option key={model.id} value={model.id} disabled={!!reason}>
        {destinationName(model)}{reason && ' · ' + reason}
      </option>;
    })}
  </>;
}

function Presets({ workspaceId, draft, load }: {
  workspaceId: string; draft: Draft; load: (team: Draft) => void;
}) {
  const [message, setMessage] = useState('');
  const [name, setName] = useState('');
  const [presets, setPresets] = useState(() => {
    try { return readPresets(workspaceId); }
    catch { return []; }
  });
  function refresh() {
    try { setPresets(readPresets(workspaceId)); setMessage(''); }
    catch (error) { setMessage(errMessage(error)); }
  }
  function change(key: string, next?: Draft) {
    try {
      setPresets(writePreset(workspaceId, key, next));
      setMessage(next ? tr("已保存在当前工作区。") : tr("已移除组合。"));
      setName('');
    } catch (error) { setMessage((tr("保存失败 ·") + " ") + errMessage(error)); }
  }
  return <details className="ns-team-presets" onToggle={e => { if (e.currentTarget.open) refresh(); }}>
    <summary className="cursor-pointer font-medium">{tr("常用组合")}{presets.length ? ' · ' + presets.length : ''}</summary>
    <div className="flex flex-wrap items-center gap-2 py-1.5">
      {presets.map(preset => <span key={preset.name} className="inline-flex max-w-full items-center rounded-control border border-border-soft">
        <Button type="button" size="sm" variant="ghost" className="min-w-0" onClick={() => {
          load(preset.team);
          setName(preset.name);
          setMessage(tr("已载入，请核对接收方与本轮资料。"));
        }}><span className="truncate">{preset.name}</span></Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={(tr("移除组合") + " ") + preset.name}
          onClick={() => change(preset.name)}><X aria-hidden="true" /></Button>
      </span>)}
      <input aria-label={tr("组合名称")} value={name} placeholder={tr("为组合命名")} maxLength={40} onChange={e => setName(e.target.value)} />
      <Button size="sm" variant="outline" type="button" disabled={!name.trim()} onClick={() => change(name.trim(), draft)}>
        {presets.some(p => p.name === name.trim()) ? tr("更新组合") : tr("保存组合")}
      </Button>
    </div>
    <p className="text-text-3">{tr("只保存连接、分工与偏好。项目、前文及外发许可在使用时选择。")}</p>
    {message && <p role="status">{message}</p>}
  </details>;
}

function Toggle({ children, checked, disabled, onChange }: {
  checked: boolean; children: ReactNode; disabled?: boolean; onChange: (value: boolean) => void;
}) {
  return <label className="inline-flex min-w-0 items-start gap-1.5">
    <input type="checkbox" checked={checked} disabled={disabled} className="mt-0.5 shrink-0 accent-brand" onChange={e => onChange(e.target.checked)} />
    <span>{children}</span>
  </label>;
}

function toggleMaterial(values: Material[] = [], material: Material, add: boolean) {
  return add ? [...new Set([...values, material])] : values.filter(item => item !== material);
}

interface Props {
  scope: PlanScope;
  plan: Plan;
  draft: Draft;
  grant: ReturnType<typeof useAgentWorkspaceGrant>;
  update: (next: Draft) => void;
  close: () => void;
  review: boolean;
  onReview: (next: boolean) => void;
  problem: string;
  disabled: boolean;
  writingOnly?: boolean;
  requireLocal?: boolean;
}

export function CollaborationComposer({ scope, plan, draft, grant, update, close, review, onReview, problem, disabled, writingOnly, requireLocal }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const { mode, suggestion, roles, selected, included } = plan;
  const { models, controller } = scope;
  const labels = roleLabel[mode];
  const hasThird = roles.length === 3;
  const code = mode === 'code';
  const limits = code ? (tr("最多") + " ") + (grant.longTask ? 96 : 48) + (" " + tr("次模型调用 · 1 轮返工")) : (tr("预计") + " ") + roles.length + (" " + tr("次模型调用 · 无工具"));
  const summary = modeLabel[mode] + ' · ' + roles.length + (" " + tr("个角色 ·") + " ") + limits;
  const chooseMode = (choice: ModeChoice) => {
    if (choice === 'code' && draft.mode !== 'code') onReview(true);
    update(updateMode(draft, choice, models));
  };
  function changeRole(index: number, patch: Partial<RoleProfile>) {
    update({ ...draft, roles: draft.roles.map((role, i) => i === index ? { ...role, ...patch } : role),
      ...(patch.modelId !== undefined ? { allowSameModel: false, consent: undefined } : {}) });
  }
  const expanded = !collapsed || !!problem;
  return <section className="ns-team" aria-label={tr("协作分工")} data-testid="collaboration-config">
    <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <button type="button" className="inline-flex min-w-0 items-center gap-1 rounded-control font-medium text-text-1"
        aria-expanded={expanded} disabled={!!problem} onClick={() => setCollapsed(!collapsed)}>
        <ChevronDown aria-hidden="true" className={expanded ? 'size-3.5' : 'size-3.5 -rotate-90'} />
        {expanded ? tr("本轮协作") : summary}
      </button>
      {expanded && <>
        <select aria-label={tr("协作模式")} value={draft.mode} disabled={disabled || writingOnly} onChange={e => chooseMode(e.target.value as ModeChoice)}>
          {Object.entries(modeLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <span className="text-text-3">{draft.mode === 'auto' && modeLabel[mode] + ' · '}{limits}</span>
      </>}
      <Button type="button" size="icon-sm" variant="ghost" className="ml-auto size-6" disabled={disabled} aria-label={tr("关闭协作")} onClick={close}>
        <X aria-hidden="true" />
      </Button>
    </header>
    {expanded && <fieldset disabled={disabled} className="min-w-0 space-y-2">
      {draft.mode === 'auto' && (suggestion.simple || suggestion.code) && <p className="text-text-2">
        {suggestion.simple ? <>{tr("这个问题通常用单模型即可。")}<button type="button" className="underline underline-offset-4" onClick={close}>{tr("切回普通对话")}</button></>
          : <>{tr("先进行只读分析。若要修改项目和运行测试，")}<button type="button" className="underline underline-offset-4"
            onClick={() => chooseMode('code')}>{tr("切换到编程")}</button>{tr("。")}</>}
      </p>}
      <div className="ns-team-roles">
        {roles.map((role, i) => {
          const model = selected[i];
          const profile = draft.roles[i];
          const title = labels[i];
          const executor = code && i === 1;
          const visible = role.materials.map(m => m === 'images' ?
            imageInputBlocker(model) ? tr("图片描述") : tr("原图") : materialLabel[m]);
          return <div key={i} className="ns-team-role">
            <div className="ns-team-role-main">
              <span className="font-medium text-text-1">{title}</span>
              {i === 0 ? <span className="truncate" title={(tr("当前会话 ·") + " ") + destinationName(controller)}>
                {controller?.name || controller?.model_name || tr("未连接")} · {localDestination(controller) ? tr("本机") : tr("外部 API")} {tr("· 当前会话")}
              </span> : <select value={role.model_id} title={destinationName(model)} aria-label={title + (language() === 'en' ? ' connection' : '连接')}
                onChange={event => changeRole(i, { modelId: event.target.value })}>
                <ConnectionOptions models={models} selected={role.model_id} localOnly={draft.localOnly} execute={executor} />
              </select>}
              <span className="ns-team-scope"><span className="ns-team-route">{!model ? tr("未选择") : localDestination(model) ? tr("本机") : tr("外部 API")} · </span>{executor ? tr("可用工具") : tr("只读")} {tr("· 目标")}{visible.length ? tr('、') + visible.join(tr('、')) : ''}
                {i === 0 || (mode === 'writing' && i === 2) ? tr("、上游成果") : ''}{role.optional ? (" " + tr("· 可选")) : ''}</span>
            </div>
            <details className="ns-team-preferences">
              <summary className="cursor-pointer rounded-control text-text-2" aria-label={tr("调整") + title}>{tr("调整")}</summary>
              <div className="ns-team-role-edit">
                <p className="col-span-full wrap-anywhere text-text-3">{destinationName(model)}</p>
                <label>{tr("职责")}<input aria-label={title + tr("职责")} value={profile.duty ?? role.duty}
                  onChange={event => changeRole(i, { duty: event.target.value })} /></label>
                <label>{tr("偏好")}<input aria-label={title + tr("偏好")} placeholder={tr("例如，优先列出未确认的内容")} value={profile.preference ?? ''}
                  onChange={event => changeRole(i, { preference: event.target.value })} /></label>
                {i > 0 && !code && !!included.length && <div className="col-span-full flex flex-wrap gap-3">
                  {included.map(material => <Toggle key={material}
                    checked={role.materials.includes(material)}
                    disabled={mode === 'writing' && i === 2 && roles[1].materials.includes(material)}
                    onChange={checked => changeRole(i, { omit: toggleMaterial(profile.omit, material, !checked) })}>
                    {materialLabel[material]}
                  </Toggle>)}
                </div>}
                {i === 2 && !code && <Toggle checked={!!role.optional} onChange={optional => changeRole(i, { optional })}>{tr("允许此角色失败后继续，标注未复核")}</Toggle>}
                {i === 0 && <p className="col-span-full text-text-3">{tr("主控接收所有已选资料与上游成果。使用对话模型选择器切换会话主控。")}</p>}
                {code && <p className="col-span-full text-text-3">{tr("执行和审查共用所选资料与草稿版本。仅执行者能使用项目工具。")}</p>}
              </div>
            </details>
          </div>;
        })}
      </div>
      {controller && controller.id !== roles[0]?.model_id && <Button type="button" variant="outline" size="sm"
        onClick={() => changeRole(0, { modelId: controller.id })}>{tr("更新为当前会话主控")}</Button>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <button type="button" className="inline-flex items-center gap-1 rounded-control font-medium text-text-1 hover:underline"
          onClick={() => update({ ...draft, roles: hasThird ? draft.roles.slice(0, 2) :
            [...draft.roles, pickRole(models, roles.map(r => r.model_id), draft.localOnly)], allowSameModel: false, consent: undefined })}>
          {hasThird ? <X aria-hidden="true" className="size-3.5" /> : <Plus aria-hidden="true" className="size-3.5" />}
          {hasThird ? tr("移除{0}", labels[2]) : tr("添加{0}", labels[2])}
        </button>
        <Toggle checked={draft.localOnly} disabled={requireLocal} onChange={localOnly => update({ ...draft, localOnly, consent: undefined })}>{tr("仅本机")}</Toggle>
        {!writingOnly && (['history', 'index', 'memory'] as const).map(m => {
          if (!(m === 'history' ? scope.history : m === 'index' ? scope.indexId : scope.projectBinding)) return null;
          return <Toggle key={m} checked={!!draft.extras?.includes(m)} onChange={checked =>
            update({ ...draft, extras: toggleMaterial(draft.extras, m, checked), consent: undefined })}>{materialLabel[m]}</Toggle>;
        })}
        {code && <Toggle checked={review} onChange={onReview}>{tr("写入前由我审阅")}</Toggle>}
      </div>
      {included.includes('history') && <details>
        <summary className="cursor-pointer">{tr("预览本轮引用的前文")}</summary>
        <pre className="mt-1 max-h-36 overflow-auto whitespace-pre-wrap wrap-anywhere">{scope.history}</pre>
      </details>}
      {code && <>
        <p className="text-text-3">{hasThird ? tr("审查者先核对资料，再审查执行者的草稿。") : tr("主控负责审查执行者的草稿。")}{' '}
          {!review ? tr("通过审查后可自动写入项目。") : ''}</p>
        <AgentGrantPrompt grant={grant} />
      </>}
      {plan.sameModel ? <Toggle checked={!!draft.allowSameModel} onChange={allowSameModel => update({ ...draft, allowSameModel })}>
        {tr("确认同一连接分角色，每个步骤单独调用")}
      </Toggle> : <p className="text-text-3">{tr("连接不同也可能使用同一个底层模型。")} {mode === 'research' && tr("仅核对提供的资料，不联网检索。")}</p>}
      {plan.remote && !draft.localOnly && <Toggle checked={plan.approved} onChange={checked => update({ ...draft, consent: checked ? plan.consentKey : undefined })}>
        {tr("允许本轮所列外部 API 接收对应资料及其衍生内容，可能产生费用")}
      </Toggle>}
      {!writingOnly && <Presets workspaceId={scope.workspaceId} draft={draft} load={team => { onReview(true); update(team); }} />}
      {problem && <p role="status" className="text-signal">{problem}
        {code && <button type="button" className="ml-2 underline underline-offset-4" onClick={() => chooseMode('research')}>{tr("改用只读研究")}</button>}
        {grant.grantFailed && <button type="button" className="ml-2 underline" onClick={() => void grant.retry()}>{tr("重新检查服务")}</button>}
      </p>}
    </fieldset>}
  </section>;
}
