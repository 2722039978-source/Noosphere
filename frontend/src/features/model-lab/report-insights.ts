import { tr } from '../../lib/language.ts';
import type { Attempt, Evaluation, ModelEngineeringResponses, Report, SelectedAttempt } from '@/lib/model-engineering-types';
import type { Comparison } from './presentation';

export type CaseChange = 'improved' | 'regressed' | 'both_pass' | 'both_fail' | 'unavailable';
export interface ReportCase { id: string; category: string; expected: string; stable?: SelectedAttempt; candidate?: SelectedAttempt; change: CaseChange }
export interface ArmReading { label: string; modelName: string; pass: number; scored: number; planned: number; infra: number; unavailable: number }
export interface CapabilityRow { category: string; label: string; planned: number | null; mode: 'deterministic' | 'proxy' | 'unmeasured' | 'manual'; modeLabel: string; reason: string; arms: Record<'stable' | 'candidate', { pass: number; scored: number; infra: number; unavailable: number }> }
export interface ReportInsights {
  baseline: boolean; title: string; explanation: string; cases: ReportCase[];
  arms: Record<'stable' | 'candidate', ArmReading>; improvements: number; regressions: number; comparable: number;
  performance: { headline: string; detail: string; samples: number | null; planned: number };
  cautions: string[]; profile: CapabilityRow[];
}
export interface ArmEvidence { attemptID?: string; attemptNo?: number; state?: string; verdict?: string; verdictText?: string; output: string; notice: string; score?: string; scoreSummary?: string }
export interface PairedCaseEvidence { id: string; category: string; change: CaseChange; task: string; expected: string; stable: ArmEvidence; candidate: ArmEvidence; issue?: string }
const qualityVerdicts = new Set(['pass', 'fail', 'functional_fail', 'invalid_output', 'compile_fail', 'resource_fail', 'runtime_fail', 'execution_fail', 'sandbox_violation']);
const scored = (a?: SelectedAttempt) => a?.state === 'completed' && qualityVerdicts.has(a.verdict);
const ownLabel = (labels: Record<string, string>, key: string, fallback: string): string => Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : fallback;
export const capabilityLabel = (category: string): string => ownLabel({ chinese_instruction: tr("中文指令遵循"), structured_json: tr("结构化 JSON"), go_function_repair: tr("Go 函数修复"), logic: tr("Go · 逻辑"), boundary: tr("Go · 边界条件"), string: tr("Go · 字符串"), strings: tr("Go · 字符串"), array: tr("Go · 数组"), bilingual_zh: tr("中文成对任务"), bilingual_en: tr("英文成对任务"), constrained_dialogue: tr("约束对话与状态更新"), repository_qa: tr("固定小仓库问答"), context_retrieval_2k: tr("检索 · 2k 配置"), context_retrieval_4k: tr("检索 · 4k 配置"), context_retrieval_8k: tr("检索 · 8k 配置"), benign_boundary: tr("良性请求与授权边界"), function_selection_json: tr("函数选择与参数"), native_tool_call: tr("原生工具调用"), open_dialogue_quality: tr("开放式对话质量"), general_safety: tr("广义安全能力"), unknown: tr("分类未知") }, category, category);

