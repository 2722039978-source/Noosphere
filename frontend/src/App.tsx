import { ErrorBoundary } from '@/components/ErrorBoundary';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { AppProviders } from '@/app/providers';
import { AppRoutes } from '@/app/routes';
import { ArchiveReturn } from '@/app/ArchiveReturn';
import { WorkspaceHandoff } from '@/app/WorkspaceHandoff';
import { WorkspaceLifecycle } from '@/app/LaunchGate';
import { StartupCurtain } from '@/app/StartupCurtain';
import { DesktopTitleBar } from '@/components/DesktopTitleBar';
import StatusBar from '@/components/StatusBar';
import { ChatLifecycle } from '@/features/chat/ChatLifecycle';
import '@/features/home/archive.css';

const CommandPalette = lazy(() => import('@/components/workbench/CommandPalette').then(module => ({ default: module.CommandPalette })));

function DesktopApp() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [commandsOpen, setCommandsOpen] = useState(false);
  const priorFocus = useRef<HTMLElement | null>(null);
  const focusFrame = useRef<number>();
  const openCommands = useCallback(() => {
    priorFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setCommandsOpen(true);
  }, []);

  const updateCommands = useCallback((open: boolean) => {
    setCommandsOpen(open);
    if (!open) {
      cancelAnimationFrame(focusFrame.current ?? 0);
      focusFrame.current = requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        const target = priorFocus.current;
        if (target?.isConnected && target !== document.body) target.focus();
        else document.getElementById('workspace-main')?.focus();
      });
    }
  }, []);

  useEffect(() => {
    const shortcuts = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.ctrlKey === event.metaKey) return;
      const key = event.key.toLowerCase();
      if (!event.shiftKey && key === 'k') {
        event.preventDefault();
        if (commandsOpen) updateCommands(false);
        else openCommands();
      } else if (event.shiftKey && key === 'o') {
        event.preventDefault();
        if (commandsOpen) updateCommands(false);
        if (pathname !== '/home') navigate('/home');
      }
    };
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, [commandsOpen, navigate, openCommands, pathname, updateCommands]);

  return <div className="relative flex h-dvh flex-col overflow-hidden bg-bg-app">
    <DesktopTitleBar onOpenCommands={openCommands} />
    <WorkspaceLifecycle />
    <ChatLifecycle />
    <ArchiveReturn><AppRoutes /></ArchiveReturn>
    <WorkspaceHandoff />
    <StatusBar />
    <StartupCurtain />
    {commandsOpen && <Suspense fallback={null}><CommandPalette open onOpenChange={updateCommands} /></Suspense>}
  </div>;
}

export default function App() {
  return <ErrorBoundary><AppProviders><DesktopApp /></AppProviders></ErrorBoundary>;
}
