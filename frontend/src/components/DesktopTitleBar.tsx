import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Minus, Square, Copy, X, Search } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { api } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { Button } from './ui/button';
import { ProjectSwitcher } from './workbench/Sidebar';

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
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border-soft bg-bg-panel px-2 sm:px-3">
      {projectView && workspaceReady ? <>
        <ProjectSwitcher className="max-w-48" />
        {workspace?.project_path && <span className="hidden min-w-0 max-w-[40vw] truncate font-mono text-meta text-text-3 sm:block" title={workspace.project_path}>{workspace.project_path}</span>}
      </> : <Button asChild variant="ghost"><Link to="/home" aria-current={pathname === '/home' ? 'page' : undefined}>项目</Link></Button>}
      <div className="h-full flex-1" {...(native && !nativeTitlebar ? { 'data-tauri-drag-region': true } : {})} />
      <Button variant="ghost" size="sm" type="button" aria-label="打开命令面板" aria-keyshortcuts="Control+K" onClick={onOpenCommands}>
        <Search aria-hidden="true" />
        <kbd className="hidden text-meta text-text-3 sm:inline">Ctrl+K</kbd>
      </Button>
      {native && !nativeTitlebar && <div className="flex shrink-0 items-center gap-1" aria-label="窗口控制">
        <Button variant="ghost" size="icon-sm" aria-label="最小化窗口" onClick={() => void control('minimize')}><Minus aria-hidden="true" /></Button>
        <Button variant="ghost" size="icon-sm" aria-label={maximized ? '还原窗口' : '最大化窗口'} onClick={() => void control('maximize')}>{maximized ? <Copy aria-hidden="true" /> : <Square aria-hidden="true" />}</Button>
        <Button variant="ghost" size="icon-sm" aria-label="关闭窗口" onClick={() => void control('close')}><X aria-hidden="true" /></Button>
      </div>}
    </header>
    {error && <p role="alert" className="px-4 py-2 text-label text-signal">{error}</p>}
  </>;
}
