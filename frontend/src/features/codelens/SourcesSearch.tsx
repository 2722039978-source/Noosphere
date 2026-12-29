import { tr, localizeLabels } from '../../lib/language.ts';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Braces, FolderTree, Search } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CitationChip } from '@/components/workbench/CitationChip';
import { projectFileCandidate } from '@/features/chat/composer-tokens';
import { errMessage, type SourceTrace } from '@/lib/api';
import { SourceFileTree } from './SourceFileTree';
import { projectFileQuery, projectSymbolQuery, projectTextQuery } from './source-queries';
import { useSourcePreview, type SourceScope } from './source-scope';
import { buildSourceTree, isSourceLocation, type SourceHit } from './source-tree';

const STATUS = localizeLabels({ resolved: '已确定目标', candidate: '候选目标', unresolved: '无法确定' });
const RELATION: Record<string, string> = localizeLabels({ call: '调用', calls: '调用', import: '导入', imports: '导入', route: '路由' });
type OpenSource = (hit: SourceHit, trigger: HTMLElement) => void;

function SourceLink({ hit, onOpen }: { hit: SourceHit; onOpen: OpenSource }) {
  return <CitationChip label={hit.file + ':' + hit.start_line} onOpen={trigger => onOpen(hit, trigger)} />;
}

function StaticRelations({ trace, onOpen }: { trace: SourceTrace; onOpen: OpenSource }) {
  if (!trace.relations?.length && !trace.warnings?.length) return null;
  return <details className="border-t border-border-soft pt-2">
    <summary className="w-fit cursor-pointer rounded-control py-2 font-medium">{tr("静态关系")}</summary>
    <div className="space-y-3 pb-2 text-label">
      <p role="status" className="text-text-2">{trace.relations?.length ?? 0} {tr("条关系")}
        {trace.revision && <> {tr("· 版本")} <code>{trace.revision.slice(0, 12)}</code></>}</p>
      {trace.warnings?.map((warning, index) => <p className="text-text-2" key={index}>{warning}</p>)}
      <ul className="divide-y divide-border-soft" aria-label={tr("源码关系")}>
        {trace.relations?.filter(relation => isSourceLocation(relation.source)).map((relation, index) =>
          <li className="space-y-2 py-2" key={index}>
            <p><strong className="font-medium">{RELATION[relation.kind] ?? relation.kind}</strong> · {STATUS[relation.status]}
              {relation.reason && <> · {relation.reason}</>}</p>
            <div className="flex flex-wrap items-center gap-2">
              <SourceLink hit={relation.source} onOpen={onOpen} />
              {isSourceLocation(relation.target) && <><span aria-label={tr("目标")}>→</span><SourceLink hit={relation.target} onOpen={onOpen} /></>}
            </div>
            {relation.candidates?.some(isSourceLocation) && <div className="flex flex-wrap items-center gap-2">
              <span className="text-text-2">{tr("候选")}</span>
              {relation.candidates.filter(isSourceLocation).map((candidate, candidateIndex) =>
                <SourceLink key={candidateIndex} hit={candidate} onOpen={onOpen} />)}
            </div>}
          </li>)}
      </ul>
    </div>
  </details>;
}

function uniqueSymbols(trace?: SourceTrace) {
  const symbols = new Map<string, SourceHit>();
  for (const location of trace?.matches ?? []) {
    if (!isSourceLocation(location) || !location.symbol?.trim()) continue;
    const key = JSON.stringify([location.file, location.start_line, location.symbol]);
    if (!symbols.has(key)) symbols.set(key, location);
  }
  return [...symbols.values()];
}

