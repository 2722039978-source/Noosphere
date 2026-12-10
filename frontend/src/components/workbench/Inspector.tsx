import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { PanelRightClose } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import './inspector.css';

export interface Inspection {
  title: string;
  description?: string;
  content: ReactNode;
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

const title = '检查器';
const description = '打开出处或任务详情后，可在这里查看。';

export function Inspector({ open, inspection, focusRequest, onClose, restoreFocus }: {
  open: boolean;
  inspection?: Inspection;
  focusRequest?: number;
  onClose: () => void;
  restoreFocus: () => void;
}) {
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
    if (open && wide) heading.current?.focus();
  }, [open, wide, focusRequest]);

  if (!wide) return <Dialog open={open} onOpenChange={value => { if (!value) onClose(); }}>
    {open && <DialogContent data-inspector-dialog="" className="ns-inspector-enter inset-y-0 right-0 left-auto top-0 max-h-none w-full max-w-[360px] translate-x-0 translate-y-0 content-start rounded-none border-y-0 border-r-0 p-4 sm:p-6"
      onOpenAutoFocus={event => { if (heading.current) { event.preventDefault(); heading.current.focus(); } }}
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}>
      <DialogTitle ref={heading} tabIndex={-1}>{inspection?.title ?? title}</DialogTitle>
      <DialogDescription className={inspection && !inspection.description ? "sr-only" : undefined}>{inspection?.description ?? description}</DialogDescription>
      {inspection?.content}
    </DialogContent>}
  </Dialog>;

  if (!open) return null;

  return <aside aria-label={title} id="workspace-inspector" className="ns-inspector-enter flex w-[360px] shrink-0 flex-col border-l border-border-soft bg-bg-panel"
    onKeyDown={event => {
      if (event.key !== 'Escape' || event.isDefaultPrevented() || event.nativeEvent.isComposing) return;
      event.preventDefault();
      onClose();
    }}>
    <header className="flex min-h-12 items-center justify-between gap-2 border-b border-border-soft px-4">
      <h2 ref={heading} tabIndex={-1} className="min-w-0 break-all text-view font-semibold">{inspection?.title ?? title}</h2>
      <Button variant="ghost" size="icon-sm" type="button" aria-label="关闭检查器" onClick={onClose}><PanelRightClose aria-hidden="true" /></Button>
    </header>
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 text-ui">
      {inspection ? <>{inspection.description && <p className="text-text-3">{inspection.description}</p>}{inspection.content}</> : <p className="text-text-3">{description}</p>}
    </div>
  </aside>;
}
