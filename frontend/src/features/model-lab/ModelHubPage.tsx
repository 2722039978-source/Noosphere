import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Cpu, Grid2X2, List, MoreHorizontal, Network, Plus } from 'lucide-react';
import { useBackend } from '@/hooks/useBackend';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { api, errMessage, type ModelConfig, type ModelDiagnostic } from '@/lib/api';
import { useChatStore, useChatPersistence } from '@/features/chat/chat-store';
import { activeWorkspaceSession } from '@/features/chat/chat-backup';
import { ModelIdentitySummary } from './ModelIdentitySummary';
import { resolveModelIdentity } from './model-identity';
import { modelStatus } from './model-status';
import { hubGenerationText, loadHubPerformance, type HubPerformance } from './hub-performance';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { modelEngineering } from '@/lib/model-engineering-client';
import type { EnvironmentSnapshot, ModelDiscovery, ModelRevision } from '@/lib/model-engineering-types';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { ModelForm } from '@/features/gateway/ModelForm';
import { useLocalEngines } from '@/features/gateway/local-engine';
import { localEngineForModel, localModelChoices, modelConnectionKey, modelIsOnline, modelChoiceStatus } from '@/features/gateway/local-model-match';
import { ConnectionDiagnostics } from '@/features/gateway/ConnectionDiagnostics';
import { ModelCapabilities } from '@/components/ModelCapabilities';
import { capabilityFor } from '@/lib/model-capabilities';
import { JsonView, LabError } from './shared';
import { HardwarePanel } from './HardwarePanel';
import { readHardware, hardwareCapacity } from './hardware-presentation';
import { canDiscoverModel, filterHubModels, matchingRevision, modelChatDestination, modelDeployment, primaryHubModel, type DeploymentFilter } from './hub-presentation';
import { Input } from '@/components/ui/input';
import { ModelSpacePage } from '@/components/workbench/ModelSpacePage';