export function SourcesSearch({ scope, onAnalyze }: { scope: SourceScope; onAnalyze: (path: string) => void }) {
  const [draft, setDraft] = useState('');
  const [term, setTerm] = useState('');
  const [filter, setFilter] = useState('');
  const onOpen = useSourcePreview(scope);
  const queryScope = { ...scope, indexId: scope.projectId };
  const possiblePath = projectFileCandidate(term);
  const filePath = possiblePath && !possiblePath.split('/').includes('.') ? possiblePath : undefined;
  const text = useQuery({ ...projectTextQuery(queryScope, term), enabled: !!term });
  const trace = useQuery({ ...projectSymbolQuery(queryScope, term), enabled: !!term && !!scope.projectId });
  const file = useQuery({ ...projectFileQuery(queryScope, filePath), enabled: !!filePath });
  const pending = !!term && (text.isFetching || trace.isFetching || file.isFetching);
  const hits = (text.data?.results ?? []).filter(isSourceLocation);
  const symbols = uniqueSymbols(trace.data);
  const filePaths = (trace.data?.matches ?? []).filter(isSourceLocation);
  const exact = isSourceLocation(file.data) ? [file.data] : [];
  const tree = buildSourceTree([...exact, ...hits, ...filePaths]);
  const needle = filter.trim().toLocaleLowerCase();
  const visibleHits = !needle ? hits : hits.filter(hit => (hit.file + '\n' + hit.excerpt).toLocaleLowerCase().includes(needle));
  const hasResults = !!(tree.length || symbols.length || hits.length);

  function search() {
    const next = draft.trim();
    if (!next || pending) return;
    setFilter('');
    if (next !== term) setTerm(next);
    else {
      void text.refetch();
      if (scope.projectId) void trace.refetch();
      if (filePath) void file.refetch();
    }
  }

  return <section aria-labelledby="codelens-search-title" className="ns-card min-w-0 space-y-3 rounded-panel border border-border-seam p-4">
    <h2 id="codelens-search-title" className="flex items-center gap-2 text-view font-semibold"><Search aria-hidden="true" className="size-4 text-optics-ink" />{tr("查找资料")}</h2>
    <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); search(); }}>
      <div className="grid min-w-0 flex-1 gap-1">
        <label htmlFor="project-source-search" className="text-label text-text-2">{tr("搜索符号或文件")}</label>
        <Input id="project-source-search" type="search" value={draft} onChange={event => setDraft(event.target.value)}
          placeholder={tr("输入符号名称、文件路径或关键词")} maxLength={300} />
      </div>
      <Button type="submit" variant="secondary" disabled={!draft.trim() || pending}>{pending ? tr("搜索中…") : tr("搜索")}</Button>
    </form>
    {!term && <p className="text-label text-text-3">{tr("匹配到的文件会显示在文件树中。")}</p>}
    {pending && <p role="status" className="text-label text-text-2">{tr("正在查找项目资料…")}</p>}
    {text.error && <p role="alert" className="break-words text-label text-err">{tr("内容搜索失败。")}{errMessage(text.error)}</p>}
    {trace.error && <p role="alert" className="break-words text-label text-err">{tr("符号搜索失败。")}{errMessage(trace.error)}</p>}
    {text.data?.partial && <p role="status" className="text-label text-text-2">{tr("本次搜索只覆盖部分文件或已达到结果上限。")}</p>}
    {term && !pending && !hasResults && (!text.error || !!trace.data) && <p role="status" className="text-label text-text-2">{tr("没有找到匹配的资料。")}</p>}
    {hasResults && <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,.75fr)_minmax(0,1.25fr)]">
      {tree.length > 0 && <section aria-labelledby="source-tree-title" className="ns-well min-w-0 self-start rounded-panel border border-border-seam p-3">
        <h3 id="source-tree-title" className="mb-2 flex items-center gap-2 text-ui font-semibold"><FolderTree aria-hidden="true" className="size-4 text-text-2" />{tr("搜索结果文件树")}</h3>
        <SourceFileTree key={term} nodes={tree} onOpen={onOpen} />
      </section>}
      {(symbols.length > 0 || hits.length > 0) && <div className="min-w-0 space-y-4">
        {symbols.length > 0 && <section aria-labelledby="source-symbols-title" className="ns-shell min-w-0 space-y-1 rounded-panel border border-border-seam px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <h3 id="source-symbols-title" className="flex items-center gap-2 text-ui font-semibold"><Braces aria-hidden="true" className="size-4 text-optics-ink" />{tr("符号")}</h3>
            <span className="font-mono tabular-nums text-label text-text-3" aria-label={symbols.length + (" " + tr("个符号"))}>{symbols.length}</span>
          </div>
          <ul className="divide-y divide-border-soft">
            {symbols.map(hit => <li key={JSON.stringify([hit.file, hit.start_line, hit.symbol])} className="flex flex-wrap items-baseline gap-2 py-2 text-label">
              <strong className="min-w-0 break-all font-medium">{hit.symbol}</strong><SourceLink hit={hit} onOpen={onOpen} />
            </li>)}
          </ul>
        </section>}
        {hits.length > 0 && <section aria-labelledby="source-hits-title" className="ns-shell min-w-0 space-y-2 rounded-panel border border-border-seam px-3 py-2">
          <h3 id="source-hits-title" className="text-ui font-semibold">{tr("内容匹配")}</h3>
          {hits.length > 3 && <Input aria-label={tr("筛选当前搜索结果")} value={filter} onChange={event => setFilter(event.target.value)} placeholder={tr("筛选文件名或代码片段")} />}
          {needle && <p role="status" className="text-label text-text-3">{tr("显示")} <code>{visibleHits.length} / {hits.length}</code> {tr("条")}</p>}
          <ul className="divide-y divide-border-soft">
            {visibleHits.map((hit, index) => <li key={JSON.stringify([hit.file, hit.start_line, index])} className="min-w-0 py-2">
              <details className="text-label">
                <summary className="w-fit max-w-full cursor-pointer break-all rounded-control py-1 font-mono">{hit.file}:{hit.start_line}</summary>
                {hit.excerpt && <pre className="ns-well my-2 max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-control border border-border-seam p-2 font-mono">{hit.excerpt}</pre>}
                <div className="flex flex-wrap items-center gap-2 py-1"><SourceLink hit={hit} onOpen={onOpen} />
                  <Button type="button" size="sm" variant="ghost" onClick={() => onAnalyze(hit.file)}>{tr("在文件分析中打开")}</Button></div>
              </details>
            </li>)}
          </ul>
        </section>}
      </div>}
    </div>}
    {!!trace.data && <StaticRelations trace={trace.data} onOpen={onOpen} />}
  </section>;
}