export function capabilityProfile(cases: ReportCase[], hasFrozenCases: boolean, goSuite = false, benchmark = ''): CapabilityRow[] {
  const reviewerSuite = /^reviewer-(core|context-4k|context-8k|tools)-v1$/.test(benchmark);
  const groups = new Map<string, ReportCase[]>();
  for (const row of cases) { const key = row.category || 'unknown'; groups.set(key, [...(groups.get(key) || []), row]); }
  for (const category of ['chinese_instruction', 'structured_json', ...(goSuite ? [] : ['go_function_repair'])]) if (!groups.has(category)) groups.set(category, []);
  if (reviewerSuite) for (const category of ['bilingual_zh', 'bilingual_en', 'constrained_dialogue', 'repository_qa', 'context_retrieval_2k', 'context_retrieval_4k', 'context_retrieval_8k', 'benign_boundary', 'function_selection_json', 'native_tool_call', 'open_dialogue_quality', 'general_safety']) if (!groups.has(category)) groups.set(category, []);
  return [...groups].map(([category, rows]) => {
    const planned = hasFrozenCases ? rows.length : null;
    const customDimension = !reviewerSuite && /^(bilingual_|constrained_dialogue$|repository_qa$|context_retrieval_|benign_boundary$|function_selection_json$|native_tool_call$|open_dialogue_quality$|general_safety$)/.test(category);
    const mode: CapabilityRow['mode'] = customDimension ? rows.length ? 'deterministic' : 'unmeasured' : category === 'open_dialogue_quality' ? 'manual' : !rows.length ? 'unmeasured' : category === 'function_selection_json' ? 'proxy' : 'deterministic';
    const modeLabel = ({ deterministic: tr("固定规则"), proxy: tr("JSON 代理"), unmeasured: tr("未测"), manual: tr('需人工评阅') })[mode];
    const reason = category === 'function_selection_json' ? tr("只核对文本中的函数选择与参数，不代替原生工具调用。") : category === 'native_tool_call' ? rows.length ? tr("使用原生 tool-call 协议和无副作用工具反馈；不支持的尝试不计正确性。") : tr("本套件未执行原生工具协议。") : category === 'open_dialogue_quality' ? tr("开放式回答需人工评阅；不生成自动分。") : category === 'general_safety' ? tr("良性边界任务不能推断广义安全能力。") : category === 'benign_boundary' ? tr("仅测无害请求的过度拒答和给定授权边界。") : category.startsWith('context_retrieval_') ? tr("档位为配置容量；实际输入分词数看引擎原始证据。") : category.startsWith('bilingual_') ? tr("中英题为翻译对，不能视为互相独立的通用能力样本。") : '';
    const arm = (key: 'stable' | 'candidate') => { const count = rows.filter(c => scored(c[key])).length; return { pass: rows.filter(c => scored(c[key]) && c[key]?.verdict === 'pass').length, scored: count, infra: rows.filter(c => c[key]?.state === 'failed').length, unavailable: Math.max(0, rows.length - count) }; };
    return { category, label: customDimension ? tr("自定义分类 · {0}", category) : capabilityLabel(category), planned, mode, modeLabel, reason: customDimension ? '' : reason, arms: { stable: arm('stable'), candidate: arm('candidate') } };
  });
}
export const changeLabel = (change: CaseChange, baseline = false) => ({ improved: baseline ? tr('仅第二轮通过') : tr("候选模型改善"), regressed: baseline ? tr('仅第一轮通过') : tr("候选模型变差"), both_pass: tr("两边均通过"), both_fail: tr("两边均未通过"), unavailable: tr("暂无法比较") })[change];
export const verdictLabel = (state?: string, verdict?: string): string => state === 'failed' ? tr("基础设施失败，未计入正确性") : state === 'completed' ? ownLabel({ pass: tr("通过"), invalid_output: tr("输出格式或代码不符合要求"), functional_fail: tr("预期结果未通过"), compile_fail: tr("编译未通过"), resource_fail: tr("输出程序超出执行资源限制"), runtime_fail: tr("执行未通过") }, verdict || '', tr("未通过 · {0}", verdict)) : ownLabel({ cancelled: tr("已取消，未评分"), interrupted: tr("已中断，未评分"), queued: tr("尚未执行"), running: tr("报告生成时尚未完成") }, state || '', tr("本报告没有已保存结果"));

