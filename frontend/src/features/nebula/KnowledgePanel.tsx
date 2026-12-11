import { localMinute, expiryInstant } from './local-expiry';
import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, FileCode2, GitBranch, ListChecks, MessageSquare, Plus, Terminal } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, errMessage, type KnowledgeMemory, type KnowledgeSource } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { selectSessionList, type ChatMessage, useChatStore } from '@/features/chat/chat-store';
import { sessionWorkspaceId } from '@/features/chat/chat-backup';
import { SourceEvidence, SourceEvidenceButton } from '@/components/CodeLensEvidence';
import { InspectorContext } from '@/components/workbench/Inspector';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

const categories = { convention: '项目约定', decision: '设计决策', preference: '稳定偏好', solution: '已验证方案' };
const statuses = { proposed: '待确认', confirmed: '已确认', paused: '已暂停', rejected: '已拒绝', superseded: '已被替代' };
const field = 'min-w-0 max-w-full rounded-control border border-border-strong bg-bg-input px-3 py-2 text-ui text-text-1';
const summary = 'w-fit cursor-pointer rounded-control px-1 py-1 text-label font-medium text-text-2';
const groups = [
  { id: 'commands', title: '命令', empty: '暂无命令。', icon: Terminal, tone: 'text-optics-ink [--lightguide-color:var(--accent-optics)]' },
  { id: 'convention', title: '约定', empty: '暂无约定。', icon: ListChecks, tone: 'text-amber-ink' },
  { id: 'decision', title: '决策', empty: '暂无决策。', icon: GitBranch, tone: 'text-text-2 [--lightguide-color:var(--text-3)]' },
  { id: 'other', title: '其他记忆', empty: '', icon: MessageSquare, tone: 'text-text-2 [--lightguide-color:var(--border-strong)]' },
] as const;
type KnowledgeInput = Parameters<typeof api.saveKnowledge>[1];

function memoryAnchor(id: string) {
  return 'memory-' + encodeURIComponent(id);
}

interface Editor {
  mode: 'new' | 'edit' | 'replace';
  current?: KnowledgeMemory;
  content: string;
  category: KnowledgeMemory['category'];
  source: KnowledgeSource;
  expiry: string;
  pending: boolean;
}

const freshEditor = (): Editor => ({
  mode: 'new', content: '', category: 'decision', source: { kind: 'note' }, expiry: '', pending: false,
});

export function KnowledgePanel() {
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const workspace = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId));
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const projectPath = workspace?.project_path ?? '';
  if (!workspaceReady) return <p role="status" className="text-label text-text-3">正在读取工作区…</p>;
  return <WorkspaceKnowledge key={[workspaceId, projectPath].join('|')} workspaceId={workspaceId} projectPath={projectPath}
    name={workspace?.name ?? '本地工作区'} />;
}

