import { tr } from '../../lib/language.ts';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { modelEngineering, waitForModelEngineeringRun, asModelEngineeringError } from '@/lib/model-engineering-client';
import type { DecisionPreview, Evaluation, ModelEngineeringRequest, ModelEngineeringResponses, Release, ReleaseCommand, ReleaseEvent } from '@/lib/model-engineering-types';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { ModelSpacePage } from '@/components/workbench/ModelSpacePage';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/ui/feedback';
import { ReleaseError, ReleaseEvidence, ReleaseSection, releaseActions, releaseControl, releaseDetail, releaseField, releaseLink, releaseSummary } from './ReleaseUi';
import { ComparisonTable } from '../model-lab/ComparisonTable';
import { evidenceLabel, readComparison } from '../model-lab/presentation';
import { StageTimeline } from './StageTimeline';
import { GateEvidencePanel } from './GateEvidencePanel';
import { allocation, commandsFor, COMMAND_LABEL, previewMatches, readSimulation, releaseStateLabel } from './presentation';

type Preview={command:ReleaseCommand;value:DecisionPreview};
export function ReleaseDetailPage(){
 const {id=''}=useParams(),workspace=useWorkspaceStore(s=>s.activeId);
 const [release,setRelease]=useState<Release|null>(null),[events,setEvents]=useState<ReleaseEvent[]>([]),[,setAfter]=useState(0),[more,setMore]=useState(false);
 const [report,setReport]=useState<ModelEngineeringResponses['get_report']|null>(null),[evaluation,setEvaluation]=useState<Evaluation|null>(null);
 const [error,setError]=useState<unknown>(),[readError,setReadError]=useState<unknown>(),[busy,setBusy]=useState(false),[command,setCommand]=useState<ReleaseCommand>('start_offline'),[preview,setPreview]=useState<Preview|null>(null),[failed,setFailed]=useState<ModelEngineeringRequest|null>(null),[job,setJob]=useState('');
 const auditCursor=useRef(0);
 const epoch=useRef(0),locked=useRef(false),refreshRef=useRef<()=>Promise<Release|null>>(async()=>null);
 useEffect(()=>{const e=++epoch.current;let disposed=false,inFlight:Promise<Release|null>|null=null;let timer:ReturnType<typeof setTimeout>|undefined;setRelease(null);setEvents([]);setReport(null);setEvaluation(null);setError(undefined);setReadError(undefined);setFailed(null);setPreview(null);setJob('');setBusy(false);locked.current=false;auditCursor.current=0;
 const read=()=>{if(disposed)return Promise.resolve(null);if(inFlight)return inFlight;
 inFlight=Promise.all([modelEngineering({operation:'get_release',workspace_id:workspace,id}),modelEngineering({operation:'release_events',workspace_id:workspace,id,after:auditCursor.current,limit:50})]).then(([r,v])=>{if(!disposed&&epoch.current===e){setRelease(r);setReadError(undefined);setPreview(old=>old?.value.revision===r.revision?old:null);setCommand(old=>commandsFor(r).includes(old)?old:commandsFor(r)[0]||'rollback');setEvents(old=>[...new Map([...old,...v.events].map(event=>[event.sequence,event])).values()].sort((a,b)=>a.sequence-b.sequence));auditCursor.current=Math.max(auditCursor.current,v.next_after);setAfter(auditCursor.current);setMore(v.events.length===50);}return r;}).catch(err=>{if(!disposed)setReadError(err);return null;}).finally(()=>{inFlight=null;});return inFlight;};
 refreshRef.current=read;
 const poll=async()=>{const r=await read();if(!disposed&&(!r||!r.closed_at))timer=setTimeout(()=>void poll(),4000);};void poll();return()=>{disposed=true;epoch.current++;clearTimeout(timer);};},[workspace,id]);
 useEffect(()=>{let disposed=false;setReport(null);setEvaluation(null);if(!release?.report_id)return;modelEngineering({operation:'get_report',workspace_id:workspace,id:release.report_id}).then(async r=>{if(disposed)return;setReport(r);const v=await modelEngineering({operation:'get_evaluation',workspace_id:workspace,id:r.report.evaluation_id});if(!disposed)setEvaluation(v.evaluation);}).catch(err=>{if(!disposed)setReadError(err);});return()=>{disposed=true;};},[workspace,id,release?.report_id]);
 useEffect(()=>{if(!job)return;const controller=new AbortController(),e=epoch.current;void waitForModelEngineeringRun(job,{signal:controller.signal,intervalMs:1000}).catch(err=>{if(!controller.signal.aborted&&epoch.current===e)setReadError(err);}).finally(()=>{if(!controller.signal.aborted&&epoch.current===e)void refreshRef.current();});return()=>controller.abort();},[job,workspace,id]);
 const inspect=async()=>{if(!release||locked.current)return;locked.current=true;setBusy(true);setError(undefined);setFailed(null);setPreview(null);const e=epoch.current,selected=command;try{const value=await modelEngineering({operation:'preview_release',workspace_id:workspace,id,command:selected});if(epoch.current===e)setPreview({command:selected,value});}catch(err){if(epoch.current===e)setError(err);}finally{if(epoch.current===e){locked.current=false;setBusy(false);}}};
 const mutate=async(request:ModelEngineeringRequest)=>{if(locked.current)return;locked.current=true;setBusy(true);setError(undefined);setFailed(null);const e=epoch.current;try{const r=await modelEngineering(request);if(epoch.current!==e)return;setPreview(null);if(request.operation==='simulate_release'&&'run_id'in r)setJob(r.run_id);await refreshRef.current();}catch(err){if(epoch.current===e){setError(err);if(asModelEngineeringError(err).code!=='REVISION_CONFLICT')setFailed(request);setPreview(null);await refreshRef.current();}}finally{if(epoch.current===e){locked.current=false;setBusy(false);}}};
 const sim=readSimulation(release?.simulation),counts=release?allocation(release,sim):null,comparison=readComparison(report?.report.analysis);
 const choices=release?commandsFor(release):[];
 return <ModelSpacePage title={tr("模拟发布")} actions={
  <>
    <Link className={releaseLink} to={NOTEBOOK_ROUTES.releases}>{tr("返回发布记录")}</Link>
    <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void refreshRef.current()}>{tr("刷新发布状态")}</Button>
  </>
 }>
  <ReleaseError error={readError} />
  <ReleaseError error={error} onRetry={failed ? () => void mutate(failed) : undefined} />
  {failed && <ReleaseEvidence value={failed} title={tr("核对待重试的请求与幂等键")} />}
  {!release ? <LoadingState className="py-8" label={tr("正在读取发布状态…")} /> : <>
    <ReleaseSection title={tr("发布状态")} actions={<Badge variant="outline">{releaseStateLabel(release.state)}</Badge>}>
      <dl className="grid gap-1 break-all text-label text-text-2 sm:grid-cols-2">
        <div><dt className="inline mr-2">{tr("工作流")}</dt><dd className="inline font-mono">{release.workflow_id}</dd></div>
        <div><dt className="inline mr-2">{tr("发布 ID")}</dt><dd className="inline font-mono">{release.id}</dd></div>
        <div className="sm:col-span-2"><dt className="inline mr-2">{tr("任务过滤")}</dt><dd className="inline font-mono">{release.filter_hash}</dd></div>
        <div><dt className="inline mr-2">{tr("版本与路由代次")}</dt><dd className="inline font-mono">{release.revision} / {release.route_epoch}</dd></div>
      </dl>
      <StageTimeline release={release} />
      <dl className="grid gap-3 rounded-panel border border-border-soft bg-bg-panel p-3 text-label text-text-2 sm:grid-cols-3">
        <div className="min-w-0">
          <dt>{tr("冻结的稳定版本")}</dt>
          <dd className="break-words text-ui font-medium text-text-1">{evaluation?.manifest.stable.model_name || release.stable_revision_id}</dd>
          <dd className="break-all font-mono text-meta">{release.stable_revision_id}</dd>
        </div>
        <div className="min-w-0">
          <dt>{tr("冻结的候选版本")}</dt>
          <dd className="break-words text-ui font-medium text-text-1">{evaluation?.manifest.candidate.model_name || release.candidate_revision_id}</dd>
          <dd className="break-all font-mono text-meta">{release.candidate_revision_id}</dd>
        </div>
        <div className="min-w-0">
          <dt>{tr("当前模拟服务版本")}</dt>
          <dd className="break-all font-mono text-ui font-medium text-text-1">{release.serving_revision_id || tr("未报告")}</dd>
          <dd>{tr("原稳定基线")} <code className="break-all">{release.previous_stable || tr("未报告")}</code></dd>
        </div>
      </dl>
      <p className="text-ui">{tr("目标候选比例")} <code>{release.target_bps / 100}%</code> {tr("· 模拟会话准入")} {release.admission_enabled ? tr("开启") : tr("已关闭")}</p>
      {counts
        ? <p className="break-words text-label text-text-2">{tr("有效模拟分配中候选占")} <code>{counts.candidate}/{counts.active}</code>{tr("。最近批次分配")} <code>{counts.allocated}</code> {tr("项、撤销")} <code>{counts.revoked}</code> {tr("项。会话批次")} <code>{counts.stage.cohort_id}</code> {tr("· 代次")} <code>{counts.stage.admission_epoch}</code></p>
        : <p className="text-label text-text-3">{tr("当前代次没有可核对的模拟分配记录。")}</p>}
      <p className="text-label text-text-3">{tr("晋级依据离线独立案例、分类门槛和观察窗口。模拟会话与重复回放只记录分配和过程。")}</p>
      {sim ? <>
        <p className="text-label text-text-2">{tr("离线来源")} {evidenceLabel(sim.offline_source || tr("未知"))} {tr("· 场景来源")} {sim.source || tr("未报告")} {tr("· 虚拟时间")} <code>{sim.clock_seconds}</code> {tr("秒")}
          {counts && <> {tr("· 本窗口")} <code>{Math.max(0, sim.clock_seconds - counts.stage.window_start_seconds)}</code> {tr("秒")}</>}</p>
        {sim.alerts.length > 0 && <p role="status" className="text-label text-text-2">{tr("模拟告警")} {sim.alerts.join('；')}</p>}
        <ReleaseEvidence value={sim.stages} title={tr("查看会话分配、撤销、独立案例及推理计数")} />
      </> : <p className="text-label text-text-3">{tr("模拟分配与观察窗口明细不可用。可查看原始记录。")}</p>}
      {release.rollback_until && <p className="text-label text-text-2">{tr("按真实时间保留回滚能力，截止")} <time dateTime={release.rollback_until} className="font-mono">{new Date(release.rollback_until).toLocaleString()}</time>。</p>}
      <Link className={releaseLink} to={NOTEBOOK_ROUTES.reports + '/' + encodeURIComponent(release.report_id)}>{tr("追溯离线报告与失败案例")}</Link>
      <ReleaseEvidence value={release} title={tr("查看已保存的发布状态与身份")} />
    </ReleaseSection>

    <ReleaseSection title={tr("规则预览与人工决策")}>
      <p className="text-label text-text-2">{tr("读取服务端判定后，确认当前操作与版本。提交时服务端再次核对证据和策略。")}</p>
      {choices.length ? <>
        <label className={releaseField}>{tr("发布操作")}
          <select className={releaseControl + ' max-w-sm'} disabled={busy} value={command} onChange={event => {
            setCommand(event.target.value as ReleaseCommand);
            setPreview(null);
            setError(undefined);
            setFailed(null);
          }}>
            {choices.map(choice => <option value={choice} key={choice}>{COMMAND_LABEL[choice]}</option>)}
          </select>
        </label>
        <div className={releaseActions}>
          <Button type="button" variant="outline" disabled={busy} onClick={() => void inspect()}>{tr("读取操作规则")}</Button>
          <Button type="button" disabled={busy || !previewMatches(release, command, preview)} onClick={() => void mutate({
            operation: 'release_command', workspace_id: workspace, id, command,
            expected_revision: preview!.value.revision, idempotency_key: crypto.randomUUID(),
          })}>{tr("确认")}{COMMAND_LABEL[command]}</Button>
        </div>
        {!preview && <p className="text-label text-text-3">{tr("确认前请先读取本版本的操作规则。")}</p>}
      </> : <p className="text-label text-text-3">{release.closed_at ? tr("记录已关闭。") : tr("当前阶段没有可执行的操作。")}</p>}
      {preview && <div className="grid gap-3 border-t border-border-soft pt-3">
        <p className="text-label text-text-2">{tr("预览目标")} {releaseStateLabel(preview.value.next_state)} {tr("· 版本")} <code>{preview.value.revision}</code></p>
        <GateEvidencePanel decision={preview.value.decision} />
      </div>}
    </ReleaseSection>

    <ReleaseSection title={tr("模拟流量与故障")}>
      <p className="text-label text-text-2">{tr("回放使用阶段保存的案例，并将虚拟观察窗口推进")} <code>60</code> {tr("秒。故障注入使用演练数据。")}</p>
      <div className={releaseActions}>
        {(['replay_stage', 'inject_oom', 'inject_failure'] as const).map(scenario => (
          <Button type="button" key={scenario} variant="outline" disabled={busy || !!release.closed_at ||
            !['SHADOW', 'CANARY_5', 'CANARY_25', 'CANARY_50', 'PROMOTED', 'PAUSED'].includes(release.state) ||
            (scenario === 'replay_stage' && !['SHADOW', 'CANARY_5', 'CANARY_25', 'CANARY_50', 'PROMOTED'].includes(release.state))}
            onClick={() => void mutate({
              operation: 'simulate_release', workspace_id: workspace, id, scenario, expected_revision: release.revision,
              seed: 7, virtual_seconds: scenario === 'replay_stage' ? 60 : 0, idempotency_key: crypto.randomUUID(),
            })}>
            {scenario === 'replay_stage' ? tr("回放当前阶段（模拟）") : scenario === 'inject_oom' ? tr("注入显存不足（模拟）") : tr("注入任务失败（模拟）")}
          </Button>
        ))}
      </div>
      {sim?.task && <p role="status" className="break-words text-label text-text-2">{tr("后台演练")} {sim.task.status} · <code>{sim.task.run_id}</code> {tr("· 代次")} <code>{sim.task.generation}</code></p>}
    </ReleaseSection>

    <ReleaseSection title={tr("离线质量与硬件影响证据")}>
      {report ? <>
        <p className="break-words text-label text-text-2">{tr("报告")} <code>{report.report.id}</code> {tr("· 证据资格")} {report.promotion_eligibility.eligible ? tr("可用") : tr("不满足")}
          {!!report.promotion_eligibility.reasons.length && ' · ' + report.promotion_eligibility.reasons.join('；')}</p>
        <details className={releaseDetail}>
          <summary className={releaseSummary}>{tr("分类能力、退化、性能区间与资源缺失")}</summary>
          <ComparisonTable report={report.report} analysis={comparison} />
        </details>
      </> : <p className="text-label text-text-3">{tr("离线证据暂不可用。")}</p>}
      {evaluation && <ReleaseEvidence value={evaluation.manifest.environment} title={tr("查看冻结的测评硬件、采集来源与未知值")} />}
      <p className="text-label text-text-3">{tr("硬件清单记录评测设备，实际显存和性能以测量结果为准。")}</p>
    </ReleaseSection>

    <ReleaseSection title={tr("晋级与回滚审计")}>
      {!events.length ? <p className="text-label text-text-3">{tr("暂无审计事件。")}</p> : events.map(event => (
        <details className={releaseDetail} key={event.sequence}>
          <summary className={releaseSummary}><code>#{event.sequence}</code> {releaseStateLabel(event.from_state)} → {releaseStateLabel(event.to_state)} · <code>{event.reason_code}</code></summary>
          <div className="grid gap-3 pt-2">
            <p>{event.actor} · <time dateTime={event.created_at} className="font-mono">{event.created_at}</time></p>
            <GateEvidencePanel decision={event.decision} />
            <p className="break-all">{tr("前序哈希")} <code>{event.previous_hash || tr("起点")}</code><br />{tr("事件哈希")} <code>{event.event_hash || tr("接口未返回")}</code></p>
            <ReleaseEvidence value={event} title={tr("查看原始事件与模拟证据")} />
          </div>
        </details>
      ))}
      {more && <div><Button variant="outline" disabled={busy} onClick={async () => {
        const e = epoch.current;
        try {
          const page = await modelEngineering({operation: 'release_events', workspace_id: workspace, id, after: auditCursor.current, limit: 50});
          if (e === epoch.current) {
            setEvents(old => [...new Map([...old, ...page.events].map(event => [event.sequence, event])).values()]);
            auditCursor.current = Math.max(auditCursor.current, page.next_after);
            setAfter(auditCursor.current);
            setMore(page.events.length === 50);
          }
        } catch (err) { if (e === epoch.current) setError(err); }
      }}>{tr("加载后续审计")}</Button></div>}
    </ReleaseSection>
  </>}
 </ModelSpacePage>;
}
