import { tr } from '../lib/language.ts';
import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { LoadingState } from '@/components/ui/feedback';
import { useChatPersistence, useChatStore } from '@/features/chat/chat-store';
import { useBackend } from '@/hooks/useBackend';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { projectLaunchView, readLaunchView, writeLaunchView } from './launch-state';

export function WorkspaceLifecycle() {
  const { pathname, search, hash } = useLocation();
  const ready = useWorkspaceStore(state => state.hydrated);
  const workspace = useWorkspaceStore(state => state.workspaces.find(item => item.id === state.activeId));
  const chatReady = useChatPersistence(state => state.ready);
  const workspaceId = workspace?.id;

  useEffect(() => {
    if (ready && chatReady && workspaceId) useChatStore.getState().restoreWorkspaceSession(workspaceId);
  }, [ready, chatReady, workspaceId]);

  useEffect(() => {
    if (pathname === '/home' || pathname === '/settings' || pathname.startsWith('/models/')) {
      writeLaunchView(localStorage, null);
    } else if (ready && workspace && (pathname === '/chat' || pathname.startsWith('/chat/'))) {
      writeLaunchView(localStorage, projectLaunchView(workspace.id, workspace.project_path, { pathname, search, hash }));
    }
  }, [pathname, search, hash, ready, workspace]);

  return null;
}

export function LaunchGate() {
  const [target] = useState(() => readLaunchView(localStorage));
  const [missing, setMissing] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [selected, setSelected] = useState(false);
  const { health } = useBackend();
  const ready = useWorkspaceStore(state => state.hydrated);

  useEffect(() => {
    if (!target || ready || health !== 'online') return;
    let active = true;
    setLoadFailed(false);
    void useWorkspaceStore.getState().refresh().catch(() => { if (active) setLoadFailed(true); });
    return () => { active = false; };
  }, [target, ready, health, attempt]);

  useEffect(() => {
    if (!target || !ready) return;
    const state = useWorkspaceStore.getState();
    if (!state.workspaces.some(item => item.id === target.workspaceId && item.project_path)) {
      setMissing(true);
      return;
    }
    if (state.activeId !== target.workspaceId) state.select(target.workspaceId);
    setSelected(true);
  }, [target, ready]);

  if (!target || missing) return <Navigate to="/home" replace />;
  if (selected) return <Navigate to={{ pathname: target.pathname, search: target.search, hash: target.hash }} replace />;
  return <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
    {loadFailed && health === 'online' ? <>
      <p role="alert" className="text-signal">{tr("暂时无法读取上次打开的项目。")}</p>
      <Button type="button" variant="outline" onClick={() => setAttempt(value => value + 1)}>{tr("重试读取项目")}</Button>
    </> : <LoadingState className="py-0" label={health === 'offline' || health === 'error' ? tr("正在等待本地服务恢复…") : tr("正在恢复上次的项目…")} />}
    <Button asChild variant="ghost"><Link to="/home" replace>{tr("查看所有项目")}</Link></Button>
  </div>;
}
