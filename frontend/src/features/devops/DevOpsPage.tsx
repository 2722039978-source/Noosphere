import { tr, localizeLabels } from '../../lib/language.ts';
import { useId, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pause, Play, RefreshCw } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { moduleName, moduleState } from '@/components/module-meta';
import { Button } from '@/components/ui/button';
import { StatusDot } from '@/components/ui/status-dot';
import { EmptyState } from '@/components/workbench/EmptyState';
import { ModelSpacePage } from '@/components/workbench/ModelSpacePage';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { useLocalEngines } from '@/features/gateway/local-engine';
import { localEngineName } from '@/features/gateway/local-model-match';
import { readHardware } from '@/features/model-lab/hardware-presentation';
import { useBackend } from '@/hooks/useBackend';
import { api, errMessage, type LocalEngine, type SystemMetrics } from '@/lib/api';
import { modelEngineering } from '@/lib/model-engineering-client';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { DiagnosticAgentPanel } from './DiagnosticAgentPanel';
import { capacity, readMetric, ResourceMeter, RuntimeMetrics } from './RuntimeMetrics';

const hostMetricsKey = ['runtime-host-metrics'] as const;
const engineState: Record<LocalEngine['state'], string> = localizeLabels({
  missing: '未发现', stopped: '未启动', starting: '启动中', online: '运行中', unavailable: '不可用',
});

interface Diagnosis {
  ai_diagnosis?: string;
  tools?: Record<string, { success?: boolean; output?: string; error?: string }>;
}

export function DevOpsPage() {
  const [search] = useSearchParams();
  const diagnostics = search.get('view') === 'diagnostics';
  const nextView = new URLSearchParams(search);
  if (diagnostics) nextView.delete('view');
  else nextView.set('view', 'diagnostics');

  return <ModelSpacePage title={tr("运行状态")} actions={
    <Button asChild variant="outline">
      <Link to={{ search: nextView.toString() }}>{diagnostics ? tr("返回运行状态") : tr("诊断工具")}</Link>
    </Button>
  }>
    {diagnostics ? <RuntimeDiagnostics /> : <RuntimeMonitor />}
  </ModelSpacePage>;
}

