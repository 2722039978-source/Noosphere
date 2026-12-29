import { tr } from '../../lib/language.ts';
import type { ReportInsights } from './report-insights';

export function ReportOverview({ insights }: { insights: ReportInsights }) {
  return <section className="ns-report-overview" aria-label={tr("结果解读")}>
    <h2>{insights.title}</h2>
    <p className="ns-report-explanation">{insights.explanation}</p>
    <div className="ns-report-scorecards">
      {(['stable', 'candidate'] as const).map(key => {
        const arm = insights.arms[key];
        return <article key={key} aria-label={arm.label + tr("答题结果")}>
          <span>{arm.label}</span>
          <h3>{arm.modelName}</h3>
          <p><strong>{arm.pass}<small> / {arm.planned}</small></strong><span>{tr("题做对")}</span></p>
          <p className="ns-lab-muted">{tr("已评分")} {arm.scored}/{arm.planned} {tr("· 未评分")} {arm.unavailable}<br />{tr("基础设施失败")} {arm.infra} {tr("次")}</p>
        </article>;
      })}
    </div>
    <div className="ns-report-takeaways">
      <div>
        <h3>{insights.baseline ? tr("两轮通过情况") : tr("逐题变化")}</h3>
        <p>{insights.baseline ? tr("仅第二轮通过 {0} 题 · 仅第一轮通过 {1} 题", insights.improvements, insights.regressions)
          : tr("候选改善 {0} 题 · 候选变差 {1} 题", insights.improvements, insights.regressions)}<br />{tr("可成对比较")} {insights.comparable} {tr("题")}</p>
      </div>
      <div>
        <h3>{insights.performance.headline}</h3>
        <p>{insights.performance.detail}</p>
      </div>
    </div>
    <div className="ns-report-unknowns">
      <h3>{tr("证据边界")}</h3>
      {insights.cautions.length
        ? <ul>{insights.cautions.map(caution => <li key={caution}>{caution}</li>)}</ul>
        : <p>{tr("结果适用于本次任务和运行条件。资源采集与指标缺失原因见下方技术分析。")}</p>}
    </div>
  </section>;
}
