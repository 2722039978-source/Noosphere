import { tr, localizeLabels } from '../../lib/language.ts';
import type { ModelDiagnostic } from '@/lib/api';

const stageLabel: Record<string, string> = localizeLabels({ configuration: '配置', service: '服务连接', authentication: '鉴权', enumeration: '模型枚举', loading: '模型加载', inference: '真实推理', ready: '就绪' });
const service = localizeLabels({ online: '在线', offline: '离线', unknown: '待确认' });
const discovery = localizeLabels({ found: '已发现', missing: '未发现', unknown: '待确认' });
const loaded = localizeLabels({ loaded: '已加载', not_loaded: '未加载', unknown: '待确认' });
const inference = localizeLabels({ succeeded: '成功', failed: '失败', skipped: '待验证' });

export function ConnectionDiagnostics({ result }: { result: ModelDiagnostic }) {
  return <div className="grid min-w-0 gap-2 text-label text-text-2" aria-label={tr("连接诊断")}>
    <p role={result.status === 'error' ? 'alert' : 'status'} className={result.status === 'error' ? 'wrap-anywhere text-signal' : 'text-ok'}>{result.status === 'ok' ? result.inference === 'succeeded' ? tr("真实推理验证通过") : tr("连接检查通过") : `${stageLabel[result.stage] ?? tr('连接检查')}：${result.error || result.code || tr('失败')}`}</p>
    {result.temperature_omitted && <p>{tr("验证使用服务端默认采样设置，未发送温度参数。")}</p>}
    {(result.service || result.model_discovery) && <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
      <div><dt className="text-text-3">{tr("服务")}</dt><dd>{service[result.service] ?? tr("待确认")}</dd></div>
      <div><dt className="text-text-3">{tr("模型")}</dt><dd>{discovery[result.model_discovery] ?? tr("待确认")}</dd></div>
      <div><dt className="text-text-3">{tr("加载")}</dt><dd>{loaded[result.model_loaded] ?? tr("待确认")}</dd></div>
      <div><dt className="text-text-3">{tr("推理")}</dt><dd>{inference[result.inference] ?? tr("待验证")}</dd></div>
    </dl>}
    {result.endpoint && <details className="ns-model-details"><summary>{tr("请求详情")}</summary><div className="grid gap-2 wrap-anywhere px-3 pb-3">
      <p>{result.provider} · {result.model || tr("模型待选")}</p>{result.reported_model && <p>{tr("服务返回模型")} {result.reported_model}</p>}<code>{result.endpoint}</code>
      <ul className="grid gap-1">{result.checks?.map((item, index) => <li key={index}>{stageLabel[item.stage] ?? item.stage} · {item.http_status ? `HTTP ${item.http_status}` : item.code || item.status} · <code>{item.endpoint}</code></li>)}</ul>
    </div></details>}
  </div>;
}
