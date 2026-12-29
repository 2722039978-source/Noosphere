import { tr, localizeLabels } from '../../lib/language.ts';
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from 'react-router-dom';
import { Plus, Search } from "lucide-react";
import { useBackend } from "@/hooks/useBackend";
import { errMessage, type SearchHit } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Surface } from "@/components/ui/surface";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { EmptyState } from "@/components/ui/feedback";
import { ViewHeader } from "@/components/workbench/ViewHeader";
import { KnowledgePanel } from './KnowledgePanel';

const TYPE_LABEL: Record<string, string> = localizeLabels({
  working: "工作记忆",
  episodic: "情景记忆",
  semantic: "语义记忆",
  procedural: "程序记忆",
});

export function NebulaPage() {
  const [search] = useSearchParams();
  const history = search.get('view') === 'history';
  const nextView = new URLSearchParams(search);
  if (history) nextView.delete('view');
  else nextView.set('view', 'history');
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-workspace-page="nebula">
      <ViewHeader title={history ? tr("历史记忆") : tr("记忆")} actions={(
        <Button asChild variant="outline" size="sm">
            <Link to={{ search: nextView.toString() }}>{history ? tr("已保存的记忆") : tr("历史记忆")}</Link>
        </Button>
      )} />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto min-w-0 max-w-[880px] px-4 py-6 sm:px-6">
          {history ? <MemoryArchive /> : <KnowledgePanel />}
        </div>
      </div>
    </div>
  );
}

