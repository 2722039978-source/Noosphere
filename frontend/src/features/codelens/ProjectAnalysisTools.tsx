import { tr } from '../../lib/language.ts';
import { useEffect, useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArtifactEvidence } from '@/components/CodeLensEvidence';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useInspector } from '@/components/workbench/Inspector';
import { api, errMessage, type ArtifactRecord, type ArtifactTool } from '@/lib/api';
import { useEvidenceDraft } from './evidence-draft';
import { artifactCitation } from './project-evidence';
import { sourceScopeCurrent, useSourcePreview, type SourceScope } from './source-scope';
import { sourcePathParts } from './source-tree';

interface AnalysisResult {
  entities?: { type: string; name: string; line: number }[];
  error?: string;
}

interface FileSelection { path: string }

export function ProjectAnalysisTools({ scope, selection }: { scope: SourceScope; selection?: FileSelection }) {
  return <div className="grid gap-3">
    <FileAnalysis scope={scope} selection={selection} />
    <ArtifactAnalysis scope={scope} />
  </div>;
}

function FileAnalysis({ scope, selection }: { scope: SourceScope; selection?: FileSelection }) {
  const [file, setFile] = useState('');
  const disclosure = useRef<HTMLDetailsElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const { hash } = useLocation();
  const onOpen = useSourcePreview(scope);
  const validPath = !!sourcePathParts(file.trim());
  const result = useMutation({
    mutationFn: async (path: string) => {
      if (!sourceScopeCurrent(scope, false)) return;
      const analysis = await api.codelensAnalyze(scope.projectPath, path) as AnalysisResult;
      if (analysis?.error) throw new Error(analysis.error);
      if (sourceScopeCurrent(scope, false)) return { file: path, entities: analysis?.entities ?? [] };
    },
  });
  const reset = result.reset;
  useEffect(() => {
    if (!selection && hash !== '#file-analysis') return;
    if (disclosure.current) disclosure.current.open = true;
    if (selection) {
      setFile(selection.path);
      reset();
      disclosure.current?.scrollIntoView({ block: 'nearest' });
      input.current?.focus({ preventScroll: true });
    }
  }, [hash, selection, reset]);
  const entities = result.data?.entities ?? [];
  const analyzed = result.data?.file;

  return <details ref={disclosure} id="file-analysis" className="ns-shell min-w-0 rounded-panel border border-border-seam px-4 py-1">
    <summary className="w-fit cursor-pointer rounded-control py-2 text-ui font-medium">{tr("文件结构")}</summary>
    <div className="space-y-3 py-2">
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); if (validPath && !result.isPending) result.mutate(file.trim()); }}>
        <div className="grid min-w-0 flex-1 gap-1">
          <label htmlFor="analysis-path" className="text-label text-text-2">{tr("分析文件路径")}</label>
          <Input id="analysis-path" ref={input} value={file} onChange={event => setFile(event.target.value)}
            placeholder={tr("输入项目内的相对路径")} maxLength={1024} />
        </div>
        <Button type="submit" variant="secondary" disabled={!validPath || result.isPending}>{result.isPending ? tr("分析中…") : tr("分析")}</Button>
      </form>
      {file.trim() && !validPath && <p className="text-label text-text-3">{tr("请输入当前项目内的相对路径。")}</p>}
      {result.error && <p role="alert" className="break-words text-label text-err">{errMessage(result.error)}</p>}
      {analyzed && !entities.length && <p role="status" className="text-label text-text-3">{tr("此文件没有返回可展示的函数或类型。")}</p>}
      {analyzed && entities.length > 0 && <ul aria-label={tr("文件结构")} className="divide-y divide-border-soft">
        {entities.map((entity, index) => <li key={index} className="flex flex-wrap items-center gap-2 py-2 text-label">
          <strong className="break-all font-medium">{entity.name}</strong>
          <span className="text-text-3">{entity.type}</span>
          {Number.isSafeInteger(entity.line) && entity.line > 0 && <Button type="button" size="sm" variant="ghost" className="font-mono"
            onClick={event => onOpen({ file: analyzed, start_line: entity.line, end_line: entity.line, symbol: entity.name }, event.currentTarget)}>
            {tr("第 {0} 行", entity.line)}
          </Button>}
        </li>)}
      </ul>}
    </div>
  </details>;
}

function ArtifactAnalysis({ scope }: { scope: SourceScope }) {
  const [path, setPath] = useState('');
  const [tool, setTool] = useState<ArtifactTool>('inspect-pe-imports');
  const navigate = useNavigate();
  const { openInspection } = useInspector();
  const validPath = !!sourcePathParts(path.trim());
  const result = useMutation({
    mutationFn: async () => {
      if (!sourceScopeCurrent(scope, false)) return;
      const record = await api.codelensInspectArtifact(scope.workspaceId, path.trim(), tool);
      if (sourceScopeCurrent(scope, false)) return record;
    },
  });

  function inspect(record: ArtifactRecord, trigger: HTMLElement) {
    if (!sourceScopeCurrent(scope, false)) return;
    openInspection({
      title: record.path,
      description: record.tool === 'inspect-pe-imports' ? tr("PE 导入表") : tr("Go 构建信息"),
      content: <ArtifactEvidence key={record.id} workspaceId={scope.workspaceId} id={record.id} initial={record} />,
    }, trigger);
  }

  function attach(record: ArtifactRecord) {
    if (!sourceScopeCurrent(scope, false)) return;
    useEvidenceDraft.getState().attach({ citation: artifactCitation(scope.workspaceId, record), projectPath: scope.projectPath });
    navigate('/chat');
  }

  return <details className="ns-shell min-w-0 rounded-panel border border-border-seam px-4 py-1">
    <summary className="w-fit cursor-pointer rounded-control py-2 text-ui font-medium">{tr("产物分析")}</summary>
    <div className="space-y-3 py-2">
      <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); if (validPath && !result.isPending) result.mutate(); }}>
        <div className="grid min-w-0 flex-1 gap-1">
          <label htmlFor="artifact-source-path" className="text-label text-text-2">{tr("产物相对路径")}</label>
          <Input id="artifact-source-path" value={path} onChange={event => setPath(event.target.value)}
            placeholder={tr("输入项目内的可执行文件路径")} maxLength={1024} />
        </div>
        <div className="grid gap-1">
          <label htmlFor="artifact-source-tool" className="text-label text-text-2">{tr("产物分析类型")}</label>
          <Select value={tool} onValueChange={value => setTool(value as ArtifactTool)}>
            <SelectTrigger id="artifact-source-tool"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="inspect-pe-imports">{tr("PE 导入表")}</SelectItem>
              <SelectItem value="inspect-go-binary">{tr("Go 构建信息")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" variant="secondary" disabled={!validPath || result.isPending}>{result.isPending ? tr("分析中…") : tr("分析产物")}</Button>
      </form>
      {path.trim() && !validPath && <p className="text-label text-text-3">{tr("请输入当前项目内的相对路径。")}</p>}
      {result.error && <p role="alert" className="break-words text-label text-err">{errMessage(result.error)}</p>}
      {result.data && <div className="space-y-2 text-label" aria-label={tr("产物分析结果")}>
        <p role="status" className="break-all">{tr("已保存")} <code>{result.data.path}</code></p>
        <p className="break-all text-text-3">SHA-256 <code>{result.data.source_hash}</code></p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={event => inspect(result.data!, event.currentTarget)}>{tr("打开 REA 记录")}</Button>
          <Button type="button" variant="secondary" size="sm" onClick={() => attach(result.data!)}>{tr("带入对话")}</Button>
        </div>
      </div>}
    </div>
  </details>;
}
