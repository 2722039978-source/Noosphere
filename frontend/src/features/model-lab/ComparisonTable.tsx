import { tr } from '../../lib/language.ts';
import type { ReactNode } from 'react';
import type { Report } from '@/lib/model-engineering-types';
import { metricText, percent, type Comparison, type Proportion } from './presentation';

function Rate({ p }: { p: Proportion }) {
  return <>
    <strong>{p.successes}/{p.n} · {percent(p.rate)}</strong><br />
    <span className="text-text-3">Wilson 95%：{percent(p.lower_95)}–{percent(p.upper_95)} · n={p.n}</span>
  </>;
}

function ReportTable({ label, columns, children }: { label: string; columns: string[]; children: ReactNode }) {
  return <div className="my-3 w-full min-w-0 overflow-x-auto rounded-control" role="region" tabIndex={0} aria-label={label + tr("，可横向滚动")}>
    <table className="w-full min-w-[560px] border-collapse text-left text-label [&_td]:border-b [&_td]:border-border-soft [&_td]:p-2 [&_td]:align-top [&_th]:border-b [&_th]:border-border-soft [&_th]:p-2 [&_th]:align-top">
      <thead><tr>{columns.map(column => <th scope="col" key={column} className="font-semibold">{column}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

export function ComparisonTable({ report, analysis, baseline = analysis?.evaluation_mode === 'baseline' }: {
  report: Report; analysis: Comparison | null; baseline?: boolean;
}) {
  const original = baseline ? tr("第一轮") : tr("原模型");
  const comparison = baseline ? tr("第二轮") : tr("候选模型");
  const coverageMetrics = Object.values(analysis?.metric_coverage ?? {}).flatMap(arm => Object.keys(arm));
  return <>
    <p className="text-label text-text-3">{baseline
      ? tr("四格顺序：两轮均通过 / 仅第一轮通过 / 仅第二轮通过 / 两轮均失败。")
      : tr("四格顺序：均通过 / 仅原模型通过 / 仅候选模型通过 / 均失败。")}{tr("四格统计只包含成对完成的独立案例。重试与回放沿用原样本。")}</p>
    <ReportTable label={tr("分类统计")} columns={[tr("类别"), original, comparison, tr("四格结果"), baseline ? tr("成对样本 / 第二轮未复现通过率") : tr("成对样本 / 退化率")]}>
      {analysis && <tr>
        <th scope="row">{tr("全部类别")}</th>
        <td><Rate p={analysis.arms.stable} /></td>
        <td><Rate p={analysis.arms.candidate} /></td>
        <td>{report.pair_matrix.join(' / ')}</td>
        <td>{report.counts.paired_complete} {tr("对")}<br /><Rate p={analysis.loss_rate} /></td>
      </tr>}
      {Object.entries(report.categories).map(([name, counts]) => {
        const category = analysis?.categories[name];
        return <tr key={name}>
          <th scope="row">{name}</th>
          <td>{category ? <Rate p={category.stable} /> : tr("{0}/{1} 已评分", counts.stable.pass, counts.stable.scored)}</td>
          <td>{category ? <Rate p={category.candidate} /> : tr("{0}/{1} 已评分", counts.candidate.pass, counts.candidate.scored)}</td>
          <td>{category ? category.pair_matrix.join(' / ') : tr("历史分析不可用")}</td>
          <td>{category ? <>{category.paired_complete} {tr("对")}<br /><Rate p={category.loss_rate} /></> : tr("未知")}</td>
        </tr>;
      })}
    </ReportTable>
    {analysis && <>
      <h3 className="font-medium">{tr("正式推理性能")}</h3>
      <p className="text-ui">{comparison} / {original} {tr("成对耗时比中位数：")}{metricText(analysis.performance.paired_median_ratio)}</p>
      <p className="text-ui">{tr("可比样本：")}{analysis.performance.sample_count}/{analysis.performance.planned_pairs} {tr("对 ·")} {analysis.performance.status} · {baseline
        ? tr("两轮均使用同一模型版本。") : tr("小于 1 表示候选正式推理更快。")}</p>
      {analysis.performance.reasons.length > 0 && <ul className="my-2 list-disc space-y-1 pl-4 text-label text-text-3">
        {analysis.performance.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
      </ul>}
      <p className="text-label text-text-3">{tr("正式推理、预热、编译和 WASI 执行分别采集。资源数据缺失时保留为未知。")}</p>
      <h3 className="font-medium">{tr("资源与性能指标覆盖")}</h3>
      <ReportTable label={tr("资源指标覆盖")} columns={[tr("指标"), original + (" " + tr("可用 / 计划")), comparison + (" " + tr("可用 / 计划")), tr("缺失原因")]}>
        {[...new Set(coverageMetrics)].map(name => {
          const stable = analysis.metric_coverage.stable?.[name];
          const candidate = analysis.metric_coverage.candidate?.[name];
          const reasons = [stable, candidate].flatMap((metric, index) => metric
            ? Object.entries(metric.missing_reasons).map(([reason, count]) => `${index === 0 ? original : comparison}：${reason} (${count})`)
            : []);
          return <tr key={name}>
            <th scope="row" className="break-all">{name}<br />{stable?.unit || candidate?.unit}</th>
            <td>{stable ? `${stable.samples}/${stable.planned}` : tr("未知")}</td>
            <td>{candidate ? `${candidate.samples}/${candidate.planned}` : tr("未知")}</td>
            <td className="break-words">{reasons.join('；') || tr("无记录")}</td>
          </tr>;
        })}
      </ReportTable>
      <details className="my-3 rounded-panel border border-border-soft p-3 text-label">
        <summary className="w-fit cursor-pointer rounded-control">{tr("逐例指标、采集来源与质量")}</summary>
        <pre className="mt-3 max-h-80 overflow-auto rounded-panel bg-bg-app p-2 font-mono">{JSON.stringify(analysis.diagnostics, null, 2)}</pre>
      </details>
      <ul className="my-2 list-disc space-y-1 pl-4 text-label text-text-3">
        {analysis.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}
      </ul>
    </>}
  </>;
}
