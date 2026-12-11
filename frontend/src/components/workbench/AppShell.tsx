import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react';

export function AppShell({ sidebar, toolbar, inspector, children }: {
  sidebar?: ReactNode;
  toolbar?: ReactNode;
  inspector?: ReactNode;
  children: ReactNode;
}) {
  const mainRef = useRef<HTMLElement>(null);
  const rafRef = useRef(0);
  const nextPoint = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);

  const handlePointerMove = (event: PointerEvent<HTMLElement>) => {
    const el = mainRef.current;
    if (!el || document.documentElement.dataset.motion === 'off') return;
    const rect = el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    nextPoint.current = {
      x: ((event.clientX - rect.left) / rect.width) * 100,
      y: ((event.clientY - rect.top) / rect.height) * 100,
    };
    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = 0;
        const point = nextPoint.current;
        if (point && mainRef.current) {
          mainRef.current.style.setProperty('--pointer-x', `${point.x.toFixed(1)}%`);
          mainRef.current.style.setProperty('--pointer-y', `${point.y.toFixed(1)}%`);
        }
      });
    }
  };

  return <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-app">
    <a className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-bg-panel focus:px-4 focus:py-2" href="#workspace-main"
      onClick={event => { event.preventDefault(); document.getElementById('workspace-main')?.focus(); }}>跳到主要内容</a>
    {toolbar}
    <div className="flex min-h-0 flex-1">
      {sidebar}
      <main
        ref={mainRef}
        id="workspace-main"
        tabIndex={-1}
        onPointerMove={handlePointerMove}
        className="relative isolate flex min-w-0 flex-1 flex-col focus-visible:-outline-offset-2"
      >
        <div aria-hidden="true" className="ns-stage-glow" />
        <div className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </main>
      {inspector}
    </div>
  </div>;
}
