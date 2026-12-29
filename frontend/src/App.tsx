import { language, subscribeLanguage } from '@/lib/language';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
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

const loadPalette = () => import('@/components/workbench/CommandPalette').then(module => ({ default: module.CommandPalette }));
const CommandPalette = lazy(loadPalette);

// Opening the palette changes only the overlay. Route and store subscriptions
// still update the workbench independently, including an active generation.
const Workbench = memo(function Workbench({ openCommands }: { openCommands: () => void }) {
  const locale = useSyncExternalStore(subscribeLanguage, language);
  return <>
    <DesktopTitleBar onOpenCommands={openCommands} />
    <WorkspaceLifecycle />
    <ChatLifecycle />
    <ArchiveReturn><AppRoutes key={locale} /></ArchiveReturn>
    <WorkspaceHandoff />
    <StatusBar />
    <StartupCurtain />
  </>;
});

function DesktopApp() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [commandsOpen, setCommandsOpen] = useState(false);
  const priorFocus = useRef<HTMLElement | null>(null);
  const focusFrame = useRef<number>();
  useEffect(() => {
    // Warm the local chunk at idle without mounting queries or delaying launch.
    if (typeof window.requestIdleCallback !== 'function') return;
    const idle = window.requestIdleCallback(() => { void loadPalette().catch(() => {}); });
    return () => window.cancelIdleCallback(idle);
  }, []);
  useEffect(() => () => cancelAnimationFrame(focusFrame.current ?? 0), []);
  const openCommands = useCallback(() => {
    cancelAnimationFrame(focusFrame.current ?? 0);
    if (!focusFrame.current || document.activeElement !== document.body) {
      priorFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    focusFrame.current = undefined;
    setCommandsOpen(true);
  }, []);

  const updateCommands = useCallback((open: boolean) => {
    setCommandsOpen(open);
    if (!open) {
      cancelAnimationFrame(focusFrame.current ?? 0);
      focusFrame.current = requestAnimationFrame(() => {
        focusFrame.current = undefined;
        if (document.activeElement !== document.body) return;
        const target = priorFocus.current;
        if (target?.isConnected && target !== document.body) target.focus({ preventScroll: true });
        else document.getElementById('workspace-main')?.focus();
      });
    }
  }, []);

  useEffect(() => {
    const shortcuts = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat || event.altKey || event.ctrlKey === event.metaKey) return;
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
    <Workbench openCommands={openCommands} />
    {commandsOpen && <Suspense fallback={null}><CommandPalette open onOpenChange={updateCommands} /></Suspense>}
  </div>;
}

export default function App() {
  return <ErrorBoundary><AppProviders><DesktopApp /></AppProviders></ErrorBoundary>;
}
