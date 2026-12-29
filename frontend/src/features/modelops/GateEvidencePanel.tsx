import { tr, localizeLabels } from '../../lib/language.ts';
import { Link } from 'react-router-dom';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { Badge } from '@/components/ui/badge';
import type { GateDecision } from '@/lib/model-engineering-types';
import { releaseLink, releaseSummary } from './ReleaseUi';

const ruleStatus: Record<string, string> = localizeLabels({ pass: '通过', fail: '未通过', insufficient: '证据不足', unknown: '未知' });
const tableHeading = 'border-b border-border-soft px-3 py-2 text-left font-medium';
const tableCell = 'border-b border-border-soft px-3 py-2 text-left align-top';

export function GateEvidencePanel({ decision }: { decision: GateDecision }) {
  return <section aria-label={tr("发布规则证据")} className="grid min-w-0 gap-3">
    <h3 className="text-ui font-semibold">{tr("服务端规则判定")} <Badge variant={decision.allowed ? 'outline' : 'err'}>{decision.allowed ? tr("允许此操作") : tr("不满足")}</Badge></h3>
    <dl className="grid min-w-0 gap-1 break-all text-meta text-text-3">
      <div><dt className="inline mr-2">{tr("策略哈希")}</dt><dd className="inline font-mono">{decision.policy_hash}</dd></div>
      <div><dt className="inline mr-2">{tr("证据哈希")}</dt><dd className="inline font-mono">{decision.evidence_hash}</dd></div>
    </dl>
    {decision.reasons?.length > 0 && <ul className="list-disc space-y-1 pl-4 text-label text-text-2">
      {decision.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
    </ul>}
    {!decision.rules?.length
      ? <p className="text-label text-text-3">{tr("该操作由服务端核对状态、版本、身份和权限。")}</p>
      : <div tabIndex={0} role="region" aria-label={tr("发布规则明细，可横向滚动")} className="min-w-0 overflow-x-auto rounded-panel border border-border-soft">
        <table className="w-full min-w-[36rem] text-label text-text-2">
          <thead className="bg-bg-panel text-text-1"><tr>
            <th scope="col" className={tableHeading}>{tr("规则与状态")}</th><th scope="col" className={tableHeading}>{tr("观测与要求")}</th>
            <th scope="col" className={tableHeading}>{tr("独立样本与窗口")}</th><th scope="col" className={tableHeading}>{tr("原因和证据")}</th>
          </tr></thead>
          <tbody>{decision.rules.map(rule => <tr key={rule.id}>
            <th scope="row" className={tableCell}><code>{rule.id}</code><div className="font-normal">{ruleStatus[rule.status] ?? rule.status}</div></th>
            <td className={tableCell}><code>{String(rule.observed ?? tr("未知"))} / {String(rule.required ?? tr("未知"))}</code> {rule.unit}</td>
            <td className={tableCell}><code>{rule.sample_count}</code> {tr("例")}<br /><code>{(rule.observation_window_ns / 1e9).toFixed(1)}</code> {tr("秒")}</td>
            <td className={tableCell}>
              {rule.reason}
              {!!rule.evidence_ids?.length && <details className="mt-1">
                <summary className={releaseSummary}>{tr("证据引用")}</summary>
                <ul className="break-all font-mono text-meta">{rule.evidence_ids.map(id => <li key={id}>{id}</li>)}</ul>
              </details>}
            </td>
          </tr>)}</tbody>
        </table>
      </div>}
    <p className="text-label text-text-3">{tr("门槛按独立案例计算；虚拟时间和重复回放用于演练。")}</p>
    <Link className={releaseLink} to={NOTEBOOK_ROUTES.reports}>{tr("查看离线报告与失败案例")}</Link>
  </section>;
}
