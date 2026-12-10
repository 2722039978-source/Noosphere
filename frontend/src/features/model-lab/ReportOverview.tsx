import type { ReportInsights } from './report-insights';

export function ReportOverview({ insights }: { insights: ReportInsights }) {
  return <section className="ns-report-overview" aria-label="结果解读">
    <h2>{insights.title}</h2>
    <p className="ns-report-explanation">{insights.explanation}</p>
    <div className="ns-report-scorecards">
      {(['stable', 'candidate'] as const).map(key => {
        const arm = insights.arms[key];
        return <article key={key} aria-label={arm.label + '答题结果'}>
          <span>{arm.label}</span>
          <h3>{arm.modelName}</h3>
          <p><strong>{arm.pass}<small> / {arm.planned}</small></strong><span>题做对</span></p>
          <p className="ns-lab-muted">已评分 {arm.scored}/{arm.planned} · 未评分 {arm.unavailable}<br />基础设施失败 {arm.infra} 次</p>
        </article>;
      })}
    </div>
    <div className="ns-report-takeaways">
      <div>
        <h3>{insights.baseline ? '两轮通过情况' : '逐题变化'}</h3>
        <p>{insights.baseline ? `仅第二轮通过 ${insights.improvements} 题 · 仅第一轮通过 ${insights.regressions} 题`
          : `候选改善 ${insights.improvements} 题 · 候选变差 ${insights.regressions} 题`}<br />可成对比较 {insights.comparable} 题</p>
      </div>
      <div>
        <h3>{insights.performance.headline}</h3>
        <p>{insights.performance.detail}</p>
      </div>
    </div>
    <div className="ns-report-unknowns">
      <h3>证据边界</h3>
      {insights.cautions.length
        ? <ul>{insights.cautions.map(caution => <li key={caution}>{caution}</li>)}</ul>
        : <p>结果适用于本次任务和运行条件。资源采集与指标缺失原因见下方技术分析。</p>}
    </div>
  </section>;
}
