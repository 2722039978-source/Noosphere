import { tr } from '../../lib/language.ts';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Folder, FolderOpen, Plus } from 'lucide-react';
import { api, errMessage } from '@/lib/api';
import { useBackend } from '@/hooks/useBackend';
import { useWorkspaceStore, type WorkspaceInput } from '@/stores/workspace-store';
import { useChatStore } from '@/features/chat/chat-store';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { ProjectArchiveThumbnail } from './ProjectArchiveThumbnail';

export function ProjectPickerDialog({ open, onOpenChange, onProjectSaved }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onProjectSaved: () => void;
}) {
  const activeId = useWorkspaceStore(state => state.activeId);
  const trigger = useRef<HTMLElement | null>(null);
  function opened(id: string) {
    useWorkspaceStore.getState().select(id);
    useChatStore.getState().restoreWorkspaceSession(id);
    onOpenChange(false);
    onProjectSaved();
  }
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-w-[465px]" onOpenAutoFocus={() => {
      trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }} onCloseAutoFocus={event => {
      event.preventDefault();
      const previous = trigger.current;
      if (previous?.isConnected && previous !== document.body) previous.focus();
      else document.querySelector<HTMLElement>('#workspace-main')?.focus();
    }}>
      <DialogTitle>{tr("打开项目")}</DialogTitle>
      <DialogDescription>{tr("选择要在此工作区使用的文件夹。")}</DialogDescription>
      <ProjectPanel key={activeId} onOpen={opened} />
    </DialogContent>
  </Dialog>;
}

const EMPTY: WorkspaceInput = { name: '', project_path: '', default_model_id: '' };
const nativeSelect = 'mt-1 min-h-9 w-full min-w-0 rounded-control border border-border-soft bg-bg-input px-2 py-1.5 text-ui text-text-1';

function ProjectPanel({ onOpen }: { onOpen: (id: string) => void }) {
  const { models } = useBackend();
  const workspaces = useWorkspaceStore(state => state.workspaces);
  const activeId = useWorkspaceStore(state => state.activeId);
  const [candidate, setCandidate] = useState('');
  const activeProject = workspaces.find(workspace => workspace.id === activeId);
  const projectPath = activeProject?.project_path;
  const [draft, setDraft] = useState<WorkspaceInput>(activeProject ?? EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  const inFlight = useRef(false);
  useEffect(() => {
    mounted.current = true;
    void api.projectLaunchCandidate().then(path => { if (mounted.current) setCandidate(typeof path === 'string' ? path : ''); }, () => {});
    return () => { mounted.current = false; };
  }, []);

  async function perform(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try { await action(); }
    catch (problem) { if (mounted.current) setError(errMessage(problem)); }
    finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  function openFolder(path?: string) {
    void perform(async () => {
      const folder = path ?? await api.pickProjectFolder();
      if (!folder || !mounted.current) return;
      const workspace = await useWorkspaceStore.getState().openProject(folder);
      if (mounted.current) onOpen(workspace.id);
    });
  }

  function save(event: FormEvent) {
    event.preventDefault();
    void perform(async () => {
      const previousDefault = workspaces.find(workspace => workspace.id === draft.id)?.default_model_id ?? '';
      const workspace = await useWorkspaceStore.getState().save({ ...draft, name: draft.name.trim(), project_path: draft.project_path.trim(), default_model_id: previousDefault });
      if (draft.default_model_id !== previousDefault) {
        if (mounted.current) setDraft({ ...draft, id: workspace.id });
        await api.selectModel({ scope: 'workspace', workspace_id: workspace.id, session_id: '', model_id: draft.default_model_id });
        await useWorkspaceStore.getState().refresh();
      }
      if (mounted.current) onOpen(workspace.id);
    });
  }

  return <div className="grid gap-3">
    {activeProject && projectPath && <div className="ns-card flex min-w-0 items-center gap-3 rounded-card border border-border-seam p-3">
      <ProjectArchiveThumbnail project={{ id: activeProject.id, path: projectPath }} className="h-12 w-20" />
      <div className="grid min-w-0 gap-1">
        <p className="truncate font-semibold">{activeProject.name}</p>
        <code className="truncate text-meta text-text-2" title={projectPath}>{projectPath}</code>
      </div>
    </div>}
    <Button className="w-full justify-start" disabled={busy} onClick={() => openFolder()}><FolderOpen aria-hidden="true" />{tr("选择文件夹…")}</Button>
    {projectPath && <Button variant="outline" disabled={busy} onClick={() => void perform(() => api.revealProjectFolder(projectPath))}>{tr("在文件管理器中显示项目")}</Button>}
    {candidate && <Button type="button" variant="outline" disabled={busy} onClick={() => openFolder(candidate)} className="h-auto w-full justify-start px-3 py-2 text-left">
      <Folder aria-hidden="true" /><span className="grid min-w-0 gap-1"><span>{tr("打开检测到的项目")}</span><span className="truncate font-mono text-meta text-text-3" title={candidate}>{candidate}</span></span>
    </Button>}
    {busy && <p role="status" className="text-label text-text-2">{tr("正在打开项目…")}</p>}
    {error && <p role="alert" className="text-label text-signal">{error}</p>}
    <details className="rounded-panel border border-border-soft">
      <summary className="cursor-pointer rounded-control px-3 py-2 font-medium">{tr("工作区设置")}</summary>
      <form onSubmit={save} className="grid gap-3 border-t border-border-soft p-3">
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1 text-label">{tr("当前工作区")}<select className={nativeSelect} value={draft.id ?? ''} disabled={busy} onChange={event => { setError(''); setDraft(workspaces.find(item => item.id === event.target.value) ?? EMPTY); }}>
            <option value="">{tr("新工作区")}</option>{workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select></label>
          <Button type="button" variant="outline" disabled={busy} onClick={() => { setDraft(EMPTY); setError(''); }}><Plus aria-hidden="true" />{tr("新建")}</Button>
        </div>
        <label className="text-label">{tr("工作区名称")}<Input required maxLength={85} value={draft.name} disabled={busy} className="mt-1" onChange={event => setDraft({ ...draft, name: event.target.value })} /></label>
        <label className="text-label">{tr("工作区项目目录")}<Input value={draft.project_path} disabled={busy} placeholder={tr("可选 · 本机绝对路径")} className="mt-1" onChange={event => setDraft({ ...draft, project_path: event.target.value })} /></label>
        <label className="text-label">{tr("工作区默认模型")}<select className={nativeSelect} value={draft.default_model_id} disabled={busy} onChange={event => setDraft({ ...draft, default_model_id: event.target.value })}>
          <option value="">{tr("使用全局默认")}</option>
          {models.filter(model => model.enabled !== false).map(model => <option key={model.id} value={model.id}>{model.name || model.model_name}</option>)}
          {draft.default_model_id && !models.some(model => model.id === draft.default_model_id && model.enabled !== false) && <option value={draft.default_model_id}>{tr("当前模型不可用")}</option>}
        </select></label>
        <Button type="submit" disabled={busy || !draft.name.trim()}>{draft.id ? tr("保存工作区") : tr("创建并切换")}</Button>
      </form>
    </details>
  </div>;
}
