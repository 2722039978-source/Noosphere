import { tr } from '../../lib/language.ts';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink, PanelRight, PanelRightClose } from 'lucide-react';
import { isTauri } from '@tauri-apps/api/core';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { api, errMessage } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import './inspector.css';

export interface Inspection {
  title: string;
  description?: string;
  content: ReactNode;
  projectDirectory?: string;
}

type InspectorController = {
  openInspection: (inspection: Inspection, trigger?: HTMLElement) => void;
};

export const InspectorContext = createContext<InspectorController | null>(null);

export function useInspector() {
  const controller = useContext(InspectorContext);
  if (!controller) throw new Error('Inspector is required for source actions');
  return controller;
}



function RevealProjectDirectory({ path }: { path: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function reveal() {
    const workspace = useWorkspaceStore.getState();
    if (workspace.workspaces.find(item => item.id === workspace.activeId)?.project_path !== path) return;
    setBusy(true);
    setError('');
    try { await api.revealProjectFolder(path); }
    catch (cause) { setError(errMessage(cause)); }
    finally { setBusy(false); }
  }
  if (!isTauri()) return null;
  return <>
    <Button type="button" size="icon-sm" variant="ghost" aria-label={tr("在文件管理器中显示项目")} title={tr("在文件管理器中显示项目")}
      disabled={busy} onClick={() => void reveal()}><ExternalLink aria-hidden="true" /></Button>
    {error && <p role="alert" className="ns-card absolute top-12 right-2 left-2 z-10 rounded-control border border-signal-edge px-3 py-2 text-label text-signal">{error}</p>}
  </>;
}

export function Inspector({ open, inspection, focusRequest, onClose, restoreFocus }: {
  open: boolean;
  inspection?: Inspection;
  focusRequest?: number;
  onClose: () => void;
  restoreFocus: () => void;
}) {
  const title = tr('检查器');
  const description = tr('打开出处或任务详情后，可在这里查看。');
  const [wide, setWide] = useState(() => window.matchMedia('(min-width: 1280px)').matches);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const media = window.matchMedia('(min-width: 1280px)');
    const change = () => setWide(media.matches);
    media.addEventListener('change', change);
    change();
    return () => media.removeEventListener('change', change);
  }, []);

  useEffect(() => {
    if (!open || !wide || !heading.current) return;
    const row = heading.current.closest('aside')?.querySelector<HTMLElement>('[data-inspector-focus-target]');
    if (row) {
      row.scrollIntoView({ block: 'nearest' });
      row.focus({ preventScroll: true });
    } else heading.current.focus();
  }, [open, wide, focusRequest]);

  const affectedPath = inspection?.projectDirectory;
  const reveal = affectedPath && <RevealProjectDirectory key={affectedPath} path={affectedPath} />;
  const titleClass = 'ns-well min-w-0 flex-1 truncate rounded-control border border-border-hairline px-2.5 py-1.5 font-mono text-label font-medium text-text-1';

  if (!wide) return <Dialog open={open} onOpenChange={value => { if (!value) onClose(); }}>
    <DialogContent data-inspector-dialog="" className="ns-inspector-enter inset-y-0 right-0 left-auto top-0 max-h-none w-full max-w-[360px] translate-x-0 translate-y-0 grid-rows-[auto_minmax(0,1fr)] gap-0 rounded-none border-y-0 border-r-0 p-0"
      onOpenAutoFocus={event => { if (heading.current) { event.preventDefault(); heading.current.focus(); } }}
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
      <header className="ns-shell flex min-h-12 items-center gap-2 border-b border-border-seam px-3 pr-11">
        <PanelRight aria-hidden="true" className="size-4 shrink-0 text-optics-ink" />
        <DialogTitle ref={heading} tabIndex={-1} data-inspector-heading="" className={titleClass} title={inspection?.title}>{inspection?.title ?? title}</DialogTitle>
        {reveal}
      </header>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
        <DialogDescription className={inspection && !inspection.description ? 'sr-only' : 'text-label text-text-3'}>{inspection?.description ?? description}</DialogDescription>
        {inspection?.content}
      </div>
    </DialogContent>
  </Dialog>;

  if (!open) return null;

  return <aside aria-label={title} id="workspace-inspector" className="ns-inspector-enter ns-shell relative flex w-[360px] shrink-0 flex-col border-l border-border-seam"
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.isDefaultPrevented() || event.nativeEvent.isComposing) return;
      event.preventDefault();
      onClose();
    }}>
    <header className="flex min-h-12 items-center gap-2 border-b border-border-seam px-3">
      <PanelRight aria-hidden="true" className="size-4 shrink-0 text-optics-ink" />
      <h2 ref={heading} tabIndex={-1} data-inspector-heading="" className={titleClass} title={inspection?.title}>{inspection?.title ?? title}</h2>
      {reveal}
      <Button variant="ghost" size="icon-sm" type="button" aria-label={tr("关闭检查器")} onClick={onClose}><PanelRightClose aria-hidden="true" /></Button>
    </header>
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 text-ui">
      {inspection ? <>{inspection.description && <p className="text-text-3">{inspection.description}</p>}{inspection.content}</> : <p className="text-text-3">{description}</p>}
    </div>
  </aside>;
}