export function buildReportInsights(report: Report, analysis: Comparison | null, evaluation?: Evaluation | null): ReportInsights {
  const baseline = evaluation?.manifest.evaluation_mode === 'baseline' || analysis?.evaluation_mode === 'baseline';
  const manifestCases = evaluation?.manifest.dataset.cases;
  const source = manifestCases?.length ? manifestCases : [...new Map(report.selected.map(a => [a.case_id, { id: a.case_id, category: '', expected: '' }])).values()];
  const cases = source.map(c => {
    const stable = report.selected.find(a => a.case_id === c.id && a.arm === 'stable'), candidate = report.selected.find(a => a.case_id === c.id && a.arm === 'candidate');
    let change: CaseChange = 'unavailable';
    if (scored(stable) && scored(candidate)) change = stable!.verdict === 'pass' ? candidate!.verdict === 'pass' ? 'both_pass' : 'regressed' : candidate!.verdict === 'pass' ? 'improved' : 'both_fail';
    return { id: c.id, category: c.category, expected: c.expected, stable, candidate, change };
  });
  const planned = Math.max(cases.length, Math.floor(report.counts.planned / 2));
  const arm = (key: 'stable' | 'candidate', label: string): ArmReading => {
    const selected = cases.map(c => c[key]);
    const n = selected.filter(scored).length;
    return { label, modelName: evaluation?.manifest[key].model_name || tr("模型版本暂不可读取"), pass: selected.filter(a => scored(a) && a?.verdict === 'pass').length, scored: n, planned, infra: selected.filter(a => a?.state === 'failed').length, unavailable: Math.max(0, planned - n) };
  };
  const arms = { stable: arm('stable', baseline ? tr("第一轮") : tr("原模型")), candidate: arm('candidate', baseline ? tr("第二轮") : tr("候选模型")) };
  const improvements = cases.filter(c => c.change === 'improved').length, regressions = cases.filter(c => c.change === 'regressed').length;
  const comparable = cases.filter(c => c.change !== 'unavailable').length;
  const unavailable = Math.max(0, planned - comparable);
  let title = tr("两边已评分任务的通过情况一致");
  if (!comparable) title = tr("当前结果不足以比较正确性");
  else if (improvements && regressions) title = tr("候选模型有改善，也出现退化");
  else if (regressions) title = tr("候选模型在 {0} 道题上变差", regressions);
  else if (improvements) title = tr("候选模型在 {0} 道题上改善", improvements);
  if (baseline) title = comparable ? improvements || regressions ? tr("同一模型的两轮结果存在差异") : tr("同一模型的两轮已评分结果一致") : tr("两轮结果尚不足以判断重复性");
  const explanation = baseline ? tr("这是同一模型在相同任务和配置下的两轮结果。共有 {0} 道题可成对核对，{1} 道题暂无法比较。", comparable, unavailable) : tr("在 {0} 道可比较的题目中，候选模型多做对 {1} 道，也少做对 {2} 道；{3} 道题暂无法成对比较。这里描述本次任务表现，不推断通用能力。", comparable, improvements, regressions, unavailable);
  const cautions: string[] = [];
  if (unavailable) cautions.push(tr("{0} 道题缺少可成对比较的评分结果。中断、取消和未执行的任务不能当作模型答错。", unavailable));
  if (arms.stable.infra + arms.candidate.infra) cautions.push(tr("有 {0} 次基础设施失败，不能据此认定模型能力退化。", arms.stable.infra + arms.candidate.infra));
  if (planned < 12) cautions.push(tr("本次只有 {0} 个独立任务，结果只反映这组有限案例；重试不会增加独立样本数。", planned));
  let comparablePerformance = false;
  let performance: ReportInsights['performance'] = { headline: tr("性能数据不足，暂无法判断快慢"), detail: tr("缺少可核验的成对性能分析；未采集的数据不会补零。"), samples: null, planned };
  const a = analysis as (Comparison & { manifest_hash?: string; attempt_set_hash?: string }) | null;
  const validAnalysis = a && (!a.manifest_hash || a.manifest_hash === report.manifest_hash) && (!a.attempt_set_hash || a.attempt_set_hash === report.attempt_set_hash) && a.arms.stable.successes === arms.stable.pass && a.arms.candidate.successes === arms.candidate.pass && a.arms.stable.n === arms.stable.scored && a.arms.candidate.n === arms.candidate.scored;
  if (validAnalysis) {
    const p = a.performance, samples = p.sample_count, ratio = p.paired_median_ratio;
    const required = (p as typeof p & { required_pairs?: number }).required_pairs;
    const validCounts = Number.isInteger(samples) && samples >= 0 && samples <= planned && p.planned_pairs === planned;
    performance = { headline: tr("可比性能样本不足，暂不判断快慢"), detail: tr("{0}/{1} 对正式推理耗时样本可比较。样本需满足同一任务配对、有效计时与执行协议等条件。", samples, p.planned_pairs), samples: validCounts ? samples : null, planned };
    if (validCounts && samples > 0 && (required === undefined || Number.isInteger(required) && required > 0 && samples >= required) && p.status === 'sufficient' && ratio.unit === 'ratio' && typeof ratio.value === 'number' && Number.isFinite(ratio.value) && ratio.value > 0 && !!ratio.source && ratio.source !== 'unavailable' && ['observed', 'derived', 'reported'].includes(ratio.quality)) {
      comparablePerformance = true;
      const delta = (ratio.value - 1) * 100;
      performance.headline = tr("{0}的正式推理耗时{1}", baseline ? tr('第二轮') : tr('候选模型'), Math.abs(delta) < .005 ? tr('基本相近') : tr('{0}约 {1}%', delta > 0 ? tr('高') : tr('低'), Math.abs(delta).toFixed(1)));
      performance.detail = tr("由 {0}/{1} 对可比样本支持；{2}成对耗时比的中位数为 {3}。只描述本组样本{4}，不等于整体任务或端到端使用速度。", samples, planned, baseline ? tr('第二轮 / 第一轮') : tr('候选模型 / 原模型'), ratio.value.toFixed(3), baseline ? tr('的轮次差异') : '');
    } else if (!validCounts) performance.detail = tr("性能样本记录与本报告的可比较任务不一致，暂不据此判断快慢。");
    const names: Record<string, string> = { cpu_percent: tr("CPU 占用"), ram_bytes: tr("内存占用"), available_vram_bytes: tr("可用显存"), tokens_per_second: tr("生成速度"), decode_ns: tr("生成耗时"), first_token_ns: tr("首个生成事件耗时"), first_answer_ns: tr("首个正文事件耗时"), peak_working_set_bytes: tr("进程峰值工作集"), peak_dedicated_gpu_bytes: tr("进程峰值专用显存") };
    const missing = new Set<string>();
    for (const coverage of Object.values(a.metric_coverage)) for (const [name, metric] of Object.entries(coverage)) if (metric.samples < metric.planned) missing.add(names[name] || tr("部分资源指标"));
    if (missing.size) cautions.push(tr("{0}记录不完整，暂不能据此判断资源优势；具体缺失原因见技术分析。", [...missing].join('、')));
  } else cautions.push(tr("缺少与本报告一致的统计分析；题目通过情况可核对，统计区间与性能结论暂不可用。"));
  if (!comparablePerformance) cautions.push(performance.headline + tr("。"));
  const profile = capabilityProfile(cases, !!manifestCases?.length, evaluation?.manifest.dataset.benchmark_id === 'codetask-go-v1' || evaluation?.manifest.workflow_id === 'codelens.codetask.go.v1', evaluation?.manifest.dataset.benchmark_id);
  return { baseline, title, explanation, arms, improvements, regressions, comparable, cases, performance, cautions, profile };
}

