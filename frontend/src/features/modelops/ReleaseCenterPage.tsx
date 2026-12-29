import { tr } from '../../lib/language.ts';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { modelEngineering } from '@/lib/model-engineering-client';
import type { ModelEngineeringRequest, ModelEngineeringResponses, Release, ReleasePolicy } from '@/lib/model-engineering-types';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { ModelSpacePage } from '@/components/workbench/ModelSpacePage';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EmptyState, LoadingState } from '@/components/ui/feedback';
import { ReleaseError, ReleaseEvidence, ReleaseSection, releaseActions, releaseField, releaseLink } from './ReleaseUi';
import { releaseStateLabel } from './presentation';
import { LiveCanaryPanel } from './LiveCanaryPanel';
export function ReleaseCenterPage(){
 const workspace=useWorkspaceStore(s=>s.activeId),navigate=useNavigate(),[query,setQuery]=useSearchParams();
 const live=query.get('mode')==='live';
 const linkedReportID = query.get('report') || '';
 const [reportID,setReportID]=useState(linkedReportID),[releases,setReleases]=useState<Release[]>([]),[cursor,setCursor]=useState(''),[policies,setPolicies]=useState<ReleasePolicy[]>([]);
 const [report,setReport]=useState<ModelEngineeringResponses['get_report']|null>(null),[error,setError]=useState<unknown>(),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0),[failed,setFailed]=useState<ModelEngineeringRequest|null>(null);
 const epoch=useRef(0),mutation=useRef(false),reportEpoch=useRef(0);
 useEffect(()=>{const e=++epoch.current;setLoading(true);setReleases([]);setPolicies([]);setError(undefined);setFailed(null);mutation.current=false;setBusy(false);
 Promise.allSettled([modelEngineering({operation:'list_releases',workspace_id:workspace,limit:20}),modelEngineering({operation:'list_policies'})]).then(([r,p])=>{if(epoch.current!==e)return;if(r.status==='fulfilled'){setReleases(r.value.releases);setCursor(r.value.next_cursor);}if(p.status==='fulfilled')setPolicies(p.value.policies);const fail=[r,p].find(x=>x.status==='rejected');if(fail?.status==='rejected')setError(fail.reason);setLoading(false);});return()=>{epoch.current++;};},[workspace,refresh]);
 useEffect(() => {
   setReportID(linkedReportID);
   setError(undefined);
 }, [linkedReportID]);
 useEffect(() => {
   const request = ++reportEpoch.current;
   setReport(null);
   setFailed(null);
   if (!reportID || live) return;
   const timer = setTimeout(() => {
     void modelEngineering({ operation: 'get_report', workspace_id: workspace, id: reportID }).then(result => {
       if (reportEpoch.current === request) setReport(result);
     }).catch(problem => {
       if (reportEpoch.current === request) setError(problem);
     });
   }, reportID === linkedReportID ? 0 : 300);
   return () => { clearTimeout(timer); reportEpoch.current++; };
 }, [workspace, reportID, linkedReportID, live]);
 const create=async(request:ModelEngineeringRequest)=>{if(mutation.current)return;mutation.current=true;setBusy(true);setError(undefined);setFailed(null);const e=epoch.current,re=reportEpoch.current;try{const r=await modelEngineering(request) as Release;if(e===epoch.current&&re===reportEpoch.current)navigate(NOTEBOOK_ROUTES.releases + "/" + encodeURIComponent(r.id));}catch(err){if(e===epoch.current&&re===reportEpoch.current){setError(err);setFailed(request);}}finally{if(e===epoch.current){mutation.current=false;setBusy(false);}}};
 return <ModelSpacePage title={tr("发布")}
  actions={<div className={releaseActions} role="group" aria-label={tr("发布方式")}>
    <Button type="button" size="sm" variant={live ? 'ghost' : 'secondary'} aria-pressed={!live} onClick={() => setQuery({})}>{tr("模拟演练")}</Button>
    <Button type="button" size="sm" variant={live ? 'secondary' : 'ghost'} aria-pressed={live} onClick={() => setQuery({mode: 'live'})}>{tr("真实灰度")}</Button>
  </div>}>
  {live ? <LiveCanaryPanel key={workspace} workspace={workspace} /> : <>
    <p className="text-ui text-text-2">{tr("模拟演练使用保存的评测证据和模拟会话，发布决策由服务端按策略校验。")}</p>
    <ReleaseError error={error} onRetry={failed ? () => void create(failed) : undefined} />
    <ReleaseSection title={tr("创建模拟发布草稿")}>
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-label text-text-2">
        <div className="flex gap-1"><dt>{tr("工作流")}</dt><dd className="break-all font-mono">codelens.codetask.go.v1</dd></div>
        <div className="flex gap-1"><dt>{tr("任务过滤")}</dt><dd className="font-mono">codetask_go</dd></div>
        <div className="flex gap-1"><dt>{tr("策略")}</dt><dd className="font-mono">simulation-demo-v1</dd></div>
      </dl>
      <label className={releaseField}>{tr("评测报告 ID")}
        <Input value={reportID} disabled={busy} onChange={event => { setReportID(event.target.value.trim()); setError(undefined); }}
          placeholder={tr("粘贴报告 ID")} className="max-w-lg font-mono" />
      </label>
      {report ? <div className="grid gap-1 rounded-panel border border-border-soft bg-bg-panel p-3 text-label text-text-2">
        <p>{tr("已读取报告")} <code>{report.report.id}</code> {tr("· 成对案例")} <code>{report.report.counts.paired_complete}</code> {tr("· 证据资格")} {report.promotion_eligibility.eligible ? tr("可用") : tr("不满足")}</p>
        {report.promotion_eligibility.reasons.map(reason => <p key={reason}>{reason}</p>)}
        <Link className={releaseLink} to={NOTEBOOK_ROUTES.reports + '/' + encodeURIComponent(report.report.id)}>{tr("核对报告和失败案例")}</Link>
      </div> : <p className="text-label text-text-3">{tr("从已保存的评测报告选择证据。")}</p>}
      <div className={releaseActions}>
        <Button type="button" disabled={busy || report?.report.id !== reportID || !policies.some(policy => policy.id === 'simulation-demo-v1')}
          onClick={() => void create({operation: 'create_release', workspace_id: workspace, mode: 'simulation', workflow_id: 'codelens.codetask.go.v1', task_type_filter: 'codetask_go', policy_id: 'simulation-demo-v1', report_id: reportID, idempotency_key: crypto.randomUUID()})}>
          {busy ? tr("正在保存…") : tr("创建模拟发布草稿")}
        </Button>
        <Link className={releaseLink} to={NOTEBOOK_ROUTES.reports}>{tr("选择评测报告")}</Link>
      </div>
      <ReleaseEvidence value={policies} title={tr("核对服务端发布及回滚策略")} />
    </ReleaseSection>
    <ReleaseSection title={tr("模拟发布记录")} actions={
      <Button type="button" variant="outline" size="sm" onClick={() => setRefresh(value => value + 1)} disabled={busy}>{tr("刷新发布历史")}</Button>
    }>
      {loading ? <LoadingState className="py-8" label={tr("正在读取模拟发布记录…")} />
        : !releases.length ? <EmptyState className="py-8" title={tr("尚无模拟发布")} />
        : <ul aria-label={tr("模拟发布记录")} className="divide-y divide-border-soft">{releases.map(item =>
          <li key={item.id} className="grid gap-2 py-3">
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
              <h3 className="min-w-0 break-all font-mono text-ui font-medium">{item.workflow_id}</h3>
              <Link className={releaseLink} to={NOTEBOOK_ROUTES.releases + '/' + encodeURIComponent(item.id)}>{tr("打开模拟发布")}</Link>
            </div>
            <p className="text-label text-text-2">{releaseStateLabel(item.state)} {tr("· 目标候选")} <code>{item.target_bps / 100}%</code> {tr("· 版本")} <code>{item.revision}</code></p>
            <dl className="grid gap-1 break-all text-meta text-text-3 sm:grid-cols-3">
              <div><dt>{tr("发布 ID")}</dt><dd className="font-mono">{item.id}</dd></div>
              <div><dt>{tr("稳定版本")}</dt><dd className="font-mono">{item.stable_revision_id}</dd></div>
              <div><dt>{tr("候选版本")}</dt><dd className="font-mono">{item.candidate_revision_id}</dd></div>
            </dl>
          </li>
        )}</ul>}
      {cursor && <div><Button type="button" variant="outline" disabled={busy} onClick={async () => {
        const e = epoch.current;
        try {
          const page = await modelEngineering({operation: 'list_releases', workspace_id: workspace, cursor, limit: 20});
          if (e === epoch.current) { setReleases(old => [...old, ...page.releases]); setCursor(page.next_cursor); }
        } catch (err) { if (e === epoch.current) setError(err); }
      }}>{tr("加载更早发布")}</Button></div>}
    </ReleaseSection>
  </>}
 </ModelSpacePage>;
}
