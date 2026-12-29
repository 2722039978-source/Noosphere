import { tr, localizeLabels } from '../../lib/language.ts';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { modelEngineering } from '@/lib/model-engineering-client';
import type { InferenceProfile, ModelEngineeringRequest, ModelRevision } from '@/lib/model-engineering-types';
import type { LiveCommand, LiveDetail, LiveEvent, LivePolicy, LiveRelease, LiveRequest } from '@/lib/live-canary-types';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ReleaseError, ReleaseEvidence, ReleaseSection, releaseActions, releaseControl, releaseDetail, releaseField, releaseLink, releaseSummary } from './ReleaseUi';


const stateText: Record<string, string> = localizeLabels({ DRAFT: '草稿 · 尚未启用', ACTIVE: '真实分流中', PAUSED: '已暂停候选 · 仅稳定侧', PROMOTED: '已全量候选', ROLLED_BACK: '已回滚 · 仅稳定侧' });
const ruleText: Record<string, string> = localizeLabels({ wall_clock_window: '真实观测窗口（秒）', stable_samples: '稳定侧样本', candidate_samples: '候选侧样本', stable_error_rate: '稳定侧错误率上限', candidate_error_rate: '候选侧错误率上限', stable_feedback_count: '稳定侧质量反馈', candidate_feedback_count: '候选侧质量反馈', stable_bad_feedback_rate: '稳定侧负面反馈率上限', candidate_bad_feedback_rate: '候选侧负面反馈率上限', candidate_latency_ratio: '候选 / 稳定平均时延比上限', no_inflight_requests: '进行中请求须为零' });
const value = (v: number | null, unit = '') => v === null ? tr("未知") : `${Number(v.toFixed(3))}${unit}`;