function WorkspaceKnowledge({ workspaceId, projectPath, name }: { workspaceId: string; projectPath: string; name: string }) {
  const { hash, key: locationKey } = useLocation();
  const queryClient = useQueryClient();
  const [items, setItems] = useState<KnowledgeMemory[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [deleting, setDeleting] = useState<KnowledgeMemory | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const alive = useRef(true);
  const mutating = useRef(false);
  const loadGeneration = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  const removeButton = useRef<HTMLButtonElement | null>(null);
  const editorButton = useRef<HTMLButtonElement | null>(null);
  const restoreEditorFocus = useRef(false);
  const handledLocation = useRef('');

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setLoading(true);
    setError('');
    try {
      const result = await api.listKnowledge(workspaceId);
      if (alive.current && generation === loadGeneration.current) {
        setItems((result.memories ?? []).filter(item => item.workspace_id === workspaceId && (item.source.project_path ?? '') === projectPath));
      }
    } catch (error) {
      if (alive.current && generation === loadGeneration.current) setError(errMessage(error));
    } finally {
      if (alive.current && generation === loadGeneration.current) setLoading(false);
    }
  }, [workspaceId, projectPath]);
  useEffect(() => {
    alive.current = true;
    void load();
    return () => { alive.current = false; loadGeneration.current++; };
  }, [load]);

  useEffect(() => {
    if (loading || !hash.startsWith('#memory-') || handledLocation.current === locationKey ||
      !items.some(item => '#' + memoryAnchor(item.id) === hash)) return;
    const item = document.getElementById(hash.slice(1));
    if (!item) {
      setFilter('');
      setCategoryFilter('all');
      setStatusFilter('all');
      return;
    }
    handledLocation.current = locationKey;
    item.scrollIntoView({ block: 'nearest' });
    item.focus({ preventScroll: true });
  }, [hash, locationKey, loading, items, filter, categoryFilter, statusFilter]);

  useEffect(() => {
    if (editor || busy || loading || !restoreEditorFocus.current) return;
    restoreEditorFocus.current = false;
    if (document.activeElement !== document.body) return;
    const button = editorButton.current;
    if (button?.isConnected && !button.disabled) button.focus();
    if (document.activeElement === document.body) title.current?.focus();
  }, [editor, busy, loading]);

  function closeEditor() {
    restoreEditorFocus.current = true;
    setEditor(null);
  }

  async function change(operation: () => Promise<void>, feedback: string) {
    if (mutating.current) return;
    const state = useWorkspaceStore.getState();
    if (state.activeId !== workspaceId || (state.workspaces.find(ws => ws.id === workspaceId)?.project_path ?? '') !== projectPath) {
      setError('当前工作区或项目已变化，请重新打开记忆。');
      return;
    }
    mutating.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await operation();
      void queryClient.invalidateQueries({ queryKey: ['command-knowledge', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['notebook-memory-count', workspaceId] });
      if (!alive.current) return;
      setNotice(feedback);
      await load();
    } catch (error) {
      if (alive.current) setError(errMessage(error));
    } finally {
      mutating.current = false;
      if (alive.current) setBusy(false);
    }
  }

  function save(input: KnowledgeInput, feedback: string, dismissEditor = false) {
    void change(async () => {
      await api.saveKnowledge(workspaceId, { ...input, expected_project_path: projectPath });
      if (alive.current && dismissEditor) closeEditor();
    }, feedback);
  }

  function edit(item: KnowledgeMemory, mode: 'edit' | 'replace', button: HTMLButtonElement) {
    editorButton.current = button;
    setEditor({
      mode, current: item, content: item.content, category: item.category,
      source: mode === 'replace' ? { kind: 'note' } : item.source,
      expiry: item.valid_until ? localMinute(item.valid_until) : '',
      pending: item.status === 'proposed',
    });
    setError('');
    setNotice('');
  }

  function saveEditor() {
    if (!editor) return;
    const { current, mode, content, category, source, expiry, pending } = editor;
    const until = expiryInstant(expiry, current?.valid_until);
    if (until === null) {
      setError('请输入有效的到期时间。');
      return;
    }
    const currentStatus = current?.status === 'rejected' ? 'proposed' : current?.status;
    const status = mode === 'replace' ? 'confirmed' : mode === 'edit' ? currentStatus : pending ? 'proposed' : 'confirmed';
    save({
      ...(mode === 'edit' ? current : {}),
      content, category, source, status,
      ...(mode === 'replace' ? { supersedes: current?.id, supersedes_revision: current?.revision } : {}),
      valid_until: until,
    }, status === 'proposed' ? '已保存为待确认。' : '记忆已保存。', true);
  }

  function remove(item: KnowledgeMemory) {
    void change(async () => {
      const result = await api.deleteKnowledge(workspaceId, item.id, {
        revision: item.revision, expected_project_path: projectPath,
      });
      if (!result.deleted) throw new Error('删除未确认，请重新读取记忆。');
      const { source } = item;
      if (source.kind === 'chat' && source.session_id && source.message_id) {
        const store = useChatStore.getState();
        const session = store.sessions.find(entry => entry.id === source.session_id && sessionWorkspaceId(entry) === workspaceId);
        if (session?.messages.some(message => message.id === source.message_id && message.role === 'user' && message.sourceProjectPath === projectPath)) {
          store.updateMessage(session.id, source.message_id, { memoryCandidateDismissed: true });
        }
      }
      if (alive.current) {
        setDeleting(null);
        setItems(current => current.filter(memory => memory.id !== item.id));
        setEditor(current => current?.current?.id === item.id ? null : current);
      }
    }, '记忆已删除。');
  }

  const filtered = Boolean(filter.trim()) || categoryFilter !== 'all' || statusFilter !== 'all';
  const term = filter.trim().toLocaleLowerCase();
  const visibleItems = filtered ? items.filter(item =>
    item.content.toLocaleLowerCase().includes(term)
    && (categoryFilter === 'all' || item.category === categoryFilter)
    && (statusFilter === 'all' || item.status === statusFilter)) : items;
  const grouped = {
    // The current project knowledge API has no command category.
    commands: [] as KnowledgeMemory[],
    convention: visibleItems.filter(item => item.category === 'convention'),
    decision: visibleItems.filter(item => item.category === 'decision'),
    other: visibleItems.filter(item => item.category !== 'convention' && item.category !== 'decision'),
  };
  const updateEditor = (changes: Partial<Editor>) => setEditor(current => current ? { ...current, ...changes } : null);

  return <section className="grid min-w-0 gap-4" aria-label="工作区长期记忆" aria-busy={busy || loading}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 ref={title} tabIndex={-1} className="min-w-0 truncate rounded-control text-ui font-semibold" title={name}>{name}</h2>
      <Button size="sm" variant="outline" disabled={busy || !!editor} onClick={event => {
        editorButton.current = event.currentTarget;
        setEditor(freshEditor()); setError(''); setNotice('');
      }}><Plus aria-hidden="true" />新建记忆</Button>
    </div>
    {editor && <form className="ns-card rounded-panel border border-border-seam p-4" onSubmit={event => { event.preventDefault(); saveEditor(); }}>
      <fieldset disabled={busy} className="grid min-w-0 gap-3">
        <legend className="sr-only">{editor.mode === 'replace' ? '替代记忆' : editor.mode === 'edit' ? '编辑记忆' : '新建记忆'}</legend>
        <label className="grid min-w-0 gap-1 text-label text-text-2">记忆内容
          <textarea key={editor.current?.id ?? 'new'} name="memory-content" aria-label="长期记忆内容" className={field + ' w-full resize-y'} maxLength={5000} required autoFocus rows={3}
            value={editor.content} onChange={event => updateEditor({ content: event.target.value })}
            placeholder="例如本项目统一使用 UTC 时间。" />
        </label>
        <details className="min-w-0">
          <summary className={summary}>高级选项</summary>
          <div className="mt-2 grid min-w-0 gap-3 sm:grid-cols-3">
            <label className="grid min-w-0 gap-1 text-label text-text-3">分类
              <select aria-label="记忆分类" className={field} value={editor.category} onChange={event => updateEditor({ category: event.target.value as KnowledgeMemory['category'] })}>
                {Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
            <label className="grid min-w-0 gap-1 text-label text-text-3">到期时间（UTC）
              <input aria-label="记忆到期时间" type="datetime-local" max="9999-12-31T23:59" className={field} value={editor.expiry} onChange={event => updateEditor({ expiry: event.target.value })} />
            </label>
            {editor.mode !== 'edit' && <label className="grid min-w-0 gap-1 text-label text-text-3">来源
              <select aria-label="记忆来源类型" className={field} value={editor.source.kind} onChange={event => updateEditor({ source: event.target.value === 'file' ? { kind: 'file', file: '', start_line: 1, end_line: 1 } : { kind: 'note' } })}>
                <option value="note">手动记录</option><option value="file" disabled={!projectPath}>项目文件</option>
              </select>
            </label>}
          </div>
          {editor.source.kind === 'file' && <div className="mt-2 flex min-w-0 flex-wrap gap-2">
            <Input aria-label="来源相对路径" placeholder="例如 src/main.go" value={editor.source.file ?? ''} disabled={editor.mode === 'edit'}
              className="min-w-0 flex-[1_1_12rem]"
              onChange={event => updateEditor({ source: { ...editor.source, file: event.target.value } })} />
            <input className={field + ' w-24 font-mono'} aria-label="来源起始行" type="number" min="1" value={editor.source.start_line} onChange={event => updateEditor({ source: { ...editor.source, start_line: Number(event.target.value) } })} />
            <input className={field + ' w-24 font-mono'} aria-label="来源结束行" type="number" min="1" value={editor.source.end_line} onChange={event => updateEditor({ source: { ...editor.source, end_line: Number(event.target.value) } })} />
          </div>}
          {editor.mode === 'new' && <label className="mt-2 flex items-center gap-2 text-label text-text-2">
            <input type="checkbox" checked={editor.pending} onChange={event => updateEditor({ pending: event.target.checked })} />保存为待确认
          </label>}
        </details>
        {editor.mode === 'replace' && <p className="text-label text-text-2">新记忆确认后，旧记录停止用于回答。</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" size="sm" disabled={busy || !editor.content.trim()}>{busy ? '保存中…' : editor.mode === 'replace' ? '确认并替代旧记录' : editor.mode === 'edit' ? '保存修改' : editor.pending ? '保存为待确认' : '保存记忆'}</Button>
          <Button type="button" size="sm" variant="ghost" onClick={closeEditor}>取消</Button>
        </div>
      </fieldset>
    </form>}
    {error && !deleting && <div className="flex min-w-0 flex-wrap items-center gap-2">
      <p role="alert" className="wrap-anywhere text-ui text-signal">{error}</p>
      <Button variant="outline" size="sm" onClick={() => void load()} disabled={busy || loading}>重新读取</Button>
    </div>}
    {notice && <p role="status" className="text-label text-text-2">{notice}</p>}
    {(items.length > 0 || filtered) && <div className="ns-shell grid min-w-0 gap-2 rounded-panel border border-border-seam p-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Input type="search" aria-label="筛选长期记忆" placeholder="搜索记忆…" value={filter}
          className="min-w-0 flex-[1_1_14rem]" onChange={event => setFilter(event.target.value)} />
        {filtered && <Button size="sm" variant="ghost" onClick={() => { setFilter(''); setCategoryFilter('all'); setStatusFilter('all'); }}>清除筛选</Button>}
      </div>
      <details className="min-w-0">
        <summary className={summary}>筛选选项</summary>
        <div className="flex flex-wrap gap-2 pt-1">
          <select aria-label="筛选记忆分类" className={field} value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}>
            <option value="all">全部分类</option>{Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <select aria-label="筛选记忆状态" className={field} value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
            <option value="all">全部状态</option>{Object.entries(statuses).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
      </details>
      {!loading && filtered && <p role="status" className="text-label text-text-3">显示 <span className="font-mono">{visibleItems.length} / {items.length}</span> 条记忆</p>}
    </div>}
    {loading ? <p role="status" className="py-4 text-label text-text-3">正在读取记忆…</p> : !error && !items.length && (
      <p className="text-ui text-text-2">在<Link to="/chat" className="rounded-control underline underline-offset-4">对话</Link>中说「请记住……」，确认后即可保存。</p>
    )}
    {!loading && filtered && !visibleItems.length && <p className="py-2 text-ui text-text-2">没有匹配的记忆。</p>}
    {(!loading || items.length > 0) && (items.length > 0 || !error) && (
      <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2">
        {groups.map(group => {
          const records = grouped[group.id];
          const Icon = group.icon;
          if (!records.length && (filtered || group.id === 'other')) return null;
          return <section key={group.id} className={cn('ns-card min-w-0 rounded-panel border border-border-seam p-3 sm:p-4',
            (group.id === 'commands' || group.id === 'other') && 'sm:col-span-2')} aria-labelledby={'notebook-memory-' + group.id}>
            <div className={'ns-lightguide flex min-w-0 items-center gap-2 rounded-control py-1 pl-3 ' + group.tone}>
              <Icon aria-hidden="true" className="size-4 shrink-0 stroke-[1.6]" />
              <h3 id={'notebook-memory-' + group.id} className="min-w-0 flex-1 text-ui font-semibold">{group.title}</h3>
              <span aria-label={records.length + ' 条'} className="font-mono tabular-nums text-meta text-text-3">{records.length}</span>
            </div>
            {!records.length ? <p className="pt-2 text-label text-text-3">{group.empty}</p> : (
              <ul className="mt-3 grid gap-2" aria-label={group.title + '记录'}>
                {records.map(item => {
                  const inactiveReason = item.status === 'confirmed' ? item.inactive_reason : '';
                  const liveRecord = item.status !== 'superseded' && item.status !== 'rejected';
                  return <li key={item.id} className="min-w-0">
                    <article id={memoryAnchor(item.id)} tabIndex={-1} className="ns-well grid min-w-0 gap-2 rounded-panel border border-border-seam p-3"
                      data-memory-id={item.id}>
                      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                        <p className="min-w-0 flex-[1_1_16rem] wrap-anywhere whitespace-pre-wrap text-answer">{item.content}</p>
                        <Badge variant={item.status === 'proposed' ? 'pending' : 'outline'}>{statuses[item.status]}</Badge>
                      </div>
                      {(group.id === 'other' || inactiveReason) && <div className="flex flex-wrap gap-2 text-label text-text-3">
                        {group.id === 'other' && <span>{categories[item.category] ?? '未分类'}</span>}
                        {inactiveReason && <span>{inactiveReason}</span>}
                      </div>}
                      <MemorySource item={item} workspaceId={workspaceId} projectPath={projectPath} />
                      <div className="flex min-w-0 flex-wrap items-center gap-1">
                        {item.status === 'proposed' && <Button size="sm" variant="outline" disabled={busy} onClick={() => save({ ...item, status: 'confirmed' }, '记忆已确认。')}>确认采用</Button>}
                        {item.status !== 'superseded' && <Button size="sm" variant="ghost" disabled={busy} onClick={event => edit(item, 'edit', event.currentTarget)}>编辑内容</Button>}
                        {item.status === 'confirmed' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ ...item, status: 'paused' }, '记忆已暂停。')}>暂停使用</Button>}
                        {item.status === 'paused' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ ...item, status: 'confirmed' }, '记忆已恢复。')}>恢复使用</Button>}
                        <details className="min-w-0 open:basis-full">
                          <summary className={summary}>更多操作</summary>
                          <div className="flex flex-wrap gap-1 pt-1">
                            {liveRecord && <Button size="sm" variant="ghost" asChild><Link to="/chat" state={{ memoryId: item.id, memoryWorkspaceId: workspaceId }}>在对话中改写<ArrowUpRight aria-hidden="true" /></Link></Button>}
                            {item.status === 'proposed' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ ...item, status: 'rejected' }, '已拒绝候选。')}>拒绝采用</Button>}
                            {item.status === 'rejected' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => save({ ...item, status: 'confirmed' }, '记忆已确认。')}>确认采用</Button>}
                            {item.status !== 'superseded' && <Button size="sm" variant="ghost" disabled={busy} onClick={event => edit(item, 'replace', event.currentTarget)}>用新记录替代</Button>}
                            <Button size="sm" variant="ghost" disabled={busy}
                              onClick={event => { removeButton.current = event.currentTarget; setError(''); setDeleting(item); }}>删除</Button>
                          </div>
                        </details>
                      </div>
                    </article>
                  </li>;
                })}
              </ul>
            )}
          </section>;
        })}
      </div>
    )}
    <Dialog open={!!deleting} onOpenChange={open => { if (!open && !busy) { setDeleting(null); setError(''); } }}>
      {deleting && <DialogContent onCloseAutoFocus={event => {
        event.preventDefault();
        const trigger = removeButton.current;
        if (trigger?.isConnected && !trigger.disabled) trigger.focus();
        else title.current?.focus();
      }}>
        <DialogTitle>删除这条记忆？</DialogTitle>
        <DialogDescription>删除后，当前工作区的后续对话将无法引用这条记忆。</DialogDescription>
        <p className="max-h-32 overflow-y-auto wrap-anywhere whitespace-pre-wrap text-ui text-text-1">{deleting.content}</p>
        {error && <p role="alert" className="text-ui text-signal">{error}</p>}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => { setDeleting(null); setError(''); }} disabled={busy}>取消</Button>
          <Button size="sm" disabled={busy} onClick={() => remove(deleting)}>{busy ? '删除中…' : '确认删除'}</Button>
        </DialogFooter>
      </DialogContent>}
    </Dialog>
  </section>;
}