function MemoryArchive() {
  const backend = useBackend();
  const { sessions, loadSessions, createSession, storeMemory, searchMemories } = backend;
  const [activeId, setActiveId] = useState("");
  const [memoryInput, setMemoryInput] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<SearchHit[]>([]);
  const [searched, setSearched] = useState(false);
  const [creating, setCreating] = useState(false);
  const [storing, setStoring] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const alive = useRef(true);
  const selection = useRef(0);

  useEffect(() => {
    alive.current = true;
    void loadSessions();
    return () => { alive.current = false; selection.current++; };
  }, [loadSessions]);

  const selectSession = (id: string) => {
    selection.current++;
    setActiveId(id); setSearchResults([]); setSearched(false);
    setError(''); setNotice(''); setStoring(false); setSearching(false);
  };

  const handleCreate = async () => {
    if (creating) return;
    setCreating(true); setError(''); setNotice('');
    try {
      const id = await createSession("session-" + Date.now());
      if (alive.current) { selectSession(id); setNotice(tr("记忆会话已创建。")); }
    } catch (e) { if (alive.current) setError(errMessage(e)); }
    finally { if (alive.current) setCreating(false); }
  };

  const handleStore = async () => {
    if (!activeId || !memoryInput.trim() || storing) return;
    const epoch = selection.current;
    const submitted = memoryInput;
    setStoring(true); setError(''); setNotice('');
    try {
      await storeMemory(activeId, submitted);
      if (!alive.current || epoch !== selection.current) return;
      setMemoryInput(current => current === submitted ? '' : current);
      setSearchResults([]); setSearched(false); setNotice(tr("已存储到当前记忆会话。"));
      void loadSessions();
    } catch (e) {
      if (alive.current && epoch === selection.current) setError(errMessage(e));
    } finally {
      if (alive.current && epoch === selection.current) setStoring(false);
    }
  };

  const handleSearch = async () => {
    if (!activeId || !searchQuery.trim() || searching) return;
    const epoch = selection.current;
    setSearching(true); setSearched(false); setError(''); setNotice('');
    try {
      const r = await searchMemories(activeId, searchQuery);
      if (!alive.current || epoch !== selection.current) return;
      setSearchResults(r.results || []);
      setSearched(true);
    } catch (e) {
      if (alive.current && epoch === selection.current) {
        setError(errMessage(e)); setSearchResults([]);
      }
    } finally {
      if (alive.current && epoch === selection.current) setSearching(false);
    }
  };

  const activeSession = sessions.find((s) => s.id === activeId);

  return (
    <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[192px_minmax(0,1fr)]">
      <aside className="ns-well grid min-w-0 gap-3 rounded-panel border border-border-seam p-3" aria-label={tr("记忆会话列表")}>
        <h2 className="text-label font-medium text-text-2">{tr("记忆会话")}</h2>
        <Button variant="outline" size="sm" disabled={creating} className="justify-start" onClick={() => void handleCreate()}>
          <Plus aria-hidden="true" />{creating ? tr("创建中…") : tr("新建会话")}
        </Button>
        <div className="flex max-h-48 min-w-0 flex-col gap-1 overflow-y-auto xl:max-h-80">
          {sessions.map(session => (
            <Button key={session.id} type="button" variant="ghost" size="sm" aria-pressed={activeId === session.id}
              onClick={() => selectSession(session.id)} className="min-w-0 justify-between px-2 text-left aria-pressed:ns-key aria-pressed:bg-surface-card aria-pressed:text-amber-ink">
              <span className="truncate">{session.name}</span>
              {session.memory_count != null && <span className="shrink-0 font-mono text-meta text-text-3">{session.memory_count}</span>}
            </Button>
          ))}
          {!sessions.length && <p className="py-2 text-label text-text-3">{tr("暂无会话。")}</p>}
        </div>
      </aside>
      <div className="flex min-w-0 flex-col gap-4">
          <Surface className="ns-card px-4 py-4">
          <h2 className="mb-4 text-ui font-semibold">{tr("记忆存储与检索")}</h2>
          <div className="flex min-w-0 flex-wrap gap-2">
            <Input
              placeholder={tr("输入要存储的记忆内容…")}
              aria-label={tr("历史记忆内容")}
              value={memoryInput}
              onChange={(e) => setMemoryInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && void handleStore()}
              className="min-w-0 flex-[1_1_12rem]"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={handleStore}
              disabled={storing || !activeId || !memoryInput.trim()}
            >
              {storing ? tr("存储中…") : tr("存储")}
            </Button>
          </div>
          <div className="mt-3 flex min-w-0 flex-wrap gap-2 border-t border-border-soft pt-3">
            <Input
              placeholder={activeId ? tr("语义搜索记忆…") : tr("请先选择记忆会话")}
              aria-label={tr("搜索历史记忆")}
              value={searchQuery}
              disabled={searching}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && void handleSearch()}
              className="min-w-0 flex-[1_1_12rem]"
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={handleSearch}
              disabled={searching || !activeId || !searchQuery.trim()}
            >
              <Search aria-hidden="true" />{searching ? tr("搜索中…") : tr("搜索")}
            </Button>
          </div>
          {error && <p role="alert" className="mt-3 text-label text-signal">{error}</p>}
          {(notice || storing || searching) && <p role="status" className="mt-3 text-label text-text-2">{storing ? tr("正在存储记忆…") : searching ? tr("正在检索记忆…") : notice}</p>}
        </Surface>

        <div className="flex flex-col gap-3">
          {activeSession && (
            <p className="text-label text-text-3">
              {activeSession.name}{activeSession.memory_count != null && <> · <span className="font-mono">{activeSession.memory_count}</span> {tr("条记忆")}</>}
            </p>
          )}

          {searched && searchResults.length === 0 && (
            <EmptyState
              title={tr("没有匹配「{0}」的记忆", searchQuery)}
            />
          )}

          {searchResults.map((r, i) => {
            const rec = r.record;
            return (
              <Surface key={r.key || i} className="ns-card min-w-0 px-4 py-4">
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <Badge variant="outline">
                        {TYPE_LABEL[rec?.type ?? ""] ?? rec?.type ?? tr("语义记忆")}
                      </Badge>
                      <span className="text-label text-text-3">
                        {tr("相关度")} <span className="font-mono">{typeof r.score === "number" ? r.score.toFixed(3) : r.score}</span>
                      </span>
                      {rec?.importance != null && (
                        <span className="text-label text-text-3">
                          {tr("重要度")} <span className="font-mono">{Number(rec.importance).toFixed(2)}</span>
                        </span>
                      )}
                    </div>
                    <div className="wrap-anywhere whitespace-pre-wrap text-ui text-text-1">
                      {rec?.content || "—"}
                    </div>
                    {rec?.metadata && Object.keys(rec.metadata).length > 0 && (
                      <details className="mt-3 text-label"><summary className="cursor-pointer rounded-control py-1">{tr("记录元数据")}</summary><div className="mt-2 flex flex-wrap gap-2">
                        {Object.entries(rec.metadata).map(([k, v]) => (
                          <Badge key={k} variant="secondary" className="max-w-full wrap-anywhere whitespace-normal">
                            {k}: {String(v)}
                          </Badge>
                        ))}
                      </div></details>
                    )}
              </Surface>
            );
          })}

          {!searched && (
            <p className="py-3 text-ui text-text-3">
              {activeId ? tr("输入关键词查看这段历史会话的记忆。") : tr("选择一段记忆会话。")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
