import type { ReactNode } from 'react';

export function AppShell({ sidebar, toolbar, inspector, children }: {
  sidebar?: ReactNode;
  toolbar?: ReactNode;
  inspector?: ReactNode;
  children: ReactNode;
}) {
  return <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-bg-app">
    <a className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-control focus:bg-bg-panel focus:px-4 focus:py-2" href="#workspace-main"
      onClick={event => { event.preventDefault(); document.getElementById('workspace-main')?.focus(); }}>跳到主要内容</a>
    {toolbar}
    <div className="flex min-h-0 flex-1">
      {sidebar}
      <main id="workspace-main" tabIndex={-1} className="relative flex min-w-0 flex-1 flex-col focus-visible:-outline-offset-2">{children}</main>
      {inspector}
    </div>
  </div>;
}