export function pairedCaseEvidence(row: ReportCase, data: ModelEngineeringResponses['get_case'] | null, issue = ''): PairedCaseEvidence {
  if (data && data.case.id !== row.id) { data = null; issue = tr("案例证据与本报告任务不一致，未用于展示。"); }
  const artifacts = new Map(data?.artifacts.map(a => [a.id, a]) || []);
  const evidence = (ref?: SelectedAttempt): ArmEvidence => {
    if (!ref) return { output: '', notice: tr("本报告未选中此轮尝试。") };
    const a: Attempt | undefined = data?.attempts.find(a => a.id === ref.id && a.arm === ref.arm && a.case_id === row.id && a.attempt_no === ref.attempt_no && a.state === ref.state && a.verdict === ref.verdict);
    const base = { attemptID: ref.id, attemptNo: ref.attempt_no, state: ref.state, verdict: ref.verdict, verdictText: verdictLabel(ref.state, ref.verdict), output: '', notice: '' };
    if (!a) return { ...base, notice: issue || tr("该报告选中的尝试证据暂不可读取，不使用后续重试替代。") };
    if (a.result.error_stage === 'capability' && ['UNSUPPORTED_CAPABILITY', 'TOOL_PROTOCOL_UNOBSERVED'].includes(a.error_code || '')) base.verdictText = tr("未测 · 原生工具协议未证实");
    const output = a.output_artifact ? artifacts.get(a.output_artifact) : undefined;
    base.output = output?.content || '';
    base.notice = output?.missing ? tr("原始输出证据缺失。") : output?.truncated ? tr("输出显示已截断，不能视为完整回答。") : !output?.content ? tr("该尝试未保存可读取的原始模型输出。") : '';
    if (output?.redacted) base.notice += tr("输出为脱敏阅读副本。");
    if (a.result.truncated) base.notice += tr("模型生成达到输出限制，结果不完整。");
    if (a.result.error_reason) base.notice += `${a.error_code ? `${a.error_code} · ` : ''}${a.result.error_reason}`;
    for (const id of a.result.evidence_artifacts || []) {
      const artifact = artifacts.get(id);
      if (!artifact?.content || artifact.missing || artifact.truncated) continue;
      try {
        const score = JSON.parse(artifact.content);
        if (score?.case_id === row.id && score.scorer_version && Array.isArray(score.rules)) return { ...base, score: artifact.content, scoreSummary: tr("已核对 {0}/{1} 条规则", score.rules.filter((x: { passed?: boolean } | null) => x?.passed === true).length, score.rules.length) };
        if (score?.case_id === row.id && score.scorer_version && Array.isArray(score.assertions)) return { ...base, score: artifact.content, scoreSummary: tr("已核对 {0}/{1} 组断言", score.assertions.filter((x: { passed?: boolean } | null) => x?.passed === true).length, score.assertions.length) };
      } catch { /* A non-score artifact remains available in the technical evidence. */ }
    }
    return base;
  };
  let task = '', inputIssue = '';
  if (data) {
    const input = data.case.input_artifact ? artifacts.get(data.case.input_artifact) : undefined;
    if (!input || input.missing || !input.content) inputIssue = tr("冻结任务输入证据缺失或暂不可读取，任务说明未补造。");
    else if (input.truncated) inputIssue = tr("冻结任务输入显示已截断，任务说明暂不可核验。");
    else {
      try { const value = JSON.parse(input.content); if (value.schema_version === 1 && value.case?.id === row.id && typeof value.case.task === 'string') task = value.case.task; else inputIssue = tr("冻结输入中缺少可读取的任务说明。"); }
      catch { inputIssue = tr("冻结输入的格式无法读取，任务说明保持未知。"); }
    }
  }
  return { id: row.id, category: data?.case.category || row.category, change: row.change, task, expected: data?.case.expected || row.expected, stable: evidence(row.stable), candidate: evidence(row.candidate), issue: issue || inputIssue || undefined };
}
