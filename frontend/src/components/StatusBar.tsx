import { tr } from '../lib/language.ts';
import { useBackend } from '@/hooks/useBackend';
import { Link } from 'react-router-dom';
import { Button } from './ui/button';

export default function StatusBar() {
  const { health, degraded, failedModules, backendError, startingBackend, restartBackend } = useBackend();
  if (health === 'online' && degraded) return <footer className="border-t border-border-soft bg-bg-panel px-4 py-2 text-label text-warn">
    <span role="status">{tr("部分服务暂不可用")}{failedModules.length > 0 ? ' · ' + failedModules.join('、') : ''}</span>
  </footer>;
  if (health === 'online' && !backendError) return <footer className="sr-only"><span role="status">{tr("后端在线")}</span></footer>;
  if (!backendError && !startingBackend) return null;
  return <footer className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border-soft bg-bg-panel px-4 py-2 text-label">
    <span role="status" className="shrink-0 font-medium text-text-2">{startingBackend ? tr("后端启动中…") : tr("后端离线")}</span>
    {backendError && <Link to="/settings" className="min-w-0 flex-1 break-words text-signal underline-offset-2 hover:underline">{backendError}</Link>}
    <Button size="sm" variant="outline" disabled={startingBackend} onClick={() => void restartBackend()}>{startingBackend ? tr("启动中…") : tr("重试启动")}</Button>
  </footer>;
}
