import { tr } from '../../lib/language.ts';
import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react';

export function AppShell({ sidebar, toolbar, inspector, children }: {
  sidebar?: ReactNode;
  toolbar?: ReactNode;
  inspector?: ReactNode;
  children: ReactNode;
}) {
  const glow = useRef<HTMLDivElement>(null);
  const rafRef = useRef(0);
  const nextPoint = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const handlePointerMove = (event: PointerEvent<HTMLElement>) => {
    const el = glow.current;
    if (!el || document.hidden || event.pointerType === 'touch' || event.buttons || document.documentElement.dataset.motion !== 'full' ||
        document.documentElement.dataset.surfaceQuality === 'low' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    nextPoint.current = { x: event.clientX, y: event.clientY };
    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        const point = nextPoint.current;
        if (point && glow.current) {
          // Scope the custom properties to the decoration. Updating them on
          // main invalidates inherited styles throughout the conversation.
          const rect = glow.current.getBoundingClientRect();
          glow.current.style.setProperty('--pointer-x', (point.x - rect.left) + 'px');
          glow.current.style.setProperty('--pointer-y', (point.y - rect.top) + 'px');
        }
      });
    }
  };

  return <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-app">
    <a className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-bg-panel focus:px-4 focus:py-2" href="#workspace-main"
      onClick={event => { event.preventDefault(); document.getElementById('workspace-main')?.focus(); }}>{tr("跳到主要内容")}</a>
    {toolbar}
    <div className="flex min-h-0 flex-1">
      {sidebar}
      <main
        id="workspace-main"
        tabIndex={-1}
        onPointerMove={handlePointerMove}
        className="relative isolate flex min-w-0 flex-1 flex-col focus-visible:-outline-offset-2"
      >
        <div ref={glow} aria-hidden="true" className="ns-stage-glow" />
        <div className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </main>
      {inspector}
    </div>
  </div>;
}