export function LiveCanaryPanel({ workspace }: { workspace: string }) {
 const [query,setQuery]=useSearchParams(),selected=query.get('live')||'';
 const [models,setModels]=useState<ModelRevision[]>([]),[profiles,setProfiles]=useState<InferenceProfile[]>([]),[releases,setReleases]=useState<LiveRelease[]>([]),[cursor,setCursor]=useState('');
 const [policy,setPolicy]=useState<LivePolicy|null>(null),[title,setTitle]=useState(tr("工作区模型灰度")),[stable,setStable]=useState(''),[candidate,setCandidate]=useState(''),[profile,setProfile]=useState(''),[target,setTarget]=useState(500);
 const [detail,setDetail]=useState<LiveDetail|null>(null),[requests,setRequests]=useState<LiveRequest[]>([]),[requestCursor,setRequestCursor]=useState(''),[events,setEvents]=useState<LiveEvent[]>([]),[eventAfter,setEventAfter]=useState(0);
 const [error,setError]=useState<unknown>(),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0),[confirmed,setConfirmed]=useState(false),[prompt,setPrompt]=useState(''),[failed,setFailed]=useState<ModelEngineeringRequest|null>(null),[rated,setRated]=useState<Record<string,string>>({});
 const [activeOperation,setActiveOperation]=useState(''),[controlBusy,setControlBusy]=useState(false);const control=useRef(false);
 const epoch=useRef(0),mutation=useRef(false),selection=useRef(selected);selection.current=selected;
 useEffect(()=>{const generation=++epoch.current;setDetail(null);setRequests([]);setEvents([]);setError(undefined);setFailed(null);setConfirmed(false);setRated({});setBusy(false);mutation.current=false;
  void Promise.all([modelEngineering({operation:'list_models',limit:100}),modelEngineering({operation:'list_profiles',limit:100}),modelEngineering({operation:'list_live_canaries',workspace_id:workspace,limit:20})]).then(([m,p,r])=>{if(epoch.current!==generation)return;setModels(m.models);setProfiles(p.profiles);setReleases(r.releases);setCursor(r.next_cursor);setPolicy(old=>old||r.default_policy);}).catch(e=>{if(epoch.current===generation)setError(e)});
  return()=>{epoch.current++};
 },[workspace]);
 const latestEvent = useRef(0), newestRequest = useRef(0), evidenceEpoch = useRef(0);
 const releasePages = useRef(new Set<string>()), eventBusy = useRef(false);
 const page = async (key: string, read: () => Promise<void>) => {
   const locks = releasePages.current;
   if (locks.has(key)) return;
   locks.add(key);
   try { await read(); } finally { locks.delete(key); }
 };
 useEffect(() => {
   ++evidenceEpoch.current; latestEvent.current = 0; newestRequest.current = 0; eventBusy.current = false;
   releasePages.current = new Set();
   setDetail(null); setRequests([]); setEvents([]); setRequestCursor(''); setEventAfter(0);
   setFailed(null); setConfirmed(false);
   return () => { ++evidenceEpoch.current; };
 }, [workspace, selected]);
 const loadEvents = async (id: string, generation: number) => {
   if (eventBusy.current || selection.current !== id || epoch.current !== generation) return;
   const owner = evidenceEpoch.current; eventBusy.current = true;
   try {
     const result = await modelEngineering({operation:'live_canary_events',workspace_id:workspace,id,after:latestEvent.current,limit:20});
     if (selection.current !== id || epoch.current !== generation || owner !== evidenceEpoch.current) return;
     setEvents(old => [...new Map([...old,...result.events].map(item => [item.sequence,item])).values()].sort((a,b) => a.sequence-b.sequence));
     latestEvent.current = Math.max(latestEvent.current, result.next_after);
     setEventAfter(latestEvent.current);
   } finally { if (selection.current === id && epoch.current === generation && owner === evidenceEpoch.current) eventBusy.current = false; }
 };
 useEffect(() => {
   if (!selected) return;
   let disposed = false, timer: ReturnType<typeof setTimeout>;
   const generation = epoch.current;
   const read = async () => {
     let terminal = false;
     try {
       const [d,r] = await Promise.all([
         modelEngineering({operation:'get_live_canary',workspace_id:workspace,id:selected}),
         modelEngineering({operation:'list_live_canary_requests',workspace_id:workspace,id:selected,limit:20}),
       ]);
       if (disposed) return;
       setDetail(d);
       setRequests(old => [...new Map([...old,...r.requests].map(item => [item.id,item])).values()].sort((a,b) => b.sequence-a.sequence));
       if (!newestRequest.current || (r.requests.length && newestRequest.current < r.requests[r.requests.length-1].sequence - 1)) setRequestCursor(r.next_cursor);
       newestRequest.current = r.requests[0]?.sequence || 0;
       setReleases(old => [d.release,...old.filter(item => item.id !== selected)]);
       if (d.release.event_sequence > latestEvent.current) await loadEvents(selected,generation);
       terminal = d.release.state === 'PROMOTED' || d.release.state === 'ROLLED_BACK';
     } catch (e) { if (!disposed) setError(e); }
     finally { if (!disposed && !terminal) timer = setTimeout(() => void read(),5000); }
   };
   void read();
   return () => { disposed = true; clearTimeout(timer); };
 },[workspace,selected,refresh]);
 useEffect(()=>setConfirmed(false),[detail?.release.revision,selected]);
 const run=async(request:ModelEngineeringRequest)=>{
  if(mutation.current||control.current)return;mutation.current=true;setBusy(true);setActiveOperation(request.operation);setError(undefined);setFailed(null);const generation=epoch.current,id=selection.current;
  try{const response=await modelEngineering(request);if(generation!==epoch.current||id!==selection.current)return;
   if(request.operation==='create_live_canary'){const r=response as LiveRelease;setReleases(old=>[r,...old]);setQuery({mode:'live',live:r.id});}
   else {if(request.operation==='live_canary_request')setPrompt('');if(request.operation==='live_canary_feedback')setRated(old=>({...old,[request.request_id]:request.rating}));setRefresh(x=>x+1);}
  }catch(e){if(generation===epoch.current&&id===selection.current){setError(e);setFailed(request);}}
  finally{if(generation===epoch.current){mutation.current=false;setBusy(false);setActiveOperation('')}}
 };
 const safetyControl=async(request:Extract<ModelEngineeringRequest,{operation:'live_canary_command'}>)=>{
  if(control.current)return;control.current=true;setControlBusy(true);setError(undefined);setFailed(null);const generation=epoch.current,id=selection.current;
  try{await modelEngineering(request);if(generation===epoch.current&&id===selection.current)setRefresh(x=>x+1)}
  catch(e){if(generation===epoch.current&&id===selection.current){setError(e);setFailed(request)}}
  finally{if(generation===epoch.current){control.current=false;setControlBusy(false)}}
 };
 const dispatch=(request:ModelEngineeringRequest)=>request.operation==='live_canary_command'&&['pause','rollback'].includes(request.command)?safetyControl(request):run(request);
 const command=(command:LiveCommand)=>{if(!detail)return;void dispatch({operation:'live_canary_command',workspace_id:workspace,id:detail.release.id,command,expected_revision:detail.release.revision,idempotency_key:crypto.randomUUID()})};
 const refreshEvidence = () => {
   setRefresh(x => x+1);
   void page('refresh-releases', async () => {
     const generation = epoch.current;
     try {
       const next = await modelEngineering({operation:'list_live_canaries',workspace_id:workspace,limit:20});
       if (generation !== epoch.current) return;
       setReleases(old => [...next.releases,...old.filter(item => !next.releases.some(fresh => fresh.id === item.id))]);
       if (!cursor) setCursor(next.next_cursor);
     } catch(error) { if (generation === epoch.current) setError(error); }
   });
 };
 const r=detail?.release,model= models.find(m=>m.id===stable),other=models.find(m=>m.id===candidate);
 const select=(id:string)=>{setQuery({mode:'live',live:id});setError(undefined)};
 return <div className="grid min-w-0 gap-6">
  <p className="text-ui text-text-2">{tr("专用会话中的请求按当前工作区的灰度规则分流。请选择两个权重身份不同的模型版本。")}</p>
  <ReleaseError error={error} onRetry={failed ? () => void dispatch(failed) : undefined} />
  <details open={!selected} className={releaseDetail}>
    <summary className={releaseSummary + ' text-view'}>{tr("创建真实灰度草稿")}</summary>
    <div className="grid min-w-0 gap-3 pt-2">
      <p className="text-label text-text-2">{tr("草稿保存版本、参数和门槛。启用后，专用会话的输入与输出保存在本机证据库。")}</p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        <label className={releaseField}>{tr("发布名称")}<Input value={title} maxLength={80} disabled={busy} onChange={event => setTitle(event.target.value)} /></label>
        <label className={releaseField}>{tr("稳定版本")}
          <select className={releaseControl} aria-label={tr("真实灰度稳定版本")} value={stable} disabled={busy} onChange={event => setStable(event.target.value)}>
            <option value="">{tr("选择稳定版本")}</option>
            {models.map(item => <option key={item.id} value={item.id}>{item.model_name} · {item.digest.slice(0, 12)}</option>)}
          </select>
        </label>
        <label className={releaseField}>{tr("候选版本")}
          <select className={releaseControl} aria-label={tr("真实灰度候选版本")} value={candidate} disabled={busy} onChange={event => setCandidate(event.target.value)}>
            <option value="">{tr("选择候选版本")}</option>
            {models.map(item => <option key={item.id} value={item.id}>{item.model_name} · {item.digest.slice(0, 12)}</option>)}
          </select>
        </label>
        <label className={releaseField}>{tr("推理配置")}
          <select className={releaseControl} aria-label={tr("真实灰度推理配置")} value={profile} disabled={busy} onChange={event => setProfile(event.target.value)}>
            <option value="">{tr("选择已保存配置")}</option>
            {profiles.map(item => <option key={item.id} value={item.id}>{item.id.slice(0, 18)} {tr("· 上下文")} {item.requested.num_ctx} {tr("/ 输出")} {item.requested.max_output}</option>)}
          </select>
        </label>
        <label className={releaseField}>{tr("初始候选比例")}
          <select className={releaseControl} value={target} disabled={busy} onChange={event => setTarget(Number(event.target.value))}>
            <option value={500}>5%</option><option value={2500}>25%</option><option value={5000}>50%</option>
          </select>
        </label>
      </div>
      {policy && <details className={releaseDetail}>
        <summary className={releaseSummary}>{tr("冻结本次真实门禁参数")}</summary>
        <div className="grid min-w-0 gap-3 pt-2 sm:grid-cols-2">
          {([
            ['window_seconds', tr("观测窗口（秒，至少 60）"), 60, 86400, 1],
            ['minimum_samples_per_arm', tr("每侧最少完成请求"), 2, 500, 1],
            ['minimum_feedback_per_arm', tr("每侧最少质量反馈"), 1, 500, 1],
            ['maximum_error_rate', tr("错误率上限"), 0, .5, .05],
            ['maximum_bad_feedback_rate', tr("负面反馈率上限"), 0, .5, .05],
            ['maximum_latency_ratio', tr("候选 / 稳定时延比上限"), 1, 10, .1],
            ['auto_pause_consecutive_errors', tr("候选连续失败自动暂停"), 1, 10, 1],
          ] as const).map(([key, label, min, max, step]) => (
            <label key={key} className={releaseField}>{label}<Input type="number" value={policy[key]} min={min} max={max} step={step}
              disabled={busy} className="font-mono" onChange={event => setPolicy({...policy, [key]: Number(event.target.value)})} /></label>
          ))}
        </div>
      </details>}
      {model && other && model.digest === other.digest && <p role="status" className="text-label text-text-2">{tr("稳定和候选版本指向同一权重，请重新选择。")}</p>}
      <div className={releaseActions}>
        <Button type="button" disabled={busy || !title.trim() || !stable || !candidate || stable === candidate ||
          model?.digest === other?.digest || !profile || !policy}
          onClick={() => policy && void run({operation: 'create_live_canary', workspace_id: workspace, title, stable_revision_id: stable, candidate_revision_id: candidate, profile_id: profile, target_bps: target, policy, idempotency_key: crypto.randomUUID()})}>
          {tr("保存真实灰度草稿")}
        </Button>
        <Link className={releaseLink} to={NOTEBOOK_ROUTES.localModels}>{tr("注册本机模型版本")}</Link>
        <Link className={releaseLink} to={NOTEBOOK_ROUTES.experiments}>{tr("保存推理配置")}</Link>
      </div>
    </div>
  </details>

  <ReleaseSection title={tr("当前工作区真实发布")} actions={<Button type="button" variant="outline" size="sm" onClick={() => setRefresh(value => value + 1)}>{tr("刷新真实证据")}</Button>}>
    {releases.length ? <ul aria-label={tr("真实发布记录")} className="divide-y divide-border-soft">
      {releases.map(item => <li key={item.id} className="flex min-w-0 flex-wrap items-start justify-between gap-2 py-3">
        <div className="min-w-0">
          <h3 className="break-words text-ui font-medium">{item.title}</h3>
          <p className="break-words text-label text-text-2">{stateText[item.state]} {tr("· 目标候选")} <code>{item.target_bps / 100}%</code> · {item.stable.model_name} / {item.candidate.model_name}</p>
        </div>
        <Button type="button" variant={selected === item.id ? 'secondary' : 'outline'} size="sm" aria-pressed={selected === item.id} onClick={() => select(item.id)}>
          {tr("打开真实发布")} <code>{item.id.slice(-6)}</code>
        </Button>
      </li>)}
    </ul> : <p className="text-label text-text-3">{tr("尚无真实灰度发布。")}</p>}
    {cursor && <div><Button type="button" variant="outline" onClick={async () => {
      try {
        const page = await modelEngineering({operation: 'list_live_canaries', workspace_id: workspace, cursor, limit: 20});
        setReleases(old => [...old, ...page.releases]);
        setCursor(page.next_cursor);
      } catch (problem) { setError(problem); }
    }}>{tr("加载更多真实发布")}</Button></div>}
  </ReleaseSection>

  {selected && !detail && <p role="status" className="text-label text-text-3">{tr("正在读取真实发布证据…")}</p>}
  {detail && r && <>
    <ReleaseSection title={r.title} label={tr("真实灰度状态与门禁")}>
      <p role="status" className="text-ui">{stateText[r.state]} {tr("· 实际候选比例")} <code>{detail.effective_bps / 100}%</code> {tr("· 路由阶段")} <code>{r.route_epoch}</code> {tr("· 版本")} <code>{r.revision}</code></p>
      <p className="text-label text-text-2">{tr("观测起点")} <code>{r.window_started_at || tr("尚未启用")}</code>{tr("。推进和恢复后重新累计证据，观测窗口和人工反馈达到门槛后可继续。")}</p>
      <div className="grid min-w-0 gap-3 sm:grid-cols-2">
        {(['stable', 'candidate'] as const).map(key => {
          const arm = detail.arms[key];
          return <article key={key} className="grid min-w-0 gap-2 rounded-panel border border-border-soft bg-bg-panel p-3 text-label text-text-2">
            <h3 className="break-words text-ui font-medium text-text-1">{key === 'stable' ? tr("稳定侧") : tr("候选侧")} · {r[key].model_name}</h3>
            <p>{tr("请求")} <code>{arm.requests}</code> {tr("· 成功")} <code>{arm.successful}</code> {tr("· 错误 / 中断")} <code>{arm.errors}</code> {tr("· 进行中")} <code>{arm.pending}</code></p>
            <p>{tr("成功请求平均耗时")} <code>{value(arm.mean_latency_ms, ' ms')}</code> · <code>{arm.latency_samples ?? 0}</code> {tr("条时延样本")}</p>
            <p>{tr("反馈")} <code>{arm.feedback}</code> {tr("· 负面")} <code>{arm.bad_feedback}</code> {tr("· 错误率")} <code>{value(arm.error_rate)}</code> {tr("· 负面率")} <code>{value(arm.bad_feedback_rate)}</code></p>
          </article>;
        })}
      </div>
      {detail.decision.rules.length ? <div tabIndex={0} role="region" aria-label={tr("真实发布门禁，可横向滚动")} className="min-w-0 overflow-x-auto rounded-panel border border-border-soft">
        <table className="w-full min-w-[32rem] text-left text-label text-text-2 [&_th]:border-b [&_th]:border-border-soft [&_th]:px-3 [&_th]:py-2 [&_td]:border-b [&_td]:border-border-soft [&_td]:px-3 [&_td]:py-2">
          <thead className="bg-bg-panel text-text-1"><tr><th scope="col">{tr("规则")}</th><th scope="col">{tr("当前观察")}</th><th scope="col">{tr("门槛")}</th><th scope="col">{tr("状态与边界")}</th></tr></thead>
          <tbody>{detail.decision.rules.map(gate => <tr key={gate.id}>
            <th scope="row" className="text-left font-medium">{ruleText[gate.id] || gate.id}</th>
            <td><code>{value(gate.observed)}</code><br /><span className="text-meta"><code>{gate.samples}</code> {tr("个样本")}</span></td>
            <td>{gate.required}</td>
            <td>{gate.status === 'pass' ? tr("通过") : gate.status === 'insufficient' ? tr("证据不足") : tr("未满足")}<br /><span className="text-meta">{gate.reason}</span></td>
          </tr>)}</tbody>
        </table>
      </div>
      : <p className="text-label text-text-3">{tr("尚未生成门禁观测。")}</p>}
      {(r.state === 'DRAFT' || r.state === 'PAUSED') && <label className="flex items-start gap-2 text-ui">
        <input className="mt-1 size-4 shrink-0 accent-current" type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />
        {tr("我确认在本工作区专用入口启用真实模型分流")}
      </label>}
      <div className={releaseActions}>
        {r.state === 'DRAFT' && <Button type="button" disabled={busy || !confirmed} onClick={() => command('start')}>{tr("启用真实灰度入口")}</Button>}
        {r.state === 'PAUSED' && <Button type="button" disabled={busy || !confirmed || detail.running > 0} onClick={() => command('resume')}>{tr("重新核验身份后恢复")}</Button>}
        {(r.state === 'ACTIVE' || r.state === 'PROMOTED') && <Button type="button" variant="outline" disabled={controlBusy || (busy && activeOperation !== 'live_canary_request')} onClick={() => command('pause')}>{tr("暂停候选分流")}</Button>}
        {r.state === 'ACTIVE' && <Button type="button" disabled={busy || !detail.decision.allowed} onClick={() => command('advance')}>{tr("门禁通过后推进候选比例")}</Button>}
        {!['DRAFT', 'ROLLED_BACK'].includes(r.state) && <Button type="button" variant="outline" disabled={controlBusy || (busy && activeOperation !== 'live_canary_request')} onClick={() => command('rollback')}>{tr("回滚到稳定版本")}</Button>}
      </div>
      {detail.limitations.length > 0 && <ul className="list-disc space-y-1 pl-4 text-label text-text-2">{detail.limitations.map(item => <li key={item}>{item}</li>)}</ul>}
      <ReleaseEvidence value={r} title={tr("查看冻结的版本身份、参数与状态哈希")} />
    </ReleaseSection>

    <ReleaseSection title={tr("真实灰度专用会话")}>
      <p className="text-label text-text-2">{tr("每条输入独立完成一轮，由服务端按当前比例分配。暂停或回滚后使用稳定版本。每次发布最多在本机保存")} <code>1000</code> {tr("条请求及输出。")}</p>
      <label className={releaseField}>{tr("发送到当前工作区真实灰度入口")}
        <textarea className={releaseControl + ' resize-y'} aria-label={tr("真实灰度输入")} value={prompt} disabled={busy || r.state === 'DRAFT'}
          rows={4} maxLength={8000} onChange={event => setPrompt(event.target.value)} />
      </label>
      <div><Button type="button" disabled={busy || r.state === 'DRAFT' || !prompt.trim() || detail.running > 0}
        onClick={() => void run({operation: 'live_canary_request', workspace_id: workspace, id: r.id, prompt, idempotency_key: crypto.randomUUID()})}>
        {busy ? tr("正在处理真实请求…") : tr("发送真实灰度请求")}
      </Button></div>
      {requests.map(request => <article key={request.id} className="grid min-w-0 gap-2 border-t border-border-soft pt-3">
        <h3 className="text-ui font-medium"><code>#{request.sequence}</code> · {request.arm === 'stable' ? tr("稳定侧") : tr("候选侧")} · {request.status === 'succeeded' ? tr("成功") : request.status === 'running' ? tr("执行中") : request.status === 'interrupted' ? tr("中断") : tr("失败")}</h3>
        <p className="text-meta text-text-3">{tr("阶段")} <code>{request.route_epoch}</code> · {request.error_code || tr("真实推理路径")} · {request.status === 'running' ? tr("耗时待完成") : <><code>{(request.wall_ns / 1e9).toFixed(3)}</code> {tr("秒端到端")}</>}</p>
        <p className="wrap-anywhere whitespace-pre-wrap text-ui">{request.prompt}</p>
        <p className="max-h-72 overflow-auto wrap-anywhere whitespace-pre-wrap rounded-panel border border-border-soft bg-bg-panel p-3 text-ui">{request.output || (request.status === 'running' ? tr("等待模型回答…") : tr("未收到回答。"))}</p>
        {request.output_truncated && <p className="text-label text-text-2">{tr("已达到生成或证据显示上限，此处只显示部分回答。")}</p>}
        {request.status === 'succeeded' && <div className={releaseActions}>
          {rated[request.id] || request.feedback_rating
            ? <p role="status" className="text-label">{tr("已保存反馈 ·")} {(rated[request.id] || request.feedback_rating) === 'good' ? tr("可用") : tr("不可用")}</p>
            : (['good', 'bad'] as const).map(rating => (
              <Button type="button" key={rating} variant="outline" size="sm" disabled={busy} onClick={() => void run({
                operation: 'live_canary_feedback', workspace_id: workspace, id: r.id, request_id: request.id, rating, note: '', idempotency_key: crypto.randomUUID(),
              })}>{tr("此请求")}{rating === 'good' ? tr("可用") : tr("不可用")} <code>#{request.sequence}</code></Button>
            ))}
        </div>}
        <ReleaseEvidence value={request} title={tr("核对请求 #") + request.sequence + (" " + tr("的路由与内容哈希"))} />
      </article>)}
      {requestCursor && <div><Button type="button" variant="outline" onClick={async () => {
        try {
          const page = await modelEngineering({operation: 'list_live_canary_requests', workspace_id: workspace, id: r.id, cursor: requestCursor, limit: 20});
          if (selection.current !== r.id) return;
          setRequests(old => [...old, ...page.requests.filter(item => !old.some(saved => saved.id === item.id))]);
          setRequestCursor(page.next_cursor);
        } catch (problem) { setError(problem); }
      }}>{tr("加载更早真实请求")}</Button></div>}
    </ReleaseSection>

    <ReleaseSection title={tr("状态、自动暂停与回滚证据")} label={tr("真实灰度事件证据")}>
      {events.map(event => <article key={event.sequence} className="grid min-w-0 gap-1 border-t border-border-soft pt-3">
        <h3 className="break-words text-ui font-medium"><code>#{event.sequence} · {event.command}</code> · {stateText[event.from_state] || event.from_state || tr("新建")} → {stateText[event.to_state] || event.to_state}</h3>
        <p className="text-label text-text-2">{event.reason} · <time dateTime={event.created_at} className="font-mono">{event.created_at}</time></p>
        <p className="break-all text-meta text-text-3">{tr("事件")} <code>{event.hash}</code><br />{tr("前序")} <code>{event.previous_hash || tr("首条事件")}</code><br />{tr("门禁证据")} <code>{event.decision.evidence_hash || tr("不适用")}</code></p>
        <ReleaseEvidence value={event} title={tr("查看事件 #") + event.sequence + (" " + tr("的门禁快照"))} />
      </article>)}
      {eventAfter < r.event_sequence && <div><Button type="button" variant="outline" onClick={async () => {
        try {
          const page = await modelEngineering({operation: 'live_canary_events', workspace_id: workspace, id: r.id, after: eventAfter, limit: 20});
          if (selection.current !== r.id) return;
          setEvents(old => [...old, ...page.events.filter(item => !old.some(saved => saved.sequence === item.sequence))]);
          setEventAfter(page.next_after);
        } catch (problem) { setError(problem); }
      }}>{tr("加载后续真实事件")}</Button></div>}
    </ReleaseSection>
  </>}
 </div>;
}