/** Gateway configs are immediately usable; optional identity and hardware never gate chat. */
export function ModelHubPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { models: configs, modelsReady, modelsError, loadModels, deleteModel } = useBackend();
  const workspaceID = useWorkspaceStore(state => state.activeId);
  const projectPath = useWorkspaceStore(state => state.workspaces.find(w => w.id === state.activeId)?.project_path ?? '');
  const { engines } = useLocalEngines(projectPath, modelsReady);
  const sessions = useChatStore(state => state.sessions), activeID = useChatStore(state => state.activeId);
  const chatReady = useChatPersistence(state => state.ready), selectionPending = useChatStore(state => state.modelSelection);
  const currentSession = activeWorkspaceSession(sessions, activeID, workspaceID);
  const sessionBusy = currentSession?.messages.some(message => message.streaming);
  const workspaceDefault = useWorkspaceStore(state => state.workspaces.find(w => w.id === state.activeId)?.default_model_id ?? '');
  const [revisions, setRevisions] = useState<ModelRevision[]>([]), [environment, setEnvironment] = useState<EnvironmentSnapshot | null>(null);
  const [revisionCursor, setRevisionCursor] = useState('');
  const [metadataError, setMetadataError] = useState<unknown>(), [selectedID, setSelectedID] = useState('');
  const [filter, setFilter] = useState<DeploymentFilter>('all'), [query, setQuery] = useState('');
  const [sort, setSort] = useState<'name' | 'provider'>('name'), [view, setView] = useState<'list' | 'grid'>('grid');
  const [addOpen, setAddOpen] = useState(false), [detailsOpen, setDetailsOpen] = useState(false);
  const [editing, setEditing] = useState(false), [deleting, setDeleting] = useState<ModelConfig>();
  const [actionError, setActionError] = useState(''), [actionStatus, setActionStatus] = useState(''), [busy, setBusy] = useState(false);
  const [diagnosticTarget, setDiagnosticTarget] = useState<ModelConfig>();
  const [diagnostic, setDiagnostic] = useState<ModelDiagnostic>();
  const [diagnosticError, setDiagnosticError] = useState('');
  const [checks, setChecks] = useState<Record<string,string>>({});
  const checkEpoch = useRef<Record<string,number>>({});
  const [performanceState, setPerformanceState] = useState<{key:string; data:HubPerformance|null; loading:boolean; error:string}>({key:'',data:null,loading:false,error:''});
  const returnFocus = useRef<HTMLElement | null>(null), cancelDelete = useRef<HTMLButtonElement>(null), addTrigger = useRef<HTMLButtonElement>(null);
  const formGeneration = useRef(0), deleteGeneration = useRef(0);
  const versions = useRef<HTMLDetailsElement>(null);
  const preferred = primaryHubModel(configs, workspaceDefault);
  const model = currentSession?.modelId ? configs.find(item => item.id === currentSession.modelId) : preferred;
  const detailModel = configs.find(item => item.id === selectedID) ?? model;
  const revision = model ? matchingRevision(model, revisions) : undefined;
  const performanceKey = `${workspaceID}:${revision?.id ?? ''}`;
  const performance = performanceState.key === performanceKey ? performanceState.data : null;
  const performanceLoading = Boolean(revision && (performanceState.key !== performanceKey || performanceState.loading));
  const performanceError = performanceState.key === performanceKey ? performanceState.error : '';
  const identity = model ? resolveModelIdentity(model) : null;
  const status = model ? modelStatus(model, checks[model.id],Boolean(sessionBusy && currentSession?.modelId === model.id)) : null;
  const visible = useMemo(() => filterHubModels(configs, filter, query, sort), [configs, filter, query, sort]);
  const localChoices = useMemo(() => localModelChoices(configs, engines), [configs, engines]);
  const discovered = localChoices.filter(item => !item.config);
  const discoveredVisible = filter === 'api' ? [] : discovered.filter(item =>
    [item.name, item.target.model_name, item.target.provider].join(' ').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => (sort === 'provider' ? a.target.provider.localeCompare(b.target.provider) : 0) || a.name.localeCompare(b.name));
  const hardware = readHardware(environment?.hardware);
  const primaryGPU = hardware?.gpus.find(gpu => gpu.total_vram_bytes) ?? hardware?.gpus[0];
  const epoch = useRef(0);
  useEffect(() => { void loadModels(); }, [loadModels]);
  useEffect(() => {
    const controller = new AbortController();
    setPerformanceState({key:performanceKey,data:null,loading:Boolean(revision),error:''});
    if (revision) void loadHubPerformance(workspaceID,revision,controller.signal)
      .then(data => {if(!controller.signal.aborted)setPerformanceState({key:performanceKey,data,loading:false,error:''});})
      .catch(error => {if(!controller.signal.aborted)setPerformanceState({key:performanceKey,data:null,loading:false,error:errMessage(error)});});
    return () => controller.abort();
  }, [workspaceID,revision,performanceKey]);
  useEffect(() => { if (chatReady && currentSession && !selectionPending) void useChatStore.getState().syncModel(currentSession.id); }, [chatReady, currentSession?.id, workspaceID, selectionPending]);
  const restoreFocus = (event: Event) => { event.preventDefault(); (returnFocus.current?.isConnected ? returnFocus.current : addTrigger.current)?.focus({preventScroll:true}); };
  const closeDetails = () => {formGeneration.current++;setDetailsOpen(false);};
  const closeAdd = () => {formGeneration.current++;setAddOpen(false);};
  const openAdd = (trigger: HTMLElement) => {returnFocus.current=trigger;formGeneration.current++;setAddOpen(true);};
  const closeDelete = () => {deleteGeneration.current++;setDeleting(undefined);};
  const openDetails = (item?: ModelConfig, edit = false, trigger?: HTMLElement | null) => { if(trigger) returnFocus.current=trigger; formGeneration.current++;setSelectedID(item?.id ?? ''); setEditing(edit); setDetailsOpen(true); };
  const clearCheck = (id:string) => {checkEpoch.current[id]=(checkEpoch.current[id]??0)+1;setChecks(old=>{const next={...old};delete next[id];return next;});};
  const useModel = async (item: ModelConfig) => {
    if (busy || selectionPending || item.enabled === false || sessionBusy || !chatReady) return;
    const engine = localEngineForModel(engines, item);
    if (engine && !modelIsOnline(localChoices.find(choice => choice.key === modelConnectionKey(item)))) {
      navigate(modelChatDestination(item));
      return;
    }
    setActionError(''); setActionStatus('');
    const store=useChatStore.getState();
    const target = activeWorkspaceSession(store.sessions,store.activeId,workspaceID);
    if (target) store.setActive(target.id);
    else store.newSession();
    if (await useChatStore.getState().setModel(item.id)) {setChecks(old=>({...old,[item.id]:'已验证 · 连接成功'}));setActionStatus(`当前会话已切换到 ${item.name || item.model_name}`);}
    else {clearCheck(item.id);setActionError(useChatStore.getState().modelSelectionError || '模型切换未完成，请重试');}
  };
  const setDefault = async (item: ModelConfig, scope:'workspace'|'global') => {
    if(busy)return;setBusy(true);setActionError('');setActionStatus('');
    try { await api.selectModel({scope,workspace_id:workspaceID,session_id:'',model_id:item.id});setActionStatus(`${scope==='workspace'?'工作区':'全局'}默认模型已更新；已有会话绑定保持不变`);await Promise.all([loadModels(),useWorkspaceStore.getState().refresh()]); }
    catch(error){setActionError(errMessage(error));}finally{setBusy(false);}
  };
  const testConnection = async (item: ModelConfig) => {
    if(busy)return;setBusy(true);setChecks(old=>({...old,[item.id]:'正在测试连接…'}));
    setDiagnosticTarget(item); setDiagnostic(undefined); setDiagnosticError('');
    const generation=checkEpoch.current[item.id]??0;
    try {const result=await api.testModel(item.id);if(generation===(checkEpoch.current[item.id]??0)) {setDiagnostic(result);setChecks(old=>({...old,[item.id]:result.status==='ok'?'已验证 · 连接成功':`连接失败：${result.error || result.code || '无法验证'}`}));}}
    catch(error) {if(generation===(checkEpoch.current[item.id]??0)) {setDiagnosticError(errMessage(error));setChecks(old=>({...old,[item.id]:`连接失败：${errMessage(error)}`}));}}finally{setBusy(false);}
  };
  const removeModel = async () => {
    if(!deleting||busy)return;setBusy(true);setActionError('');
    const generation=deleteGeneration.current,target=deleting;
    try {await deleteModel(target.id);clearCheck(target.id);if(generation===deleteGeneration.current)closeDelete();setActionStatus('模型配置已删除；已有会话将明确显示模型不可用');}
    catch(error){setActionError(errMessage(error));}finally{setBusy(false);}
  };
  useEffect(() => {
    const generation = ++epoch.current;
    void modelEngineering({ operation: 'list_models', limit: 100 }).then(result => { if (epoch.current === generation) { setRevisions(result.models); setRevisionCursor(result.next_cursor); } }).catch(error => { if (epoch.current === generation) setMetadataError(error); });
    void modelEngineering({ operation: 'environment' }).then(result => { if (epoch.current === generation) setEnvironment(result.environment); }).catch(error => { if (epoch.current === generation) setMetadataError(error); });
    return () => { epoch.current++; };
  }, []);
  useEffect(() => {
    const search = document.getElementById('hub-model-search');
    if (location.hash === '#hub-model-search') search?.focus();
    const shortcut = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || (event.target as HTMLElement).closest('input,textarea,select,[contenteditable=true],[role=dialog]')) return;
      event.preventDefault(); search?.focus();
    };
    window.addEventListener('keydown', shortcut); return () => window.removeEventListener('keydown', shortcut);
  }, [location.hash]);
  const versionRoute = location.hash === '#model-versions';
  useEffect(() => {
    const panel = versions.current;
    if (!versionRoute || !panel) return;
    panel.open = true;
    panel.scrollIntoView({ block: 'nearest' });
    panel.querySelector('summary')?.focus({ preventScroll: true });
  }, [location.key, versionRoute]);
  const loadMoreRevisions = async () => {
    const generation = epoch.current;
    const result = await modelEngineering({ operation: 'list_models', cursor: revisionCursor, limit: 100 });
    if (epoch.current !== generation) return;
    setRevisions(old => [...old, ...result.models.filter(item => !old.some(existing => existing.id === item.id))]);
    setRevisionCursor(result.next_cursor);
  };
  const counts = { all: configs.length + discovered.length, local: configs.filter(m => modelDeployment(m) === 'local').length + discovered.length, api: configs.filter(m => modelDeployment(m) === 'api').length };
  const localModel = configs.find(item => canDiscoverModel(item) && modelDeployment(item) === 'local');
  const localRevision = localModel && matchingRevision(localModel, revisions);
  const formTicket=formGeneration.current, editedID=detailModel?.id;
  const missingPerformanceReason = !model ? '尚未配置模型；暂无测评数据。' : !canDiscoverModel(model) ? `${capabilityFor(model, 'native_evaluation')?.reason || '原生测评能力未知，请刷新连接信息。'} 暂无测评数据。` : revision ? '此精确版本暂无真实测评数据；可在实验页发起测评。' : '尚未注册精确模型版本；暂无测评数据。';
  return <ModelSpacePage title="API 连接" actions={
    <Button ref={addTrigger} size="sm" onClick={event => openAdd(event.currentTarget)}>
      <Plus aria-hidden="true" />手动配置
    </Button>
  }>
    {actionError && <p role="alert" className="wrap-anywhere text-label text-signal">{actionError}</p>}
    {(actionStatus || selectionPending) && <p role="status" className="text-label text-text-2">
      {selectionPending ? '正在验证模型连接，确认后切换目标会话…' : actionStatus}
    </p>}

    <section aria-labelledby="hub-catalog-title" className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 id="hub-catalog-title" className="text-ui font-semibold">模型连接</h2>
        <div className="ns-well flex flex-wrap items-center gap-1 rounded-control border border-border-seam p-1" role="group" aria-label="部署方式筛选">
          {([['all', '全部'], ['local', '本地'], ['api', 'API']] as const).map(([value, label]) => (
            <Button key={value} type="button" variant="ghost" size="sm" aria-pressed={filter === value} onClick={() => setFilter(value)}
              className="aria-pressed:ns-key aria-pressed:bg-surface-card aria-pressed:text-amber-ink">
              {label}<span className="font-mono text-meta text-text-3">{counts[value]}</span>
            </Button>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input id="hub-model-search" type="search" value={query} onChange={event => setQuery(event.target.value)}
          className="min-w-0 flex-[1_1_15rem]" placeholder="搜索模型名称或协议…" aria-label="搜索模型" />
        <select aria-label="模型排序" className="ns-model-select !w-auto" value={sort} onChange={event => setSort(event.target.value as 'name' | 'provider')}>
          <option value="name">按模型名称</option><option value="provider">按接入协议</option>
        </select>
        <div className="ns-well flex gap-1 rounded-control border border-border-seam p-1" role="group" aria-label="模型视图">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="网格视图" aria-pressed={view === 'grid'} className="aria-pressed:bg-surface-card aria-pressed:text-amber-ink" onClick={() => setView('grid')}><Grid2X2 aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="icon-sm" aria-label="列表视图" aria-pressed={view === 'list'} className="aria-pressed:bg-surface-card aria-pressed:text-amber-ink" onClick={() => setView('list')}><List aria-hidden="true" /></Button>
        </div>
      </div>
      {modelsError && <div role="alert" className="flex flex-wrap items-center gap-2 text-label text-signal">
        模型连接读取失败。{modelsError}
        <Button type="button" variant="outline" size="sm" onClick={() => void loadModels()}>重试</Button>
      </div>}
      <div className={view === 'grid'
        ? 'ns-hub-models is-grid grid min-w-0 gap-3 sm:grid-cols-2'
        : 'ns-hub-models is-list ns-shell divide-y divide-border-soft rounded-panel border border-border-seam'}>
        {visible.map(item => (
          <HubModelRow key={item.id} model={item} revision={matchingRevision(item, revisions)} card={view === 'grid'}
            defaultLabel={item.id === workspaceDefault ? '工作区默认' : item.is_default ? '全局默认' : ''}
            selected={currentSession?.modelId === item.id} disabled={busy || !!selectionPending || !!sessionBusy || !chatReady}
            running={Boolean(sessionBusy && currentSession?.modelId === item.id)} check={checks[item.id]}
            onUse={() => void useModel(item)} onDetails={trigger => openDetails(item, false, trigger)}
            onEdit={trigger => openDetails(item, true, trigger)} onTest={trigger => {
              returnFocus.current = trigger; void testConnection(item);
            }} onDefault={scope => void setDefault(item, scope)} onDelete={trigger => {
              returnFocus.current = trigger; deleteGeneration.current++; setDeleting(item);
            }} />
        ))}
        {discoveredVisible.map(item => (
          <article key={item.key} className={modelRowClass(view === 'grid')}>
            <div className="grid min-w-0 gap-1">
              <h3 className="flex min-w-0 items-center gap-2 text-ui font-semibold"><Cpu aria-hidden="true" className="size-4 shrink-0 text-optics-ink" /><span className="min-w-0 wrap-anywhere">{item.name}</span></h3>
              <p className="wrap-anywhere font-mono text-meta text-text-3">{item.target.model_name}</p>
            </div>
            <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-label text-text-2">
              <Badge variant="info">本地</Badge>
              {item.engine?.name && <span className="wrap-anywhere">{item.engine.name}</span>}
              <Badge variant={modelIsOnline(item) ? 'info' : 'outline'} className="rounded-pill">{modelChoiceStatus(item)}</Badge>
            </p>
            <Button asChild variant="outline" size="sm" className="w-fit">
              <Link to={'/models/local?target=' + encodeURIComponent(item.key)}>设置并使用</Link>
            </Button>
          </article>
        ))}
        {!visible.length && !discoveredVisible.length && <div className="ns-well col-span-full flex flex-wrap items-center gap-2 rounded-panel border border-border-seam px-3 py-4 text-ui text-text-3" role="status">
          {!modelsReady ? '正在读取模型连接…' : configs.length ? '没有匹配的模型。' : '暂无模型连接。'}
          {configs.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={() => { setFilter('all'); setQuery(''); }}>清除筛选</Button>}
        </div>}
      </div>
    </section>

    <details className="ns-model-details">
      <summary>当前模型与性能</summary>
      <section className="ns-hub-feature grid min-w-0 gap-3 px-3 pb-3" aria-label="主模型">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="wrap-anywhere text-ui font-semibold">{model?.name || model?.model_name ||
            (currentSession?.modelId ? '当前会话模型不可用' : modelsReady ? '尚未选择模型' : '正在读取模型连接…')}</h2>
          {model && <div className="flex flex-wrap gap-2">
            {model.enabled !== false
              ? <Button asChild size="sm" variant="outline"><Link to={modelChatDestination(model)}>开始对话</Link></Button>
              : <Button size="sm" variant="outline" onClick={event => openDetails(model, true, event.currentTarget)}>编辑已停用连接</Button>}
            <Button size="sm" variant="ghost" onClick={event => openDetails(model, false, event.currentTarget)} aria-label="查看主模型详情">查看详情</Button>
          </div>}
        </div>
        {model && <>
          <ModelCapabilities model={model} compact />
          <dl className="grid grid-cols-2 gap-3 border-t border-border-soft pt-3 text-label sm:grid-cols-4 [&_dt]:text-text-3">
            <div><dt>当前上下文</dt><dd>{model.context_length ? <code>{model.context_length.toLocaleString()} tokens</code> : '未提供'}</dd></div>
            <div><dt>参数量</dt><dd>{revision?.parameter_size || model.metadata?.parameter_size || '未提供'}</dd></div>
            <div><dt>量化</dt><dd>{revision?.quantization || model.metadata?.quantization || (identity?.deployment === 'api' ? '不适用' : '未提供')}</dd></div>
            <div><dt>状态</dt><dd title={status?.detail}>{status?.label}</dd></div>
            <div><dt>生成速度</dt><dd>{performanceLoading ? '正在读取…' : performanceError ? '读取失败'
              : performance ? <code>{hubGenerationText(performance)}</code> : hubGenerationText(null)}</dd></div>
            <div><dt>首 token 延迟</dt><dd title={performance?.ttftMissingReason}>{performance?.ttft != null ? <code>{(performance.ttft / 1e9).toFixed(2)} s</code> : '未采集'}</dd></div>
            {identity?.deployment === 'local' && <>
              <div><dt>本机显存总容量</dt><dd>{primaryGPU?.total_vram_bytes ? <code>{(primaryGPU.total_vram_bytes / 1024 ** 3).toFixed(1)} GiB</code> : '未采集'}</dd></div>
              <div><dt>本机已安装内存</dt><dd>{hardware?.memory.installed_bytes ? <code>{(hardware.memory.installed_bytes / 1024 ** 3).toFixed(0)} GiB</code> : '未采集'}</dd></div>
            </>}
          </dl>
          {performanceError ? <p role="alert" className="text-label text-signal">{performanceError}</p>
            : performance ? <p className="text-label text-text-2">{performance.note} <Link className="underline underline-offset-4" to={'/models/reports/' + encodeURIComponent(performance.reportID)}>查看报告</Link>
              {performance.ttftMissingReason && <><br />{performance.ttftMissingReason}</>}
            </p> : !performanceLoading && <p className="text-label text-text-3">{missingPerformanceReason}</p>}
        </>}
      </section>
    </details>

    {(localModel || versionRoute) && <details ref={versions} id="model-versions" className="ns-model-details">
      <summary>本地版本与测评</summary>
      {localModel ? <div className="flex flex-wrap gap-2 px-3 pb-3">
        <Button size="sm" variant="outline" onClick={event => openDetails(localModel, false, event.currentTarget)}>{localRevision ? '核对已注册版本' : '注册本地版本'}</Button>
        {localRevision && <Button asChild size="sm" variant="outline"><Link to={'/models/lab?model=' + encodeURIComponent(localRevision.id)}>开始首次测评</Link></Button>}
      </div> : <div className="grid justify-items-start gap-2 px-3 pb-3 text-label text-text-2">
        <p>{modelsReady ? '暂无支持测评的本地连接。请先连接本地模型。' : '正在读取模型连接…'}</p>
        <Button asChild size="sm" variant="outline"><Link to="/models/local">前往本地模型</Link></Button>
      </div>}
    </details>}

    <Dialog open={addOpen} onOpenChange={open => { if (!open) closeAdd(); }}>
      <DialogContent onCloseAutoFocus={restoreFocus} className="max-w-2xl">
        <DialogTitle>手动配置模型</DialogTitle>
        <DialogDescription className="sr-only">填写模型连接信息。</DialogDescription>
        {addOpen && <ModelForm key={formTicket} onSaved={() => { if (formTicket === formGeneration.current) closeAdd(); }} onCancel={closeAdd} />}
      </DialogContent>
    </Dialog>
    <Dialog open={!!diagnosticTarget} onOpenChange={open => { if (!open) setDiagnosticTarget(undefined); }}>
      <DialogContent className="max-w-2xl" onCloseAutoFocus={restoreFocus}>
        <DialogTitle>连接诊断</DialogTitle>
        <DialogDescription>{diagnosticTarget?.name} · {diagnosticTarget?.model_name}</DialogDescription>
        {busy && <p role="status" className="text-ui text-text-2">正在验证服务、模型与推理…</p>}
        {diagnostic && <ConnectionDiagnostics result={diagnostic} />}
        {diagnosticError && <p role="alert" className="text-label text-signal">{diagnosticError}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy} variant="outline" onClick={() => { if (diagnosticTarget) void testConnection(diagnosticTarget); }}>重试</Button>
          <Button size="sm" disabled={busy} variant="outline" onClick={() => { setDiagnosticTarget(undefined); openDetails(diagnosticTarget, true); }}>编辑配置</Button>
          {diagnosticTarget && localEngineForModel(engines, diagnosticTarget) && <Button asChild size="sm" variant="outline">
            <Link to={'/models/local?model=' + encodeURIComponent(diagnosticTarget.id)}>启动模型</Link>
          </Button>}
        </div>
      </DialogContent>
    </Dialog>
    <Dialog open={detailsOpen} onOpenChange={open => { if (!open) closeDetails(); }}>
      <DialogContent onCloseAutoFocus={restoreFocus} className="max-w-2xl">
        <DialogTitle>{editing ? '编辑模型' : detailModel?.name || '模型详情'}</DialogTitle>
        <DialogDescription>{editing ? '编辑连接配置。' : '查看连接、模型版本和硬件信息。'}</DialogDescription>
        {detailsOpen && (editing && detailModel
          ? <ModelForm key={detailModel.id + '-' + formTicket} initial={detailModel} onSaved={() => {
              if (editedID) clearCheck(editedID);
              if (formTicket === formGeneration.current) closeDetails();
            }} onCancel={closeDetails} />
          : <>
            <ModelIdentityDetails key={detailModel?.id ?? 'none'} configs={configs} initialID={detailModel?.id ?? ''}
              revisions={revisions} revisionCursor={revisionCursor} onLoadMore={loadMoreRevisions}
              onRegistered={item => setRevisions(old => [item, ...old.filter(model => model.id !== item.id)])} />
            <LabError error={metadataError} />
            <HardwarePanel environment={environment} load={false} />
          </>)}
      </DialogContent>
    </Dialog>
    <Dialog open={!!deleting} onOpenChange={open => { if (!open) closeDelete(); }}>
      <DialogContent role="alertdialog" onCloseAutoFocus={restoreFocus} onOpenAutoFocus={event => { event.preventDefault(); cancelDelete.current?.focus(); }}>
        <DialogTitle>删除模型配置？</DialogTitle>
        <DialogDescription>将删除「{deleting?.name}」的连接配置。使用该配置的会话需要重新选择模型。</DialogDescription>
        <div className="flex justify-end gap-2">
          <Button ref={cancelDelete} variant="outline" onClick={closeDelete}>取消</Button>
          <Button disabled={busy} onClick={() => void removeModel()}>确认删除</Button>
        </div>
      </DialogContent>
    </Dialog>
  </ModelSpacePage>;
}

function modelRowClass(card: boolean) {
  return 'ns-hub-model-row grid min-w-0 items-start gap-3 px-4 py-3 text-ui data-[selected=true]:ns-lightguide ' + (card
    ? 'ns-card grid-rows-[auto_1fr_auto] rounded-panel border border-border-seam data-[selected=true]:border-amber-edge'
    : 'sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]');
}

function HubModelRow({ model, revision, card, defaultLabel, selected, disabled, running, check,
  onUse, onDetails, onEdit, onTest, onDefault, onDelete }: {
  model: ModelConfig;
  revision?: ModelRevision;
  card: boolean;
  defaultLabel: string;
  selected: boolean;
  disabled: boolean;
  running: boolean;
  check?: string;
  onUse: () => void;
  onDetails: (trigger: HTMLElement | null) => void;
  onEdit: (trigger: HTMLElement | null) => void;
  onTest: (trigger: HTMLElement | null) => void;
  onDefault: (scope: 'workspace' | 'global') => void;
  onDelete: (trigger: HTMLElement | null) => void;
}) {
  const more = useRef<HTMLButtonElement>(null);
  const openingDialog = useRef(false);
  const openDialog = (open: (trigger: HTMLElement | null) => void) => {
    openingDialog.current = true;
    open(more.current);
  };
  const identity = resolveModelIdentity(model);
  const status = modelStatus(model, check, running);
  const name = model.name || model.model_name;
  let endpoint = model.base_url;
  try { endpoint = new URL(model.base_url).host; } catch { /* Keep the configured address. */ }
  const parameters = revision?.parameter_size || model.metadata?.parameter_size;
  const quantization = revision?.quantization || model.metadata?.quantization;
  const context = model.context_length || model.metadata?.context_length;
  const Icon = identity.deployment === 'local' ? Cpu : Network;
  const statusTone = status.state === 'failed' ? 'err' : status.state === 'verified' ? 'info'
    : status.state === 'running' || status.state === 'checking' ? 'warn' : 'outline';
  return <article className={modelRowClass(card)} data-selected={selected}>
    <div className="grid min-w-0 gap-2">
      <button type="button" className="flex w-fit max-w-full items-center gap-2 rounded-control text-left font-semibold underline-offset-4 hover:underline"
        onClick={event => onDetails(event.currentTarget)} aria-label={'查看模型 ' + name}>
        <Icon aria-hidden="true" className="size-4 shrink-0 text-optics-ink" /><span className="min-w-0 wrap-anywhere">{name}</span>
      </button>
      <p className="wrap-anywhere font-mono text-meta text-text-3">{model.model_name}</p>
      {(defaultLabel || parameters || quantization || context) && <p className="flex flex-wrap gap-1.5">
        {defaultLabel && <Badge variant="warn">{defaultLabel}</Badge>}
        {parameters && <Badge variant="outline" className="max-w-full whitespace-normal wrap-anywhere font-mono">{parameters}</Badge>}
        {quantization && <Badge variant="outline" className="max-w-full whitespace-normal wrap-anywhere font-mono">{quantization}</Badge>}
        {!!context && <Badge variant="outline" className="font-mono">{context.toLocaleString()} tokens</Badge>}
      </p>}
    </div>
    <div className="grid min-w-0 gap-1">
      <p className="wrap-anywhere text-label text-text-2">{identity.label}
        {identity.family !== '未提供' && identity.family !== identity.provider && <> · {identity.family}</>}
      </p>
      {endpoint && <p className="wrap-anywhere font-mono text-meta text-text-3" title={model.base_url}>{endpoint}</p>}
      <div className="flex min-w-0 flex-wrap items-center gap-1.5" role={check ? 'status' : undefined}>
        {selected && <Badge variant="warn">当前会话</Badge>}
        <Badge variant={statusTone} className="max-w-full whitespace-normal wrap-anywhere rounded-pill" title={status.detail}>
          <span aria-hidden="true" className="size-1.5 shrink-0 rounded-dot bg-current" />{check || status.label}
        </Badge>
      </div>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-1">
      <Button type="button" size="sm" variant={selected ? 'secondary' : 'outline'} disabled={disabled || model.enabled === false || selected}
        onClick={onUse}>{selected ? '当前使用' : '使用'}</Button>
      <DropdownMenu onOpenChange={open => { if (open) openingDialog.current = false; }}>
        <DropdownMenuTrigger asChild>
          <Button ref={more} type="button" variant="ghost" size="icon-sm" aria-label={name + ' 更多操作'}><MoreHorizontal aria-hidden="true" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={event => { if (openingDialog.current) event.preventDefault(); }}>
          <DropdownMenuItem onSelect={() => openDialog(onDetails)}>模型详情</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => openDialog(onEdit)}>编辑配置</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled || model.enabled === false} onSelect={() => openDialog(onTest)}>测试连接</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={disabled || model.enabled === false} onSelect={() => onDefault('workspace')}>设为工作区默认</DropdownMenuItem>
          <DropdownMenuItem disabled={disabled || model.enabled === false} onSelect={() => onDefault('global')}>设为全局默认</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => openDialog(onDelete)}>删除模型</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  </article>;
}