function RuntimeMonitor() {
  const sectionId = useId();
  const { metrics: initial } = useBackend();
  const queryClient = useQueryClient();
  const [automatic, setAutomatic] = useState(true);
  const host = useQuery({
    queryKey: hostMetricsKey,
    queryFn: api.metrics,
    initialData: initial ?? undefined,
    initialDataUpdatedAt: 0,
    enabled: automatic,
    refetchInterval: automatic ? 5000 : false,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const timestamp = host.data?.timestamp;
  const displayTime = timestamp && Number.isFinite(Date.parse(timestamp))
    ? new Date(timestamp).toLocaleTimeString([], { hour12: false }) : undefined;

  function toggleSampling() {
    if (automatic) void queryClient.cancelQueries({ queryKey: hostMetricsKey, exact: true });
    setAutomatic(value => !value);
  }

  return <>
    <section className="ns-card grid min-w-0 gap-3 rounded-panel border border-border-seam p-4" aria-labelledby={sectionId}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1">
          <h2 id={sectionId} className="text-view font-semibold">{tr("系统资源")}</h2>
          <p className="flex flex-wrap gap-x-3 text-label text-text-3">
            <span className="text-text-2" data-testid="metrics-sampling-state" data-paused={!automatic}>{automatic ? tr("自动更新") : tr("已暂停更新")}</span>
            <span className="text-text-2" data-testid="metrics-updated-at">{displayTime ? <>{tr("更新于")} <time className="font-mono" dateTime={timestamp}>{displayTime}</time></> : tr("等待采样")}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" type="button" aria-label={automatic ? tr("暂停自动采样") : tr("恢复自动采样")} onClick={toggleSampling}>
            {automatic ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}{automatic ? tr("暂停采样") : tr("恢复采样")}
          </Button>
          <Button variant="outline" size="sm" type="button" aria-label={tr("手动刷新系统指标")} disabled={host.isFetching} onClick={() => void host.refetch()}>
            <RefreshCw aria-hidden="true" />{host.isFetching ? tr("刷新中…") : tr("手动刷新")}
          </Button>
        </div>
      </div>
      {host.isError && <p role="alert" className="text-label text-signal">
        {tr("系统采样失败")}{host.data ? tr("，保留上次记录") : ''}。{errMessage(host.error)}
      </p>}
      <RuntimeMetrics sample={host.data} />
    </section>
    <GraphicsMemory sample={host.data} />
    <RuntimeProcesses />
  </>;
}

function GraphicsMemory({ sample }: { sample?: SystemMetrics }) {
  const id = useId();
  const hardware = useQuery({
    queryKey: ['runtime-hardware-inventory'],
    queryFn: () => modelEngineering({ operation: 'environment' }),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const gpus = readHardware(hardware.data?.environment?.hardware)?.gpus ?? [];
  const free = readMetric(sample, 'available_vram_bytes');
  const total = gpus.length === 1 ? gpus[0].total_vram_bytes : undefined;
  const availablePercent = typeof total === 'number' && total > 0 && free !== undefined && free <= total
    ? free / total * 100 : undefined;

  return <section aria-labelledby={id} className="ns-card grid min-w-0 gap-2 rounded-panel border border-border-seam p-4">
    <h2 id={id} className="text-view font-semibold">{tr("显存")}</h2>
    <p className="text-label text-text-2">
      {free === undefined ? tr("实时占用未提供。") : <>{tr("可用显存")} <span className="font-mono tabular-nums">{capacity(free)}{availablePercent !== undefined && ' · ' + availablePercent.toFixed(1) + '%'}</span></>}
    </p>
    {availablePercent !== undefined && <ResourceMeter label={tr("可用显存比例")} percent={availablePercent} />}
    {hardware.isPending && <p role="status" className="text-label text-text-3">{tr("正在读取显卡容量…")}</p>}
    {hardware.isError ? <div className="flex flex-wrap items-center gap-2 text-label">
      <p role="alert" className="text-signal">{tr("显卡容量读取失败。")}</p>
      <Button size="sm" variant="outline" onClick={() => void hardware.refetch()}>{tr("重试读取容量")}</Button>
    </div> : gpus.length > 0 ? (
      <dl className="grid min-w-0 gap-2 sm:grid-cols-2">
        {gpus.map((gpu, index) => <div key={gpu.model + ':' + index} className="ns-well flex min-w-0 flex-wrap justify-between gap-x-3 gap-y-1 rounded-control border border-border-seam px-3 py-2">
          <dt className="font-medium">{gpu.model || tr("显卡")}</dt>
          <dd className="text-label text-text-2">
            {tr("总容量")} {gpu.total_vram_bytes ? <span className="font-mono">{capacity(gpu.total_vram_bytes)}</span> : tr("未提供")}
          </dd>
        </div>)}
      </dl>
    ) : hardware.isSuccess && <p className="text-label text-text-3">{tr("显卡容量未提供。")}</p>}
  </section>;
}

function RuntimeProcesses() {
  const id = useId();
  const ready = useWorkspaceStore(state => state.hydrated);
  const projectPath = useWorkspaceStore(state => state.workspaces.find(workspace => workspace.id === state.activeId)?.project_path ?? '');
  const query = useLocalEngines(projectPath, ready);
  const engines = query.engines.filter(engine => engine.installed || engine.managed || engine.state === 'online' || engine.state === 'starting');
  return <section aria-labelledby={id} className="ns-card grid min-w-0 gap-3 rounded-panel border border-border-seam p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id={id} className="text-view font-semibold">{tr("运行时进程")}</h2>
      <Button asChild variant="outline" size="sm"><Link to={NOTEBOOK_ROUTES.localModels}>{tr("管理本地模型")}</Link></Button>
    </div>
    {query.isPending && <p role="status" className="text-label text-text-3">{tr("正在读取本地运行时…")}</p>}
    {query.isError && <div className="flex flex-wrap items-center gap-2 text-label">
      <p role="alert" className="text-signal">{tr("本地运行时读取失败。")}{errMessage(query.error)}</p>
      <Button variant="outline" size="sm" onClick={() => void query.refetch()}>{tr("重试读取运行时")}</Button>
    </div>}
    {query.isSuccess && !engines.length && <EmptyState title={tr("未发现本地运行时")} />}
    {engines.length > 0 && <ul aria-label={tr("本地运行时")} className="grid min-w-0 gap-2">
      {engines.map(engine => {
        const online = engine.state === 'online';
        const loaded = engine.models.filter(model => model.loaded === true);
        return <li key={engine.id} className="ns-shell grid min-w-0 gap-2 rounded-control border border-border-seam p-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0 space-y-1">
            <p className="font-medium">{localEngineName(engine)}</p>
            <p className="wrap-anywhere font-mono text-label text-text-3">{engine.base_url}</p>
            {online && loaded.length > 0 && <p className="text-label text-text-2">{tr("已加载")} {loaded.map(model => model.name || model.id).join('、')}</p>}
            {engine.error && <p className="wrap-anywhere text-label text-signal">{engine.error}</p>}
          </div>
          <p className="flex flex-wrap items-center gap-2 self-start text-label text-text-2">
            <StatusDot status={online ? 'ok' : engine.error ? 'err' : 'idle'} />
            {engineState[engine.state]}
            {(online || engine.managed) && <span>{engine.managed ? tr("本应用管理") : tr("外部服务")}</span>}
          </p>
        </li>;
      })}
    </ul>}
  </section>;
}

function RuntimeDiagnostics() {
  const { diagnose, modules } = useBackend();
  const [diagnosis, setDiagnosis] = useState<Diagnosis>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function run() {
    setLoading(true);
    setError('');
    try {
      setDiagnosis(await diagnose('system check') as Diagnosis);
    } catch (problem) {
      setError(errMessage(problem));
    } finally {
      setLoading(false);
    }
  }

  return <>
    <h2 className="text-view font-semibold">{tr("诊断工具")}</h2>
    <DiagnosticAgentPanel />
    <details className="ns-card rounded-panel border border-border-seam p-4">
      <summary className="w-fit cursor-pointer rounded-control py-1 font-medium">{tr("服务状态")}</summary>
      <dl className="mt-2 divide-y divide-border-soft">
        {Object.entries(modules).map(([key, module]) => <div key={key} className="flex justify-between gap-3 py-2">
          <dt>{moduleName(key)}</dt>
          <dd className="flex items-center gap-2 text-label text-text-2"><StatusDot status={module.state === 'running' ? 'ok' : module.state === 'error' ? 'err' : 'idle'} />{moduleState(module.state)}</dd>
        </div>)}
      </dl>
    </details>
    <section aria-label={tr("系统检查")} className="grid gap-3">
      <Button className="justify-self-start" variant="outline" type="button" disabled={loading} onClick={() => void run()}>{loading ? tr("诊断中…") : tr("一键诊断")}</Button>
      {error && <p role="alert" className="text-label text-signal">{error}</p>}
      {diagnosis && <div className="grid gap-3">
        <h2 className="text-view font-semibold">{tr("诊断结果")}</h2>
        {diagnosis.ai_diagnosis && <p className="whitespace-pre-wrap">{diagnosis.ai_diagnosis}</p>}
        {Object.entries(diagnosis.tools ?? {}).map(([name, result]) => <details key={name} className="ns-well rounded-panel border border-border-seam p-3">
          <summary className="cursor-pointer rounded-control"><code>{name}</code> · {result.success ? tr("成功") : tr("失败")}</summary>
          {(result.output || result.error) && <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-label">{result.output || result.error}</pre>}
        </details>)}
      </div>}
    </section>
  </>;
}
