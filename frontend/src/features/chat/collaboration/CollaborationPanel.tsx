import { tr, localizeLabels } from '../../../lib/language.ts';
import { useState } from 'react';
import { ChevronDown, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { CitationChip } from '@/components/workbench/CitationChip';
import { useBackend } from '@/hooks/useBackend';
import type { AgentControl, WorkspaceRun } from '@/lib/api';
import type { CollaborationRecord, CollaborationStep } from '@/lib/collaboration';
import { chatCapabilityBlocker } from '@/lib/model-capabilities';
import { RUN_STATUS_LABEL } from '@/lib/task-client';
import { citationLabel, messageCitationIndex } from '../message-citations';
import { useOpenMessageCitation } from '../MessageEvidence';
import { ConnectionOptions } from './CollaborationComposer';
import { canExecute, destinationName, localDestination, materialLabel, modeLabel, roleLabel } from './plan';
import { WritingPanel } from './WritingPanel';

type Control = (action: AgentControl['action'], value?: string, expected?: string) => Promise<void>;
const stepNames: Record<string, string> = localizeLabels({
  analysis: '提取证据', counter: '核对反例', draft: '起草', edit: '审校', final: '定稿',
  research: '核对资料', execute: '修改与验证', review: '发布前审查', summary: '汇总',
});
const stateNames = localizeLabels({ completed: '完成', running: '进行中', stale: '版本已过期', failed: '失败', unknown: '结果待核查' });
const seconds = (value?: number) => (Math.max(0, value ?? 0) / 1000).toFixed(1) + (" " + tr("秒"));
const count = (value?: number) => value ? value.toLocaleString() : tr("未知");
function stepTitle(record: CollaborationRecord, step: CollaborationStep) {
  const name = record.mode === 'research' && step.id === 'final' ? tr("交叉核对与汇总") : stepNames[step.id] || step.id;
  return (roleLabel[record.mode]?.[step.role] ?? (tr("角色") + " ") + (step.role + 1)) + ' · ' + name;
}

function Reassign({ record, control, busy }: { record: CollaborationRecord; control: Control; busy: boolean }) {
  const { models, loadModels } = useBackend();
  const [index, setIndex] = useState(0);
  const [choice, setChoice] = useState('');
  const [consent, setConsent] = useState('');
  const role = record.roles[index];
  if (!role) return null;
  const modelID = choice || role.model_id;
  const next = models.find(m => m.id === modelID);
  const external = next && !localDestination(next);
  const same = record.roles.some((r, i) => i !== index && r.model_id === modelID);
  const executor = record.mode === 'code' && index === 1;
  const identity = JSON.stringify([index, next?.id, next?.model_name, next?.provider, next?.base_url, next?.capabilities?.fingerprint, role.materials, same]);
  const reason = chatCapabilityBlocker(next, false) || (executor && !canExecute(next) ? tr("执行者需要工具能力。") :
    record.local_only && external ? tr("本轮只允许本机连接。") : '');
  const approved = consent === identity;
  return <details className="mt-2 text-label text-text-2">
    <summary className="cursor-pointer font-medium text-text-1">{tr("重新选择或确认连接")}</summary>
    <div className="mt-2 grid min-w-0 gap-2">
      <div className="flex flex-wrap gap-2">
        <select aria-label={tr("需重新选择的角色")} className="ns-team-field" value={index} onChange={e => {
          setIndex(Number(e.target.value)); setChoice(''); setConsent('');
        }}>
          {record.roles.map((item, n) => <option key={n} value={n}>{roleLabel[record.mode]?.[n]} · {item.model}</option>)}
        </select>
        <select aria-label={tr("新的角色连接")} className="ns-team-field flex-1" disabled={index === 0} value={modelID}
          onChange={e => { setChoice(e.target.value); setConsent(''); }}>
          <ConnectionOptions models={models} selected={modelID} localOnly={record.local_only} execute={executor} />
        </select>
        <Button size="sm" variant="outline" onClick={() => void loadModels()}>{tr("刷新连接")}</Button>
      </div>
      {!index && <p>{tr("主控绑定原会话，只能重新确认原连接。要更换主控，请另起一轮。")}</p>}
      <p className="wrap-anywhere">{destinationName(next)} · {executor ? tr("项目工具") : tr("只读")} {tr("· 目标")}
        {role.materials?.map(m => tr('、') + materialLabel[m])}{tr("及相关上游结果")}</p>
      {reason ? <p role="alert" className="text-signal">{reason}</p> :
        <label className="inline-flex items-start gap-2">
          <input type="checkbox" checked={approved} onChange={e => setConsent(e.target.checked ? identity : '')} />
          <span>{tr("确认{0}{1}接收这些资料。受影响的步骤和下游结果需重新生成。", same ? tr("同一连接分角色，") : '', external ? tr("外部 API") : tr("本机连接"))}</span>
        </label>}
      <Button type="button" variant="outline" size="sm" className="w-fit" disabled={!!reason || !approved || busy}
        onClick={() => void control('rebind', JSON.stringify({ index, model_id: modelID, expected_fingerprint: next?.capabilities?.fingerprint, allow_remote: !!external, same_model: same }))}>
        {tr("更新角色绑定")}
      </Button>
    </div>
  </details>;
}

function Evidence({ run, record, ids }: { run: WorkspaceRun; record: CollaborationRecord; ids?: string[] }) {
  const open = useOpenMessageCitation({ sourceProjectPath: run.project?.path, evidenceSnapshotOnly: record.history }, run.workspace_id);
  const known = messageCitationIndex(record.citations, run.workspace_id);
  const available = [...known.values()].filter(citation => !ids || ids.includes(citation.id));
  if (!available.length) return null;
  return <div className="flex flex-wrap items-center gap-1" aria-label={tr("协作证据")}>
    {available.map(c => <CitationChip key={c.id} label={'[' + c.id + '] ' + citationLabel(c)} title={c.file || c.title} onOpen={trigger => open(c, trigger)} />)}
  </div>;
}

function StepDetail({ step, run, record }: { step: CollaborationStep; run: WorkspaceRun; record: CollaborationRecord }) {
  const role = record.roles[step.role];
  const [expanded, setExpanded] = useState(false);
  return <details onToggle={event => setExpanded(event.currentTarget.open)} className="border-t border-border-hairline py-1">
    <summary className="cursor-pointer py-1 text-text-1 wrap-anywhere">
      {stepTitle(record, step)} · {step.model || role?.model || tr("模型未知")} · {stateNames[step.status] || step.status}
      {step.elapsed_ms > 0 && <span className="ml-2 text-text-3">{seconds(step.elapsed_ms)}</span>}
    </summary>
    {expanded && <div className="space-y-1.5 py-1 leading-5 wrap-anywhere">
      <p>{tr("连接")} {step.model_id || role?.model_id || tr("未知")} {tr("· 请求")} {step.model || tr("未知")} {tr("· 服务回报")} {step.reported_model || tr("未知")}</p>
      <p>{tr("第 {0} 次尝试 · HTTP 请求 {1} 次 · 输入版本", step.attempt || 1, count(step.attempts))} {step.input_version || tr("未知")}
        {step.version && <> {tr("· 产出版本")} {step.version}</>}</p>
      <p>{tr("用量")} {step.usage_known ? count(step.tokens) + (" " + tr("令牌")) : step.tokens ? (tr("部分已报告") + " ") + count(step.tokens) + (" " + tr("令牌")) : tr("未报告")}{step.estimated_tokens ? (" " + tr("· 估算") + " ") + count(step.estimated_tokens) + (" " + tr("令牌")) : ''}</p>
      {!!step.dependencies?.length && <p>{tr("上游版本")} {step.dependencies.join(tr('、'))}</p>}
      {step.error && <p className="text-signal">{step.error}</p>}
      {step.warning && <p className="text-warn">{step.warning}</p>}
      {step.content && <pre className="ns-well max-h-60 overflow-auto rounded-control p-2 font-sans whitespace-pre-wrap text-text-1 wrap-anywhere">
        {step.status !== 'completed' && (tr("未采用 · 仅供核对") + "\n")}{step.content}
      </pre>}
      {step.notes && <p className="whitespace-pre-wrap"><strong>{tr("取舍说明")}</strong>{'\n' + step.notes}</p>}
      {!!step.received?.length && <div>{tr("实际收到的资料")}<Evidence run={run} record={record} ids={step.received} /></div>}
      {!!step.evidence?.length && <div>{tr("回答引用的资料")}<Evidence run={run} record={record} ids={step.evidence} /></div>}
    </div>}
  </details>;
}

export function CollaborationPanel({ run, record, control, busy, controls }: {
  run: WorkspaceRun; record: CollaborationRecord; control: Control; busy: boolean; controls: boolean;
}) {
  const [processOpen, setProcessOpen] = useState(false);
  if (record.version !== 1 || !roleLabel[record.mode] || !Array.isArray(record.roles)) return <p role="alert">{tr("无法读取此版本的分工记录，请更新客户端。")}</p>;
  const roles = record.roles;
  const steps = record.steps ?? [];
  const same = roles.length !== new Set(roles.map(role => role.model_id)).size;
  const live = steps.filter(step => step.status === 'running');
  const stale = steps.filter(step => step.status === 'stale');
  const failed = steps.filter(step => step.status === 'failed' || step.status === 'unknown')
    .filter(step => !steps.some(s => s.id === step.id && s.attempt > step.attempt && s.status !== 'stale'));
  const retained = steps.filter(step => step.status === 'completed');
  const heading = modeLabel[record.mode] + (tr("协作 ·") + " ") + RUN_STATUS_LABEL[run.status];
  return <section aria-label={tr("协作记录")} className="ns-well min-w-0 space-y-2 rounded-control border border-border-seam p-3 text-label text-text-2">
    <div className="flex flex-wrap items-center gap-2">
      <Users className="size-4 shrink-0" aria-hidden="true" />
      <h3 className="font-medium text-text-1">{heading}</h3>
      <span>{same ? tr("同一连接分角色") : roles.length + (" " + tr("个角色"))}{record.local_only && (" " + tr("· 仅本机"))}</span>
      <span className="ml-auto">{tr("已记录")} {seconds(record.active_ms)} {tr("· 调用")} {record.model_calls ?? 0}/{record.max_model_calls || tr("未知")}</span>
    </div>
    {run.status === 'running' && live.map(step => <p role="status" key={step.id + ':' + step.attempt} className="wrap-anywhere">
      {stepTitle(record, step)} · {step.model || roles[step.role]?.model || tr("模型未知")} {tr("· 正在处理")}
    </p>)}
    {failed.map(step => <p role="status" className="text-signal wrap-anywhere" key={step.id + ':' + step.attempt}>
      {stepTitle(record, step)} · {step.status === 'unknown' ? tr("请求结果不明，重试可能重复计费") :
        roles[step.role]?.optional ? tr("可选复核未完成") : tr("未完成")}{step.error && ' · ' + step.error}
    </p>)}
    {(run.status === 'paused' || run.status === 'budget_exhausted') && <p>
      {retained.length ? tr("已保留") + retained.map(step => tr("「{0}」", stepTitle(record, step))).join(tr('、')) + tr('。') : tr("尚无完成的步骤。")}{' '}
      {stale.length > 0 && tr("已失效的旧版本数：{0}。", stale.length)} {tr("继续时将按当前版本处理未完成步骤。")}
    </p>}
    {record.history && <p>{tr("来自备份，仅保留记录与成果，不恢复原授权。")}</p>}
    <button type="button" aria-expanded={processOpen} onClick={() => setProcessOpen(!processOpen)}
      className="inline-flex min-h-6 items-center gap-1 rounded-control font-medium hover:text-text-1">
      <ChevronDown className={processOpen ? 'size-3.5' : 'size-3.5 -rotate-90'} aria-hidden="true" />
      {tr("分工、证据与取舍 ·")} {steps.length} {tr("条步骤记录")}
    </button>
    {processOpen && <div className="space-y-2">
      <p className="wrap-anywhere">{tr("分工版本")} {record.revision || 1} {tr("· HTTP 尝试")} {count(record.http_attempts)} {tr("次 · 已报告")} {count(record.tokens)} {tr("令牌")}
        {record.estimated_tokens > 0 && (" " + tr("· 估算") + " ") + count(record.estimated_tokens) + (" " + tr("令牌"))}
        {record.max_tokens > 0 && (" " + tr("· 预算上限") + " ") + count(record.max_tokens)}{tr("。未核定价格，费用以服务商账单为准。")}</p>
      <ul className="space-y-1.5">{roles.map((role, i) => <li key={i} className="wrap-anywhere">
        <strong className="font-medium text-text-1">{roleLabel[record.mode][i]} · {role.model}</strong> · {role.local ? tr("本机") : tr("外部 API")} · {role.provider} {tr("· 连接")} {role.model_id}
        <p>{role.duty}{role.preference && ' · ' + role.preference} · {record.mode === 'code' && i === 1 ? tr("项目工具") : tr("只读")} {tr("· 目标")}
          {role.materials?.map(material => tr('、') + (material === 'images' ? role.vision ? tr("原图") : tr("图片描述") : materialLabel[material]))}
          {(i === 0 || record.mode === 'writing' && i === 2) && tr("、上游成果")}</p>
      </li>)}</ul>
      <Evidence run={run} record={record} />
      <div>{steps.map((step, i) => <StepDetail key={step.id + ':' + step.attempt + ':' + i} run={run} record={record} step={step} />)}</div>
    </div>}
    {controls && !record.history && run.status === 'paused' && <Reassign key={record.revision} record={record} control={control} busy={busy} />}
    {record.mode === 'writing' && run.status === 'completed' && <WritingPanel key={run.id + ':' + record.revision} run={run} record={record} />}
  </section>;
}