function MemorySource({ item, workspaceId, projectPath }: { item: KnowledgeMemory; workspaceId: string; projectPath: string }) {
  const { source } = item;
  const inspector = useContext(InspectorContext);
  const session = useChatStore(state => {
    if (source.kind !== 'chat') return undefined;
    return state.sessions.find(chat => chat.id === source.session_id && sessionWorkspaceId(chat) === workspaceId);
  });
  const original = session?.messages.find(message => message.id === source.message_id
    && (message.sourceProjectPath === undefined || message.sourceProjectPath === projectPath));
  const sourceState = { memorySource: { workspaceId, sessionId: source.session_id, messageId: source.message_id } };
  const file = source.kind === 'file' && source.file && source.start_line && source.end_line ? {
    file: source.file, start_line: source.start_line, end_line: source.end_line, source_hash: source.source_hash,
  } : null;
  const linkClass = 'inline-flex max-w-full items-center gap-1 rounded-control border border-optics-edge bg-optics-tint px-2 py-0.5 font-medium wrap-anywhere text-optics-ink hover:underline';

  return <div className="flex min-w-0 flex-wrap items-baseline gap-2 text-label text-text-3">
    <p className="min-w-0 wrap-anywhere">
      来源{' '}
      {source.kind === 'chat'
        ? original && session ? <Link className={linkClass} to="/chat" state={sourceState}><MessageSquare aria-hidden="true" className="size-3 shrink-0" /><span className="min-w-0">{session.title}</span></Link> : '对话记录'
        : source.kind === 'file' ? file ? <Badge variant="outline" className="max-w-full whitespace-normal wrap-anywhere"><FileCode2 aria-hidden="true" className="shrink-0" /><code className="min-w-0">{file.file}:{file.start_line}</code></Badge> : '项目文件'
        : '手动记录'}
    </p>
    <details className="min-w-0 open:basis-full">
      <summary className={summary}>查看来源</summary>
      <div className="mt-1 grid min-w-0 justify-items-start gap-2 border-l border-border-soft pl-3 text-text-2">
        {source.kind === 'chat' && <>
          {(source.excerpt || original?.content) && <blockquote aria-label="原始对话内容"
            className="ns-shell w-full max-h-32 overflow-y-auto rounded-control border border-border-seam p-2 wrap-anywhere whitespace-pre-wrap">{source.excerpt || original?.content}</blockquote>}
          {original ? <Link className={linkClass} to="/chat" state={sourceState}>回到原对话</Link>
            : <span>原消息已不在本机对话中。</span>}
        </>}
        {file && <>
          <code className="wrap-anywhere">{file.file}:{file.start_line}–{file.end_line}{file.source_hash && ' · ' + file.source_hash.slice(0, 12)}</code>
          {source.excerpt && <pre className="ns-shell w-full max-h-40 overflow-auto rounded-control border border-border-seam p-2 font-mono text-meta whitespace-pre-wrap wrap-anywhere">{source.excerpt}</pre>}
          {inspector ? <Button type="button" size="sm" variant="outline" onClick={event => inspector.openInspection({
            title: file.file,
            description: '第 ' + file.start_line + ' 至 ' + file.end_line + ' 行',
            content: <SourceEvidence key={item.id + ':' + item.revision} workspaceId={workspaceId} location={file} snapshot={source.excerpt} />,
          }, event.currentTarget)}>打开来源文件</Button>
            : <SourceEvidenceButton workspaceId={workspaceId} label="打开来源文件" location={file} />}
        </>}
        <p>版本 <span className="font-mono">{item.revision}</span>
          {item.valid_until && <> · 到期 <time dateTime={item.valid_until} className="font-mono">{new Date(item.valid_until).toLocaleString()}</time></>}
        </p>
      </div>
    </details>
  </div>;
}