function ModelIdentityDetails({ configs, initialID, revisions, revisionCursor, onLoadMore, onRegistered }: { configs: ModelConfig[]; initialID: string; revisions: ModelRevision[]; revisionCursor: string; onLoadMore: () => Promise<void>; onRegistered: (model: ModelRevision) => void }) {
  const [id, setID] = useState(initialID), [discovery, setDiscovery] = useState<ModelDiscovery | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<unknown>();
  const [registered, setRegistered] = useState<ModelRevision | null>(null);
  const epoch = useRef(0), selected = useRef(id); selected.current = id;
  useEffect(() => () => { epoch.current++; }, []);
  const config = configs.find(item => item.id === id);
  const savedRevision = registered ?? (config && matchingRevision(config, revisions));
  const discover = async () => { if (busy || !id) return; const generation = epoch.current, requestID = id; setBusy(true); setError(undefined); setDiscovery(null); setRegistered(null); try { const result = await modelEngineering({ operation: 'discover', gateway_model_id: id }); if (generation === epoch.current && selected.current === requestID) setDiscovery(result); } catch (e) { if (generation === epoch.current) setError(e); } finally { if (generation === epoch.current) setBusy(false); } };
  const register = async (hash: string) => { if (busy) return; const generation = epoch.current; setBusy(true); setError(undefined); setRegistered(null); try { const result = await modelEngineering({ operation: 'register_model', gateway_model_id: id, discovered_identity_hash: hash }); if (generation === epoch.current) { onRegistered(result); setRegistered(result); } } catch (e) { if (generation === epoch.current) setError(e); } finally { if (generation === epoch.current) setBusy(false); } };
  const more = async () => { if (busy || !revisionCursor) return; const generation = epoch.current; setBusy(true); setError(undefined); try { await onLoadMore(); } catch (e) { if (generation === epoch.current) setError(e); } finally { if (generation === epoch.current) setBusy(false); } };
  return <section className="grid min-w-0 gap-3" aria-label="模型身份与版本">
    {config && <><ModelIdentitySummary model={config} /><ModelCapabilities model={config} /></>}
    <h2 className="border-t border-border-soft pt-3 text-ui font-semibold">模型版本</h2>
    <LabError error={error} />
    <label className="ns-model-field">连接
      <select className="ns-model-select" value={id} disabled={busy} onChange={event => {
        setID(event.target.value); setDiscovery(null); setRegistered(null);
      }}>
        {configs.map(item => <option key={item.id} value={item.id}>{item.name} · {item.provider}</option>)}
      </select>
    </label>
    {config && <p className="wrap-anywhere font-mono text-meta text-text-3">{config.model_name} · {config.base_url}</p>}
    {config && canDiscoverModel(config)
      ? <Button size="sm" className="w-fit" variant="outline" disabled={busy} onClick={() => void discover()}>
          {busy ? '正在读取模型身份…' : '发现模型版本'}
        </Button>
      : <p className="text-label text-text-3">{capabilityFor(config, 'native_evaluation')?.reason || '原生测评能力未知，请刷新连接信息或检查后端版本。'}</p>}
    {discovery && <div className="grid gap-2 text-label">
      <p>运行时 <code>{discovery.engine_version}</code></p>
      {!discovery.models.length && <p className="text-text-3">未发现本地模型。</p>}
      {discovery.models.map(item => <article className="grid gap-2 rounded-panel border border-border-soft bg-bg-panel p-3" key={item.metadata_hash}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="wrap-anywhere font-semibold">{item.name}</h3>
          <Button size="sm" disabled={busy || !item.local_verified || !!item.ineligibility_reason} onClick={() => void register(item.metadata_hash)}>注册此版本</Button>
        </div>
        <p className="text-text-2">{item.parameter_size || '参数量未知'} · {item.quantization || '量化未知'} · <code>{hardwareCapacity(item.size_bytes)}</code></p>
        {item.ineligibility_reason && <p className="text-text-3">{item.ineligibility_reason}</p>}
        <JsonView value={item} title="模型身份、能力及限制" />
      </article>)}
    </div>}
    {!busy && !error && savedRevision && <p className="text-label text-text-2" role="status">已注册 {savedRevision.model_name}。
      <Link className="underline underline-offset-4" to={'/models/lab?model=' + encodeURIComponent(savedRevision.id)}>检查环境并开始测评</Link>
    </p>}
    <details className="ns-model-details">
      <summary>已注册版本（{revisions.length}）</summary>
      <div className="grid gap-2 px-3 pb-3">
        {revisions.map(item => <JsonView key={item.id} value={item} title={item.model_name} />)}
        {!revisions.length && <p className="text-label text-text-3">暂无版本记录。</p>}
        {revisionCursor && <Button variant="outline" size="sm" className="w-fit" disabled={busy} onClick={() => void more()}>
          {busy ? '正在加载版本…' : '加载更多版本'}
        </Button>}
      </div>
    </details>
  </section>;
}
