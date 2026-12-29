import { tr } from '../lib/language.ts';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, errMessage, type ArtifactRecord, type SourceExcerpt, type SourceLocation } from '@/lib/api';
import { sourcePreviewLines, sourcePreviewWindow } from '@/components/workbench/source-preview';
import '@/components/workbench/source-preview.css';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

function EvidenceDrawer({ label, title, description, children }: {
  label: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><Button variant="outline" size="sm" type="button" className="max-w-full whitespace-normal text-left">{label}</Button></DialogTrigger>
    <DialogContent className="!left-auto !right-0 !top-0 !h-dvh !w-full !max-w-[min(100vw,44rem)] !translate-x-0 !translate-y-0 content-start !rounded-none overflow-y-auto border-l border-border-soft">
      <DialogTitle className="break-all pr-10">{title}</DialogTitle>
      <DialogDescription>{description}</DialogDescription>
      {open && children}
    </DialogContent>
  </Dialog>;
}

export function SourceEvidenceButton({ workspaceId, location, label }: { workspaceId: string; location: SourceLocation; label?: string }) {
  const endLine = Math.min(location.end_line, location.start_line + 199);
  return <EvidenceDrawer label={label ?? `${location.file}:${location.start_line}`} title={location.file} description={tr("源码 · 第 {0} 至 {1} 行", location.start_line, location.end_line)}>
    <SourceEvidence key={`${workspaceId}:${location.file}:${location.start_line}:${endLine}:${location.source_hash}`} workspaceId={workspaceId} location={{ ...location, end_line: endLine }} />
  </EvidenceDrawer>;
}

export function SourceEvidence({ workspaceId, location, snapshot, snapshotLabel = tr("回答时保存的节选"), focusCited = false }: {
  workspaceId: string; location: SourceLocation; snapshot?: string; snapshotLabel?: string; focusCited?: boolean;
}) {
  const { file, start_line, end_line, source_hash } = location;
  const [result, setResult] = useState<SourceExcerpt>();
  const [error, setError] = useState('');
  const firstCited = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let active = true;
    setResult(undefined);
    setError('');
    async function load() {
      const target = { file, start_line, end_line, source_hash };
      let request = sourcePreviewWindow(target);
      let value = await api.codelensSource(workspaceId, request);
      if (!active) return;
      if (value?.matches_version && request.start_line < start_line && typeof value.excerpt === 'string'
        && sourcePreviewLines(value.excerpt, value.start_line, value.end_line).length <= start_line - request.start_line) {
        // The server limits excerpt length. Context above a long line can consume it.
        request = { ...target, end_line: Math.min(target.end_line, target.start_line + 199) };
        value = await api.codelensSource(workspaceId, request);
      }
      if (!active) return;
      if (!value || value.file !== file || value.start_line !== request.start_line ||
        !Number.isSafeInteger(value.end_line) || value.end_line < request.start_line || value.end_line > request.end_line) {
        setError(tr("源码响应与请求位置不一致。"));
        return;
      }
      setResult(value);
    }
    void load().catch(cause => { if (active) setError(errMessage(cause)); });
    return () => { active = false; };
  }, [workspaceId, file, start_line, end_line, source_hash]);

  const versionChanged = result && (!result.matches_version || Boolean(source_hash && result.source_hash !== source_hash));
  const excerpt = !versionChanged && typeof result?.excerpt === 'string' ? result.excerpt : undefined;
  useEffect(() => {
    const row = firstCited.current;
    if (excerpt === undefined || !row) return;
    row.scrollIntoView({ block: 'nearest' });
    if (focusCited && document.activeElement?.hasAttribute('data-inspector-heading')) row.focus({ preventScroll: true });
  }, [excerpt, focusCited]);

  if (!result && !error) return <p role="status">{tr("正在核对源码版本…")}</p>;
  return <div className="grid min-w-0 gap-3">
    {source_hash && <p className="break-all text-meta text-text-3">{tr("引用版本")} <code>{source_hash}</code></p>}
    {versionChanged && <p role="status" className="text-label text-text-2">{tr("文件内容已变化。可以更新索引并重新追踪。")}</p>}
    {error && <p role="alert" className="text-label text-signal">{error}</p>}
    {excerpt !== undefined && result ? <>
      <pre aria-label={tr("带行号的源码")} className="ns-well max-h-[66vh] overflow-auto rounded-panel border border-border-seam py-2 font-mono text-label leading-5">
        <code className="block min-w-max">{sourcePreviewLines(excerpt, result.start_line, result.end_line).map(row => {
          const cited = row.line >= start_line && row.line <= end_line;
          const focusTarget = focusCited && row.line === start_line;
          return <span key={row.line} data-line={row.line} data-cited={cited} data-inspector-focus-target={focusTarget ? '' : undefined}
            tabIndex={focusTarget ? -1 : undefined} ref={row.line === start_line ? firstCited : undefined} className="ns-source-line flex gap-3 px-3">
            <span className="min-w-8 shrink-0 select-none text-right text-text-3" aria-label={tr("第 {0} 行", row.line)}>{row.line}</span>
            <span>{row.text || '\u00a0'}</span>
          </span>;
        })}</code>
      </pre>
      {excerpt.endsWith('\n[truncated]') && <p className="text-meta text-text-3">{tr("源码节选已截断。")}</p>}
    </> : snapshot ? <div className="grid gap-2">
      <p className="text-label font-medium">{snapshotLabel}</p>
      <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-panel border border-border-soft bg-bg-app p-3 text-label">{snapshot}</pre>
    </div> : !error && !versionChanged && <p role="status" className="text-text-3">{tr("此位置暂时没有可显示的源码。")}</p>}
  </div>;
}

export function ArtifactEvidenceButton({ workspaceId, id, path, record }: { workspaceId: string; id: string; path: string; record?: ArtifactRecord }) {
  return <EvidenceDrawer label={tr("打开 REA 记录")} title={path} description={tr("REA 编译产物分析")}>
    <ArtifactEvidence key={`${workspaceId}:${id}`} workspaceId={workspaceId} id={id} initial={record} />
  </EvidenceDrawer>;
}

export function ArtifactEvidence({ workspaceId, id, initial }: { workspaceId: string; id: string; initial?: ArtifactRecord }) {
  const [result, setResult] = useState(initial);
  const [error, setError] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  useEffect(() => {
    if (initial) return;
    let active = true;
    void api.codelensGetArtifact(workspaceId, id).then(value => { if (active) setResult(value); }, cause => { if (active) setError(errMessage(cause)); });
    return () => { active = false; };
  }, [workspaceId, id, initial]);
  if (error) return <p role="alert" className="text-err">{error}</p>;
  if (!result) return <p role="status">{tr("正在读取 REA 记录…")}</p>;
  return <>
    <dl className="space-y-2 break-all text-xs text-text-2">
      <div><dt className="font-semibold">{tr("工具")}</dt><dd>{result.tool}</dd></div>
      <div><dt className="font-semibold">{tr("文件 SHA-256")}</dt><dd>{result.source_hash}</dd></div>
      <div><dt className="font-semibold">{tr("分析时间")}</dt><dd>{new Date(result.observed_at).toLocaleString()}</dd></div>
    </dl>
    <Button variant="outline" size="sm" type="button" onClick={() => setShowRaw(value => !value)}>{showRaw ? tr("返回分析结果") : tr("查看原始 JSON")}</Button>
    <pre className="max-h-[66vh] overflow-auto whitespace-pre-wrap break-words border border-border-soft p-3 text-xs">{JSON.stringify(showRaw ? result.evidence : result.evidence.normalized_result, null, 2)}</pre>
  </>;
}
