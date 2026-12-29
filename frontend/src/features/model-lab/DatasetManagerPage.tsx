import { tr } from '../../lib/language.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { modelEngineering } from '@/lib/model-engineering-client';
import type { DatasetDocument, DatasetRevision, ModelEngineeringRequest, ModelEngineeringResponses } from '@/lib/model-engineering-types';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Surface } from '@/components/ui/surface';
import { EmptyState, LoadingState } from '@/components/ui/feedback';
import { JsonView, LabError, LabShell } from './shared';
import { GO_TYPES, blankCase, blankDataset, datasetToDraft, datasetUsesUnsafeIntegers, draftToDocument, exampleDataset, parseDatasetImport, type DatasetDraft, type DatasetIssue, type DraftCase } from './custom-datasets';
import './datasets.css';
import { isTextSuite } from './reviewer-suites';

type Detail = ModelEngineeringResponses['get_dataset'];
function Issues({ issues }: { issues: DatasetIssue[] }) {
  return issues.length ? <div className="ns-dataset-errors" role="alert"><strong>{tr("请检查")} {issues.length} {tr("处问题")}</strong><ul>{issues.slice(0, 30).map((issue, i) => <li key={`${issue.path}-${i}`}><code>{issue.path}</code> · {issue.message}</li>)}</ul>{issues.length > 30 && <p>{tr("另有")} {issues.length - 30} {tr("处问题；先修正以上内容再校验。")}</p>}</div> : null;
}
function download(document: DatasetDocument, originalJSON?: string) {
  const url = URL.createObjectURL(new Blob([originalJSON || JSON.stringify(document, null, 2) + '\n'], { type: 'application/json' }));
  const link = window.document.createElement('a'); link.href = url; link.download = `${document.benchmark_id}-${document.version}.json`; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function DatasetManagerPage() {
  const workspace = useWorkspaceStore(s => s.activeId), [query, setQuery] = useSearchParams();
  const selectedID = query.get('dataset') || '';
  const [datasets, setDatasets] = useState<DatasetRevision[]>([]), [detail, setDetail] = useState<Detail | null>(null);
  const [loading, setLoading] = useState(true), [reading, setReading] = useState(false), [busy, setBusy] = useState(false), [refresh, setRefresh] = useState(0);
  const [error, setError] = useState<unknown>(), [notice, setNotice] = useState(''), [failedIntent, setFailedIntent] = useState<ModelEngineeringRequest | null>(null);
  const [draft, setDraft] = useState<DatasetDraft | null>(null), [copiedFrom, setCopiedFrom] = useState('');
  const [importOpen, setImportOpen] = useState(false), [importText, setImportText] = useState(''), [importChecked, setImportChecked] = useState(false);
  const [issues, setIssues] = useState<DatasetIssue[]>([]), [preview, setPreview] = useState<DatasetDocument | null>(null);
  const [fileError, setFileError] = useState('');
  const epoch = useRef(0), mutation = useRef(false), fileEpoch = useRef(0);
  const currentWorkspace = useRef(workspace); currentWorkspace.current = workspace;
  const groupMap = new Map<string, DatasetRevision[]>();
  for (const dataset of datasets) { const key = `${dataset.kind || 'builtin'}:${dataset.benchmark_id}`; groupMap.set(key, [...groupMap.get(key) || [], dataset]); }
  const ownCount = datasets.filter(dataset => dataset.kind === 'workspace_custom').length;
  const formValidation = useMemo(() => draft ? draftToDocument(draft, workspace) : null, [draft, workspace]);
  const detailText = isTextSuite(detail?.revision);
  const detailFormSafe = detail && !detailText ? !datasetUsesUnsafeIntegers(detail.document) : false;
  useEffect(() => {
    epoch.current++; fileEpoch.current++; mutation.current = false; setBusy(false); setDraft(null); setCopiedFrom(''); setPreview(null); setIssues([]); setImportText(''); setImportChecked(false); setImportOpen(false); setNotice(''); setError(undefined); setFailedIntent(null);
    return () => { epoch.current++; fileEpoch.current++; };
  }, [workspace]);
  useEffect(() => {
    let disposed = false; setLoading(true); setDatasets([]); setError(undefined);
    modelEngineering({ operation: 'list_datasets', workspace_id: workspace, include_archived: true }).then(r => { if (!disposed) setDatasets(r.datasets); }).catch(e => { if (!disposed) setError(e); }).finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [workspace, refresh]);
  useEffect(() => {
    let disposed = false; setDetail(null); setReading(!!selectedID);
    if (selectedID) modelEngineering({ operation: 'get_dataset', workspace_id: workspace, id: selectedID }).then(r => { if (!disposed) setDetail(r); }).catch(e => { if (!disposed) setError(e); }).finally(() => { if (!disposed) setReading(false); });
    return () => { disposed = true; };
  }, [workspace, selectedID, refresh]);
  const edit = (document?: DatasetDocument) => {
    setDraft(document ? datasetToDraft({ ...document, benchmark_id: document.benchmark_id === 'codetask-go-v1' ? '' : document.benchmark_id, version: '' }) : blankDataset()); setCopiedFrom(document ? `${document.benchmark_id} / ${document.version}` : ''); setIssues([]); setNotice(''); setPreview(null); setError(undefined); setFailedIntent(null); setImportOpen(false);
  };
  const changeCase = (index: number, change: Partial<DraftCase>) => { setDraft(old => old ? { ...old, cases: old.cases.map((task, i) => i === index ? { ...task, ...change } : task) } : old); setPreview(null); setIssues([]); };
  const submit = async (request: ModelEngineeringRequest) => {
    if (mutation.current) return;
    mutation.current = true; const generation = epoch.current, owner = workspace;
    setBusy(true); setError(undefined); setFailedIntent(null); setNotice('');
    try {
      const response = await modelEngineering(request);
      if (generation !== epoch.current || owner !== currentWorkspace.current) return;
      if ('revision' in response && typeof response.revision === 'object') {
        const revision = response.revision as DatasetRevision;
        setDatasets(old => [revision, ...old.filter(dataset => dataset.id !== revision.id)]);
        setQuery({ dataset: revision.id });
        if (request.operation === 'create_dataset') {
          setDetail(response as Detail); setDraft(null); setPreview(null); setImportOpen(false); setIssues([]); setNotice(tr("已保存不可变版本 {0}。输入、预期结果与评分规则将随测评冻结。", revision.version));
        } else {
          setDetail(old => old?.revision.id === revision.id ? { ...old, revision } : old);
          setNotice(revision.archived ? tr("此版本已归档；历史测评和报告仍然保留。") : tr("此版本已恢复，可以再次选择测评。"));
        }
      }
    } catch (e) { if (generation === epoch.current && owner === currentWorkspace.current) { setError(e); setFailedIntent(request); } }
    finally { if (generation === epoch.current && owner === currentWorkspace.current) { mutation.current = false; setBusy(false); } }
  };
  const importResult = importChecked ? parseDatasetImport(importText, workspace, true) : null;
  const formImport = importChecked ? parseDatasetImport(importText, workspace) : null;
  const startSave = () => {
    if (!formValidation) return;
    const result = formValidation; setIssues(result.issues);
    if (result.document) { setPreview(result.document); setNotice(tr("本地格式校验通过。请核对下面的版本预览，再保存；服务端将校验 Go 源码与签名。")); }
  };
  return <LabShell title={tr("数据集")} subtitle={tr("保存测评任务、输入与预期结果。修改内容时会创建新版本。")} experimentNav
    actions={<>
      <Button disabled={busy} onClick={() => edit()}>{tr("新建任务集")}</Button>
      <Button disabled={busy} variant="outline" onClick={() => { setImportOpen(true); setImportChecked(false); setNotice(''); setPreview(null); }}>{tr("导入 JSON")}</Button>
    </>}>
    <LabError error={error} onRetry={failedIntent ? () => void submit(failedIntent) : undefined} />
    {notice && <p className="ns-lab-notice" role="status">{notice}</p>}
    <div className="ns-dataset-layout"><Surface className="ns-lab-panel ns-dataset-catalog"><div className="ns-lab-section"><h2>{tr("任务集")}</h2>
      <Button disabled={busy} size="sm" variant="ghost" onClick={() => setRefresh(v => v + 1)}>{tr("刷新档案")}</Button>
    </div>
      {loading ? <LoadingState label={tr("正在读取任务集档案…")} /> : <>{ownCount === 0 && <p className="ns-lab-muted">{tr("你还没有保存自定义任务。新建空白任务集，或导入已有 JSON 文件。")}</p>}{[...groupMap.values()].map(versions => <section className="ns-dataset-family" key={`${versions[0].kind}:${versions[0].benchmark_id}`}><h3>{versions[0].title || versions[0].benchmark_id}</h3><p>{versions[0].kind === 'workspace_custom' ? tr("工作区自定义") : tr("内置任务集")} · {versions[0].benchmark_id}</p><ol>{versions.map(revision => <li key={revision.id}><button disabled={busy} aria-pressed={selectedID === revision.id} onClick={() => { setQuery({ dataset: revision.id }); setDraft(null); setPreview(null); setIssues([]); setImportOpen(false); setError(undefined); setNotice(''); }}><span><strong>{revision.version}</strong>{revision.archived && <em>{tr("已归档")}</em>}</span><small>{revision.cases.length} {tr("个案例 ·")} {revision.created_at ? new Date(revision.created_at).toLocaleDateString() : revision.kind === 'workspace_custom' ? tr("创建时间未知") : tr("内置版本")}</small></button></li>)}</ol></section>)}</>}
      <p className="ns-dataset-scope">{tr("当前支持受限 Go 函数修复、WASI 执行与固定精确评分。每集 1–50 个案例，每例 1–100 组断言；请求总量 ≤64 KiB。")}</p>
    </Surface><div className="ns-dataset-main space-y-4">
      {importOpen && <Surface className="ns-lab-panel"><div className="ns-lab-section"><h2>{tr("导入任务集 JSON")}</h2><Button variant="ghost" size="sm" onClick={() => setImportOpen(false)}>{tr("收起导入")}</Button></div><p className="ns-lab-muted">{tr("粘贴任务规范或选择本地 .json 文件。预览通过后可载入表单继续编辑，再明确保存；导入不会直接启动任务。")}</p>
        <label className="ns-lab-field">{tr("选择 JSON 文件")}<input type="file" accept=".json,application/json" disabled={busy} onChange={async event => { const file = event.target.files?.[0], generation = ++fileEpoch.current, owner = workspace; if (!file) return; setFileError(''); if (file.size > 64 * 1024) { setFileError(tr("文件超过 64 KiB，请缩小或拆分任务集。")); return; } try { const text = await file.text(); if (generation === fileEpoch.current && currentWorkspace.current === owner) { setImportText(text); setImportChecked(true); } } catch { if (generation === fileEpoch.current) setFileError(tr("文件读取失败，请重新选择或粘贴 JSON。")); } }} /></label>
        {fileError && <p role="alert" className="ns-dataset-errors">{fileError}</p>}
        <label className="ns-lab-field ns-dataset-code">{tr("JSON 内容")}<textarea aria-label={tr("JSON 内容")} rows={12} value={importText} onChange={e => { setImportText(e.target.value); setImportChecked(false); }} spellCheck={false} /></label>
        <div className="ns-lab-actions"><Button variant="outline" disabled={busy || !importText.trim()} onClick={() => setImportChecked(true)}>{tr("校验并预览导入")}</Button><Button variant="ghost" disabled={busy} onClick={() => { setImportText(JSON.stringify(exampleDataset(), null, 2)); setImportChecked(true); }}>{tr("载入明确标记的模板示例")}</Button></div>
        {importResult && <><Issues issues={importResult.issues} />{importResult.document && <div className="ns-dataset-import-preview"><p role="status">{tr("格式校验通过 ·")} {importResult.document.title} {tr("· 版本")} {importResult.document.version} · {importResult.document.cases.length} {tr("个案例")}</p><p className="ns-lab-muted">{tr("保存将原样提交上方 JSON 文本，保留 int64 数字精度；服务端再次检查整数边界、Go 源码与签名。确认版本号后保存。")}</p>{!formImport?.document && <p className="ns-lab-notice">{tr("此 JSON 包含超出浏览器安全整数范围的断言，请直接编辑上方 JSON 并保存；结构化表单已禁用，避免数字被舍入。")}</p>}<details className="ns-lab-details"><summary>{tr("核对原始待导入文本")}</summary><pre>{importText}</pre></details><div className="ns-lab-actions"><Button disabled={busy} onClick={() => void submit({ operation: 'create_dataset', workspace_id: workspace, document_json: importText })}>{busy ? tr("正在保存…") : tr("保存导入的不可变版本")}</Button><Button variant="outline" disabled={busy || !formImport?.document} onClick={() => { if (formImport?.document) { setDraft(datasetToDraft(formImport.document)); setCopiedFrom(tr("JSON 导入")); setPreview(null); setIssues([]); setImportOpen(false); setNotice(tr("已载入表单，尚未保存。核对名称、版本与案例后预览保存。")); } }}>{tr("载入表单继续编辑")}</Button></div></div>}</>}
      </Surface>}
      {draft ? <Surface className="ns-lab-panel"><div className="ns-lab-section"><h2>{copiedFrom ? tr("创建新版本") : tr("新建 Go 任务集")}</h2><Button disabled={busy} size="sm" variant="ghost" onClick={() => { setDraft(null); setPreview(null); setIssues([]); setNotice(''); }}>{tr("放弃草稿")}</Button></div>{copiedFrom && <p className="ns-lab-notice">{tr("来源：")}{copiedFrom}{tr("。请填写新的版本号；保存不会覆盖来源版本。")}</p>}
        <fieldset disabled={busy} className="ns-dataset-fields" onChange={() => setPreview(null)}><div className="ns-lab-grid"><label className="ns-lab-field">{tr("任务集名称")}<Input value={draft.title} maxLength={200} onChange={e => setDraft({ ...draft, title: e.target.value })} placeholder={tr("如：项目 API 边界回归")} /></label><label className="ns-lab-field">{tr("任务集标识")}<Input value={draft.benchmark_id} maxLength={64} onChange={e => setDraft({ ...draft, benchmark_id: e.target.value })} placeholder={tr("如：project-api-go")} /></label><label className="ns-lab-field">{tr("版本号")}<Input value={draft.version} maxLength={64} onChange={e => setDraft({ ...draft, version: e.target.value })} placeholder={tr("如：1.0.0")} /></label><label className="ns-lab-field">{tr("版本说明")}<Input value={draft.description || ''} onChange={e => setDraft({ ...draft, description: e.target.value })} placeholder={tr("本版本覆盖什么，或为什么修改")} /></label></div>
          <details className="ns-lab-details"><summary>{tr("来源与许可（可选）")}</summary><div className="ns-lab-grid"><label className="ns-lab-field">{tr("来源")}<Input value={draft.source || ''} onChange={e => setDraft({ ...draft, source: e.target.value })} /></label><label className="ns-lab-field">{tr("许可")}<Input value={draft.license || ''} onChange={e => setDraft({ ...draft, license: e.target.value })} /></label></div></details>
          <p className="ns-dataset-rule"><strong>{tr("评分规则 · 精确匹配")}</strong><span>{tr("输出按声明的 Go 类型比较 JSON 预期值。该例全部断言通过才计为通过；编译、执行与资源失败独立记录。规则随版本保存。")}</span></p>
          <div className="ns-lab-section"><h3>{tr("案例 ·")} {draft.cases.length} / 50</h3><Button type="button" size="sm" variant="outline" disabled={draft.cases.length >= 50} onClick={() => { let i = draft.cases.length + 1; while (draft.cases.some(task => task.id === `case-${i}`)) i++; setDraft({ ...draft, cases: [...draft.cases, blankCase(i)] }); setPreview(null); }}>{tr("添加案例")}</Button></div>
          {draft.cases.map((task, index) => <section className="ns-dataset-case" key={task.rowKey} aria-label={tr("编辑案例 {0}", index + 1)}><div className="ns-lab-section"><h3>{tr("案例")} {String(index + 1).padStart(2, '0')}</h3><Button size="sm" variant="ghost" disabled={draft.cases.length <= 1} onClick={() => { setDraft({ ...draft, cases: draft.cases.filter((_, i) => i !== index) }); setPreview(null); }}>{tr("移除案例")} {index + 1}</Button></div>
            <div className="ns-lab-grid"><label className="ns-lab-field">{tr("案例 ID")}<Input value={task.id} onChange={e => changeCase(index, { id: e.target.value })} /></label><label className="ns-lab-field">{tr("分类")}<Input value={task.category} onChange={e => changeCase(index, { category: e.target.value })} placeholder={tr("如：boundary")} /></label></div>
            <label className="ns-lab-field">{tr("任务描述")}<textarea aria-label={tr("任务描述")} rows={3} value={task.task} onChange={e => changeCase(index, { task: e.target.value })} placeholder={tr("说明函数应完成的行为与边界条件")} /></label>
            <div className="ns-lab-grid ns-dataset-signature"><label className="ns-lab-field">{tr("函数名")}<Input value={task.function} onChange={e => changeCase(index, { function: e.target.value })} /></label><label className="ns-lab-field">{tr("输入类型")}<select value={task.input_type} onChange={e => changeCase(index, { input_type: e.target.value as DraftCase['input_type'] })}>{GO_TYPES.map(type => <option key={type}>{type}</option>)}</select></label><label className="ns-lab-field">{tr("输出类型")}<select value={task.output_type} onChange={e => changeCase(index, { output_type: e.target.value as DraftCase['output_type'] })}>{GO_TYPES.map(type => <option key={type}>{type}</option>)}</select></label></div>
            <p className="ns-lab-hash">func {task.function || '…'}(input {task.input_type}) {task.output_type}</p><label className="ns-lab-field ns-dataset-code">{tr("初始 Go 代码")}<textarea aria-label={tr("初始 Go 代码")} rows={7} spellCheck={false} value={task.faulty_source} onChange={e => changeCase(index, { faulty_source: e.target.value })} placeholder={'package main\n\nfunc Solve(input int) int {\n    // ' + tr('待修复的函数体') + '\n}'} /></label><p className="ns-lab-muted">{tr("单入参、单返回值；仅 bool / string / int / int64 / float64 与一维切片。仅 package main 与指定函数，禁止 import、main、init、额外声明和间接函数调用；不支持 []byte、[]rune、自定义评分器或宿主脚本。保存时由服务端检查源码；模型仅能修改函数体。")}</p>
            <h4>{tr("JSON 输入与预期结果 ·")} {task.assertions.length} / 100</h4>{task.assertions.map((assertion, ai) => <div className="ns-dataset-assertion" key={assertion.rowKey}><span>{ai + 1}</span><label className="ns-lab-field">{tr("输入 JSON")}<textarea aria-label={tr("案例 {0} 断言 {1} 输入 JSON", index + 1, ai + 1)} rows={2} spellCheck={false} value={assertion.input} onChange={e => changeCase(index, { assertions: task.assertions.map((a, i) => i === ai ? { ...a, input: e.target.value } : a) })} placeholder={tr("有效 JSON")} /></label><label className="ns-lab-field">{tr("预期 JSON")}<textarea aria-label={tr("案例 {0} 断言 {1} 预期 JSON", index + 1, ai + 1)} rows={2} spellCheck={false} value={assertion.expected} onChange={e => changeCase(index, { assertions: task.assertions.map((a, i) => i === ai ? { ...a, expected: e.target.value } : a) })} placeholder={tr("有效 JSON")} /></label><Button size="sm" variant="ghost" disabled={task.assertions.length <= 1} aria-label={tr("移除案例 {0} 断言 {1}", index + 1, ai + 1)} onClick={() => changeCase(index, { assertions: task.assertions.filter((_, i) => i !== ai) })}>{tr("移除")}</Button></div>)}<Button size="sm" variant="outline" disabled={task.assertions.length >= 100} onClick={() => changeCase(index, { assertions: [...task.assertions, { rowKey: crypto.randomUUID(), input: '', expected: '' }] })}>{tr("添加输入与预期")}</Button>
          </section>)}
          <p className="ns-lab-muted">{tr("字符串须带双引号；切片使用 JSON 数组。此表单接受 ±9007199254740991 范围内的整数，避免浏览器舍入。任务描述与初始源码会提供给模型，预期结果用于执行后评分。")}</p>
          <Issues issues={issues} /><div className="ns-lab-actions"><Button onClick={startSave}>{tr("校验并预览版本")}</Button><Button variant="outline" disabled={!formValidation?.document} onClick={() => { if (formValidation?.document) download(formValidation.document); }}>{tr("导出草稿 JSON")}</Button></div>
        </fieldset>
        {preview && <div className="ns-dataset-save-preview"><h3>{tr("保存前核对")}</h3><p>{preview.title} · {preview.benchmark_id} / {preview.version} · {preview.cases.length} {tr("个独立案例 · 精确匹配")}</p><JsonView value={preview} title={tr("查看将要保存的完整版本")} /><Button disabled={busy} onClick={() => void submit({ operation: 'create_dataset', workspace_id: workspace, document: preview })}>{busy ? tr("正在保存…") : tr("保存不可变版本")}</Button></div>}
      </Surface> : reading ? <Surface className="ns-lab-panel"><LoadingState label={tr("正在读取冻结任务版本…")} /></Surface> : detail ? <Surface className="ns-lab-panel"><div className="ns-lab-section"><h2>{detail.revision.title || detail.document.title}</h2><span className="ns-dataset-count">{detail.revision.kind === 'workspace_custom' ? tr("工作区自定义") : tr("内置")} · {detail.revision.archived ? tr("已归档") : tr("可用于测评")}</span></div><p>{detail.document.description || tr("此版本尚无说明。")}</p><div className="ns-dataset-meta"><div><small>{tr("版本")}</small><strong>{detail.revision.version}</strong></div><div><small>{tr("独立案例")}</small><strong>{detail.revision.cases.length}</strong></div><div><small>{tr("评分规则")}</small><strong>{detailText ? tr("固定规则") : tr("精确匹配")}</strong></div></div><p className="ns-lab-hash">{tr("任务集")} {detail.revision.benchmark_id}<br />{tr("版本标识")} {detail.revision.id}<br />{tr("内容 SHA-256")} {detail.revision.content_hash}<br />{tr("评分器")} {detail.revision.scorer_version}</p>
        <div className="ns-lab-actions">{!detail.revision.archived && <Button asChild><Link to={`/models/lab?dataset=${encodeURIComponent(detail.revision.id)}`}>{tr("用此版本测评")}</Link></Button>}<Button disabled={busy || detailText} variant="outline" onClick={() => { const raw = detail.document_json || JSON.stringify(detail.document, null, 2); if (detailFormSafe) edit(detail.document); else { setDraft(null); setImportText(raw); setImportOpen(true); setImportChecked(true); setFileError(''); setNotice(tr("此版本含需要保留原始精度的数字，已复制到完整 JSON 编辑器。请修改 version 后保存新版本；原版本不会被覆盖。")); } }}>{tr("复制为新版本")}</Button><Button disabled={busy} variant="outline" onClick={() => download(detail.document, detail.document_json)}>{tr("导出 JSON")}</Button>{detail.revision.kind === 'workspace_custom' && <Button disabled={busy} variant="ghost" onClick={() => void submit({ operation: 'archive_dataset', workspace_id: workspace, id: detail.revision.id, archived: !detail.revision.archived })}>{detail.revision.archived ? tr("恢复此版本") : tr("归档此版本")}</Button>}</div><p className="ns-lab-muted">{tr("版本内容不可覆盖。归档只会从新测评的可选列表中隐藏，不删除历史报告；恢复后可重新使用。")}</p>
        {detail.document.cases.map(task => <details key={task.id} className="ns-lab-details"><summary>{task.id} · {task.category} · {detailText ? tr("{0} 条固定规则", task.rules?.length || 0) : tr("{0} 组断言", task.assertions.length)}</summary><p>{task.task}</p>{detailText ? <JsonView value={{ reviewer: task.reviewer, native_tools: task.native_tools, rules: task.rules, expected_output: task.expected_output }} title={tr("公开任务资料、对话与评分规则")} /> : <><pre>func {task.function}(input {task.input_type}) {task.output_type}{'\n\n'}{task.faulty_source}</pre>{detailFormSafe ? <JsonView value={task.assertions} title={tr("输入与预期结果")} /> : <p className="ns-lab-muted">{tr("断言含高精度数字，请在下方完整原始 JSON 中查看，避免浏览器数值显示舍入。")}</p>}</>}</details>)}<details className="ns-lab-details"><summary>{tr("完整导出规范（含任务、输入、预期与评分规则）")}</summary><pre>{detail.document_json || JSON.stringify(detail.document, null, 2)}</pre></details>
      </Surface> : !importOpen && <Surface className="ns-lab-panel"><EmptyState title={datasets.length ? tr("选择任务集版本") : tr("暂无任务集")} description={datasets.length ? tr("选择一个版本查看案例和评分规则。") : tr("新建一个 Go 任务集，或导入已有的 JSON 文件。")} /></Surface>}
    </div></div>
  </LabShell>;
}
