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
  return <div className="my-3 w-full min-w-0 overflow-x-auto rounded-control" role="region" tabIndex={0} aria-label={label + '，可横向滚动'}>
    <table className="w-full min-w-[560px] border-collapse text-left text-label [&_td]:border-b [&_td]:border-border-soft [&_td]:p-2 [&_td]:align-top [&_th]:border-b [&_th]:border-border-soft [&_th]:p-2 [&_th]:align-top">
      <thead><tr>{columns.map(column => <th scope="col" key={column} className="font-semibold">{column}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>;
}

export function ComparisonTable({ report, analysis, baseline = analysis?.evaluation_mode === 'baseline' }: {
  report: Report; analysis: Comparison | null; baseline?: boolean;
}) {
  const original = baseline ? '第一轮' : '原模型';
  const comparison = baseline ? '第二轮' : '候选模型';
  const coverageMetrics = Object.values(analysis?.metric_coverage ?? {}).flatMap(arm => Object.keys(arm));
  return <>
    <p className="text-label text-text-3">{baseline
      ? '四格顺序：两轮均通过 / 仅第一轮通过 / 仅第二轮通过 / 两轮均失败。'
      : '四格顺序：均通过 / 仅原模型通过 / 仅候选模型通过 / 均失败。'}四格统计只包含成对完成的独立案例。重试与回放沿用原样本。</p>
    <ReportTable label="分类统计" columns={['类别', original, comparison, '四格结果', baseline ? '成对样本 / 第二轮未复现通过率' : '成对样本 / 退化率']}>
      {analysis && <tr>
        <th scope="row">全部类别</th>
        <td><Rate p={analysis.arms.stable} /></td>
        <td><Rate p={analysis.arms.candidate} /></td>
        <td>{report.pair_matrix.join(' / ')}</td>
        <td>{report.counts.paired_complete} 对<br /><Rate p={analysis.loss_rate} /></td>
      </tr>}
      {Object.entries(report.categories).map(([name, counts]) => {
        const category = analysis?.categories[name];
        return <tr key={name}>
          <th scope="row">{name}</th>
          <td>{category ? <Rate p={category.stable} /> : `${counts.stable.pass}/${counts.stable.scored} 已评分`}</td>
          <td>{category ? <Rate p={category.candidate} /> : `${counts.candidate.pass}/${counts.candidate.scored} 已评分`}</td>
          <td>{category ? category.pair_matrix.join(' / ') : '历史分析不可用'}</td>
          <td>{category ? <>{category.paired_complete} 对<br /><Rate p={category.loss_rate} /></> : '未知'}</td>
        </tr>;
      })}
    </ReportTable>
    {analysis && <>
      <h3 className="font-medium">正式推理性能</h3>
      <p className="text-ui">{comparison} / {original} 成对耗时比中位数：{metricText(analysis.performance.paired_median_ratio)}</p>
      <p className="text-ui">可比样本：{analysis.performance.sample_count}/{analysis.performance.planned_pairs} 对 · {analysis.performance.status} · {baseline
        ? '两轮均使用同一模型版本。' : '小于 1 表示候选正式推理更快。'}</p>
      {analysis.performance.reasons.length > 0 && <ul className="my-2 list-disc space-y-1 pl-4 text-label text-text-3">
        {analysis.performance.reasons.map((reason, index) => <li key={index}>{reason}</li>)}
      </ul>}
      <p className="text-label text-text-3">正式推理、预热、编译和 WASI 执行分别采集。资源数据缺失时保留为未知。</p>
      <h3 className="font-medium">资源与性能指标覆盖</h3>
      <ReportTable label="资源指标覆盖" columns={['指标', original + ' 可用 / 计划', comparison + ' 可用 / 计划', '缺失原因']}>
        {[...new Set(coverageMetrics)].map(name => {
          const stable = analysis.metric_coverage.stable?.[name];
          const candidate = analysis.metric_coverage.candidate?.[name];
          const reasons = [stable, candidate].flatMap((metric, index) => metric
            ? Object.entries(metric.missing_reasons).map(([reason, count]) => `${index === 0 ? original : comparison}：${reason} (${count})`)
            : []);
          return <tr key={name}>
            <th scope="row" className="break-all">{name}<br />{stable?.unit || candidate?.unit}</th>
            <td>{stable ? `${stable.samples}/${stable.planned}` : '未知'}</td>
            <td>{candidate ? `${candidate.samples}/${candidate.planned}` : '未知'}</td>
            <td className="break-words">{reasons.join('；') || '无记录'}</td>
          </tr>;
        })}
      </ReportTable>
      <details className="my-3 rounded-panel border border-border-soft p-3 text-label">
        <summary className="w-fit cursor-pointer rounded-control">逐例指标、采集来源与质量</summary>
        <pre className="mt-3 max-h-80 overflow-auto rounded-panel bg-bg-app p-2 font-mono">{JSON.stringify(analysis.diagnostics, null, 2)}</pre>
      </details>
      <ul className="my-2 list-disc space-y-1 pl-4 text-label text-text-3">
        {analysis.limitations.map((limitation, index) => <li key={index}>{limitation}</li>)}
      </ul>
    </>}
  </>;
}
