import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Minus, Square, Copy, X, Search } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { Kbd } from '@/components/ui/kbd';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { Button } from './ui/button';
import { ProjectSwitcher } from './workbench/Sidebar';

export const desktopNavigationSlot = 'desktop-workspace-navigation';
export const desktopInspectorSlot = 'desktop-workspace-inspector';

function BrandAsterisk() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-3.5 shrink-0 text-amber" fill="none">
      <path d="M8 2v12M2.8 5l10.4 6M13.2 5L2.8 11" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
    </svg>
  );
}

export function DesktopTitleBar({ onOpenCommands }: { onOpenCommands: () => void }) {
  const { pathname } = useLocation();
  const [maximized, setMaximized] = useState(false);
  const [error, setError] = useState('');
  const [nativeTitlebar, setNativeTitlebar] = useState(false);
  const workspace = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId));
  const workspaceReady = useWorkspaceStore(state => state.hydrated);
  const projectView = pathname === '/chat' || pathname.startsWith('/chat/');
  const native = typeof window !== 'undefined' && Boolean((window as unknown as { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } }).__TAURI_INTERNALS__?.metadata?.currentWindow?.label);

  useEffect(() => {
    if (!native) return;
    let active = true;
    void api.desktopPlatform().then(platform => {
      if (active) setNativeTitlebar(platform.native_titlebar);
    }).catch(() => {});
    return () => { active = false; };
  }, [native]);

  useEffect(() => {
    if (!native || nativeTitlebar) return;
    const app = getCurrentWindow();
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const refresh = () => { void app.isMaximized().then(value => { if (!disposed) setMaximized(value); }).catch(() => {}); };
    refresh();
    void app.onResized(refresh).then(stop => { if (disposed) stop(); else unlisten = stop; }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, [native, nativeTitlebar]);

  const control = async (action: 'minimize' | 'maximize' | 'close') => {
    setError('');
    try {
      const app = getCurrentWindow();
      if (action === 'minimize') await app.minimize();
      else if (action === 'close') await app.close();
      else { await app.toggleMaximize(); setMaximized(await app.isMaximized()); }
    } catch {
      setError('窗口操作未完成，请重试。');
    }
  };

  return <>
    <header className="ns-desktop-titlebar ns-shell relative isolate grid h-10 shrink-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-1 border-b border-border-seam px-1.5 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] sm:gap-3 sm:px-3">
      <div className="absolute inset-0 -z-10" {...(native && !nativeTitlebar ? { 'data-tauri-drag-region': true } : {})} />
      <div className="pointer-events-none flex min-w-0 items-center gap-2 [&>*]:pointer-events-auto">
        <div id={desktopNavigationSlot} className="shrink-0 empty:hidden" />
        {projectView && workspaceReady ? <>
          <ProjectSwitcher className="max-w-42 px-1 sm:px-1.5" thumbnail />
          {workspace?.project_path && <span className="ns-well hidden min-w-0 truncate rounded-control border border-border-hairline px-2 py-0.5 font-mono text-meta text-text-3 lg:block" title={workspace.project_path}>{workspace.project_path}</span>}
        </> : (
          <Link to="/home" aria-current={pathname === '/home' ? 'page' : undefined}
            className="inline-flex h-7 items-center gap-1.5 rounded-control px-2 text-ui font-bold tracking-[-0.03em] text-text-1 transition-colors duration-(--motion-fast) hover:bg-secondary">
            <BrandAsterisk />
            <span>Noosphere<span aria-hidden="true" className="ns-brand-dot">.</span></span>
            <span className="sr-only">项目</span>
          </Link>
        )}
      </div>
      <Button variant="ghost" size="sm" type="button" className="ns-well size-8 border border-border-seam px-0 text-text-2 hover:border-border-active hover:text-text-1 sm:h-7 sm:w-[clamp(10rem,26vw,21rem)] sm:justify-start sm:gap-2 sm:px-2.5"
        aria-label="打开命令面板" aria-keyshortcuts="Control+K" onClick={onOpenCommands}>
        <Search aria-hidden="true" />
        <span className="hidden flex-1 text-left font-normal sm:block">搜索命令与会话</span>
        <span aria-hidden="true" className="hidden shrink-0 items-center gap-1 sm:flex"><Kbd>Ctrl</Kbd><Kbd>K</Kbd></span>
      </Button>
      <div className="pointer-events-none flex min-w-0 items-center justify-end gap-0.5 sm:gap-1 [&>*]:pointer-events-auto">
        <div id={desktopInspectorSlot} className="shrink-0 empty:hidden" />
        {native && !nativeTitlebar && <div className="ns-desktop-controls flex shrink-0 items-center border-l border-border-seam pl-0.5 sm:ml-1 sm:gap-0.5 sm:pl-1" aria-label="窗口控制">
          <Button variant="ghost" size="icon-sm" className="size-6 sm:size-8" aria-label="最小化窗口" onClick={() => void control('minimize')}><Minus aria-hidden="true" /></Button>
          <Button variant="ghost" size="icon-sm" className="size-6 sm:size-8" aria-label={maximized ? '还原窗口' : '最大化窗口'} onClick={() => void control('maximize')}>{maximized ? <Copy aria-hidden="true" /> : <Square aria-hidden="true" />}</Button>
          <Button variant="ghost" size="icon-sm" className="size-6 hover:bg-signal-tint hover:text-signal sm:size-8" aria-label="关闭窗口" onClick={() => void control('close')}><X aria-hidden="true" /></Button>
        </div>}
      </div>
    </header>
    {error && <p role="alert" className="px-4 py-2 text-label text-signal">{error}</p>}
  </>;
}
