import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { modelEngineering } from '@/lib/model-engineering-client';
import type { InferenceProfile, ModelEngineeringRequest, ModelRevision } from '@/lib/model-engineering-types';
import type { LiveCommand, LiveDetail, LiveEvent, LivePolicy, LiveRelease, LiveRequest } from '@/lib/live-canary-types';
import { Surface } from '@/components/ui/surface';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { LabError, JsonView } from '../model-lab/shared';
import './live-canary.css';

const stateText: Record<string, string> = { DRAFT: '草稿 · 尚未启用', ACTIVE: '真实分流中', PAUSED: '已暂停候选 · 仅稳定侧', PROMOTED: '已全量候选', ROLLED_BACK: '已回滚 · 仅稳定侧' };
const ruleText: Record<string, string> = { wall_clock_window: '真实观测窗口（秒）', stable_samples: '稳定侧样本', candidate_samples: '候选侧样本', stable_error_rate: '稳定侧错误率上限', candidate_error_rate: '候选侧错误率上限', stable_feedback_count: '稳定侧质量反馈', candidate_feedback_count: '候选侧质量反馈', stable_bad_feedback_rate: '稳定侧负面反馈率上限', candidate_bad_feedback_rate: '候选侧负面反馈率上限', candidate_latency_ratio: '候选 / 稳定平均时延比上限', no_inflight_requests: '进行中请求须为零' };
const value = (v: number | null, unit = '') => v === null ? '未知' : `${Number(v.toFixed(3))}${unit}`;

