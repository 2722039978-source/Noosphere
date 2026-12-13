import { useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';

type HandoffFrame = { id: number; image?: string; expires: number; deadline?: number };
let nextId = 0;
let staged: HandoffFrame | undefined;

/** Keep the transferred image in memory only. Browser history stores a short identifier. */
export function stageWorkspaceHandoff(image?: string, deadline?: number) {
  const id = ++nextId;
  staged = { id, image, expires: performance.now() + 1500, deadline };
  window.setTimeout(() => { if (staged?.id === id) staged = undefined; }, 1500);
  return id;
}

export function WorkspaceHandoff() {
  const { pathname, state } = useLocation();
  const [finished, setFinished] = useState<number>();
  const overlay = useRef<HTMLDivElement>(null);
  const requestedId = state?.archiveHandoff;
  const frame = pathname === '/chat' && typeof requestedId === 'number' && staged?.id === requestedId &&
    staged.expires > performance.now() && finished !== requestedId ? staged : undefined;

  useLayoutEffect(() => {
    if (!frame || !overlay.current) return;
    const fade = frame.deadline !== undefined || frame.image ? 200 : 120;
    const duration = frame.deadline === undefined ? fade : Math.max(1, Math.min(fade, frame.deadline - performance.now()));
    overlay.current.style.setProperty('--archive-fade-time', duration + 'ms');
    const timer = window.setTimeout(() => {
      if (staged?.id === frame.id) staged = undefined;
      setFinished(frame.id);
    }, duration);
    return () => window.clearTimeout(timer);
  }, [frame]);

  if (!frame) return null;
  return <div ref={overlay} key={frame.id} aria-hidden="true" className="ns-archive-crossfade ns-paper"
    data-workspace-handoff={frame.image ? 'frame' : 'paper'}
    data-archive-transfer={frame.deadline !== undefined ? '' : undefined}>
    {frame.image && <img alt="" src={frame.image} className="ns-handoff-image" draggable={false} />}
  </div>;
}