export function LiveCanaryPanel({ workspace }: { workspace: string }) {
 const [query,setQuery]=useSearchParams(),selected=query.get('live')||'';
 const [models,setModels]=useState<ModelRevision[]>([]),[profiles,setProfiles]=useState<InferenceProfile[]>([]),[releases,setReleases]=useState<LiveRelease[]>([]),[cursor,setCursor]=useState('');
 const [policy,setPolicy]=useState<LivePolicy|null>(null),[title,setTitle]=useState('工作区模型灰度'),[stable,setStable]=useState(''),[candidate,setCandidate]=useState(''),[profile,setProfile]=useState(''),[target,setTarget]=useState(500);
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
 return <div className="ns-live-canary"><p className="ns-release-banner" role="status"><strong>LIVE · 真实灰度专用入口</strong> 仅下方明确发送的本工作区请求参与分流。普通聊天、Agent 与默认模型继续使用各自的绑定。此功能使用两个不同模型版本，与单模型离线测评分别操作。</p>
 <LabError error={error} onRetry={failed?()=>void dispatch(failed):undefined}/>
 <Surface className="ns-lab-panel"><details open={!selected}><summary>创建真实灰度草稿</summary><p className="ns-lab-muted">选择稳定、候选版本与已保存参数。保存草稿不发送推理；启用后，输入与输出会保存在本机证据库。</p>
  <div className="ns-lab-grid"><label className="ns-lab-field">发布名称<Input value={title} maxLength={80} disabled={busy} onChange={e=>setTitle(e.target.value)}/></label>
   <label className="ns-lab-field">真实灰度稳定版本<select aria-label="真实灰度稳定版本" value={stable} disabled={busy} onChange={e=>setStable(e.target.value)}><option value="">明确选择稳定版本</option>{models.map(m=><option key={m.id} value={m.id}>{m.model_name} · {m.digest.slice(0,12)}</option>)}</select></label>
   <label className="ns-lab-field">真实灰度候选版本<select aria-label="真实灰度候选版本" value={candidate} disabled={busy} onChange={e=>setCandidate(e.target.value)}><option value="">明确选择候选版本</option>{models.map(m=><option key={m.id} value={m.id}>{m.model_name} · {m.digest.slice(0,12)}</option>)}</select></label>
   <label className="ns-lab-field">真实灰度推理配置<select aria-label="真实灰度推理配置" value={profile} disabled={busy} onChange={e=>setProfile(e.target.value)}><option value="">选择已保存配置</option>{profiles.map(p=><option key={p.id} value={p.id}>{p.id.slice(0,18)} · ctx {p.requested.num_ctx} / out {p.requested.max_output}</option>)}</select></label>
   <label className="ns-lab-field">初始候选比例<select aria-label="初始候选比例" value={target} disabled={busy} onChange={e=>setTarget(Number(e.target.value))}><option value={500}>5%</option><option value={2500}>25%</option><option value={5000}>50%</option></select></label>
  </div>
  {policy&&<details className="ns-lab-details"><summary>冻结本次真实门禁参数</summary><div className="ns-lab-grid">{([['window_seconds','观测窗口（秒，至少 60）',60,86400,1],['minimum_samples_per_arm','每侧最少完成请求',2,500,1],['minimum_feedback_per_arm','每侧最少质量反馈',1,500,1],['maximum_error_rate','错误率上限',0,.5,.05],['maximum_bad_feedback_rate','负面反馈率上限',0,.5,.05],['maximum_latency_ratio','候选 / 稳定时延比上限',1,10,.1],['auto_pause_consecutive_errors','候选连续失败自动暂停',1,10,1]] as const).map(([key,label,min,max,step])=><label key={key} className="ns-lab-field">{label}<Input type="number" value={policy[key]} min={min} max={max} step={step} disabled={busy} onChange={e=>setPolicy({...policy,[key]:Number(e.target.value)})}/></label>)}</div></details>}
  {model&&other&&model.digest===other.digest&&<p role="status" className="ns-lab-notice">真实灰度须选择不同权重身份的两个版本，不能把同一版本的两个连接当作双臂。</p>}
  <div className="ns-lab-actions"><Button disabled={busy||!title.trim()||!stable||!candidate||stable===candidate||model?.digest===other?.digest||!profile||!policy} onClick={()=>policy&&void run({operation:'create_live_canary',workspace_id:workspace,title,stable_revision_id:stable,candidate_revision_id:candidate,profile_id:profile,target_bps:target,policy,idempotency_key:crypto.randomUUID()})}>保存真实灰度草稿</Button><Link to="/model-hub/config">注册本机模型版本 →</Link><Link to="/model-lab">保存推理配置 →</Link></div>
 </details></Surface>
 <Surface className="ns-lab-panel"><div className="ns-lab-section"><h2>当前工作区真实发布</h2><Button variant="outline" size="sm" onClick={refreshEvidence}>刷新真实证据</Button></div>{releases.length?releases.map(item=><article key={item.id} className="ns-lab-record"><div className="ns-lab-section"><div><h3>{item.title}</h3><p className="ns-lab-muted">{stateText[item.state]} · 目标候选 {item.target_bps/100}% · {item.stable.model_name} / {item.candidate.model_name}</p></div><Button variant="outline" size="sm" aria-pressed={selected===item.id} onClick={()=>select(item.id)}>打开真实发布 {item.id.slice(-6)}</Button></div></article>):<p className="ns-lab-muted">尚无真实灰度发布。此列表与模拟记录分别保存。</p>}{cursor&&<Button variant="outline" onClick={()=>void page('releases',async()=>{const generation=epoch.current;try{const page=await modelEngineering({operation:'list_live_canaries',workspace_id:workspace,cursor,limit:20});if(generation!==epoch.current)return;setReleases(old=>[...new Map([...old,...page.releases].map(item=>[item.id,item])).values()]);setCursor(page.next_cursor)}catch(e){if(generation===epoch.current)setError(e)}})}>加载更多真实发布</Button>}</Surface>
 {selected&&!detail&&<p role="status">正在读取真实发布证据…</p>}
 {detail&&r&&<>
 <Surface className="ns-lab-panel" role="region" aria-label="真实灰度状态与门禁"><h2>{r.title}</h2><p role="status">{stateText[r.state]} · 当前实际候选比例 {detail.effective_bps/100}% · 路由阶段 {r.route_epoch} · 版本 {r.revision}</p><p className="ns-lab-muted">观测起点 {r.window_started_at||'尚未启用'}；每次推进或恢复重新累计本阶段证据。未达到窗口或缺少人工反馈时不能推进。</p>
 <div className="ns-live-stats">{(['stable','candidate'] as const).map(key=>{const a=detail.arms[key];return <article key={key}><h3>{key==='stable'?'稳定侧':'候选侧'} · {r[key].model_name}</h3><p>实际请求 {a.requests} · 成功 {a.successful} · 错误 / 中断 {a.errors} · 进行中 {a.pending}</p><p>成功请求平均端到端耗时 {value(a.mean_latency_ms,' ms')} · {a.latency_samples ?? 0} 条时延样本<br/>已反馈 {a.feedback} · 负面反馈 {a.bad_feedback} · 错误率 {value(a.error_rate)} · 负面率 {value(a.bad_feedback_rate)}</p></article>})}</div>
 <div className="ns-lab-table-wrap" tabIndex={0} aria-label="真实发布门禁，可横向滚动"><table className="ns-lab-table"><thead><tr><th>规则</th><th>当前观察</th><th>门槛</th><th>状态 / 边界</th></tr></thead><tbody>{detail.decision.rules.map(g=><tr key={g.id}><th scope="row">{ruleText[g.id]||g.id}</th><td>{value(g.observed)}<br/><small>{g.samples} 个样本</small></td><td>{g.required}</td><td>{g.status==='pass'?'通过':g.status==='insufficient'?'证据不足':'未满足'}<br/><small>{g.reason}</small></td></tr>)}</tbody></table></div>
 {(r.state==='DRAFT'||r.state==='PAUSED')&&<label className="ns-live-confirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={e=>setConfirmed(e.target.checked)}/> 我确认在本工作区专用入口启用真实模型分流</label>}
 <div className="ns-lab-actions">{r.state==='DRAFT'&&<Button disabled={busy||!confirmed} onClick={()=>command('start')}>启用真实灰度入口</Button>}{r.state==='PAUSED'&&<Button disabled={busy||!confirmed||detail.running>0} onClick={()=>command('resume')}>重新核验身份后恢复</Button>}{(r.state==='ACTIVE'||r.state==='PROMOTED')&&<Button variant="outline" disabled={controlBusy||(busy&&activeOperation!=='live_canary_request')} onClick={()=>command('pause')}>暂停候选分流</Button>}{r.state==='ACTIVE'&&<Button disabled={busy||!detail.decision.allowed} onClick={()=>command('advance')}>门禁通过后推进候选比例</Button>}{!['DRAFT','ROLLED_BACK'].includes(r.state)&&<Button variant="outline" disabled={controlBusy||(busy&&activeOperation!=='live_canary_request')} onClick={()=>command('rollback')}>回滚到稳定版本</Button>}</div>
 <ul className="ns-lab-list">{detail.limitations.map(item=><li key={item}>{item}</li>)}</ul><JsonView value={r} title="冻结双臂身份、参数与状态哈希"/>
 </Surface>
 <Surface className="ns-lab-panel" role="region" aria-label="真实灰度专用会话"><h2>真实灰度专用会话</h2><p className="ns-lab-muted">每条输入独立完成一轮，由服务端按本阶段比例分配；不携带普通聊天历史。暂停或回滚后，此入口只调用稳定版本。请求与输出本机保存，每发布最多 1000 条。</p>
 <label className="ns-lab-field">发送到当前工作区真实灰度入口<textarea aria-label="真实灰度输入" value={prompt} disabled={busy||r.state==='DRAFT'} rows={4} maxLength={8000} onChange={e=>setPrompt(e.target.value)}/></label><Button disabled={busy||r.state==='DRAFT'||!prompt.trim()||detail.running>0} onClick={()=>void run({operation:'live_canary_request',workspace_id:workspace,id:r.id,prompt,idempotency_key:crypto.randomUUID()})}>{busy?'正在处理真实请求…':'发送真实灰度请求'}</Button>
 {requests.map(req=><article key={req.id} className="ns-live-request"><h3>#{req.sequence} · {req.arm==='stable'?'稳定侧':'候选侧'} · {req.status==='succeeded'?'成功':req.status==='running'?'执行中':req.status==='interrupted'?'中断':'失败'}</h3><p className="ns-lab-muted">阶段 {req.route_epoch} · {req.error_code||'真实 provider 路径'} · {req.status==='running'?'耗时待完成':`${(req.wall_ns/1e9).toFixed(3)} 秒端到端`}</p><p>{req.prompt}</p><pre>{req.output|| (req.status==='running'?'等待模型回答…':'未取得非空回答')}</pre>{req.output_truncated&&<p className="ns-lab-notice">输出达到生成或证据显示上限，不能视为完整回答。</p>}
 {req.status==='succeeded'&&<div className="ns-lab-actions">{(rated[req.id]||req.feedback_rating)?<p role="status">已保存本请求反馈：{(rated[req.id]||req.feedback_rating)==='good'?'可用':'不可用'}</p>:<><Button variant="outline" size="sm" disabled={busy} onClick={()=>void run({operation:'live_canary_feedback',workspace_id:workspace,id:r.id,request_id:req.id,rating:'good',note:'',idempotency_key:crypto.randomUUID()})}>此请求可用 #{req.sequence}</Button><Button variant="outline" size="sm" disabled={busy} onClick={()=>void run({operation:'live_canary_feedback',workspace_id:workspace,id:r.id,request_id:req.id,rating:'bad',note:'',idempotency_key:crypto.randomUUID()})}>此请求不可用 #{req.sequence}</Button></>}</div>}<JsonView value={req} title={`核对请求 #${req.sequence} 的路由与内容哈希`}/></article>)}
 {requestCursor&&<Button variant="outline" onClick={()=>void page('requests', async()=>{try{const page=await modelEngineering({operation:'list_live_canary_requests',workspace_id:workspace,id:r.id,cursor:requestCursor,limit:20});if(selection.current!==r.id)return;setRequests(old=>[...old,...page.requests.filter(item=>!old.some(saved=>saved.id===item.id))]);setRequestCursor(page.next_cursor)}catch(e){if(selection.current===r.id)setError(e)}})}>加载更早真实请求</Button>}
 </Surface>
 <Surface className="ns-lab-panel" role="region" aria-label="真实灰度事件证据"><h2>状态、自动暂停与回滚证据</h2>{events.map(event=><article key={event.sequence} className="ns-lab-record"><h3>#{event.sequence} · {event.command} · {event.from_state||'新建'} → {event.to_state}</h3><p>{event.reason} · {event.created_at}</p><p className="ns-lab-hash">事件 {event.hash}<br/>前序 {event.previous_hash||'首条事件'}<br/>门禁证据 {event.decision.evidence_hash||'不适用'}</p><JsonView value={event} title={`查看事件 #${event.sequence} 的完整门禁快照`}/></article>)}{eventAfter<r.event_sequence&&<Button variant="outline" onClick={()=>void loadEvents(r.id,epoch.current).catch(e=>{if(selection.current===r.id)setError(e)})}>加载后续真实事件</Button>}</Surface>
 </>}
 </div>;
}
