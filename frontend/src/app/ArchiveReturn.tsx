import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { NOTEBOOK_ROUTES } from './notebook-routes';

interface ArchiveReturnRequest {
  key: string;
  projectId: string;
}

const ReturnContext = createContext<ArchiveReturnRequest | undefined>(undefined);
export const useArchiveReturn = () => useContext(ReturnContext);

function isProjectRoute(path: string) {
  return path === NOTEBOOK_ROUTES.chat || path.startsWith(NOTEBOOK_ROUTES.chat + '/');
}

export function ArchiveReturn({ children }: { children: ReactNode }) {
  const { key, pathname } = useLocation();
  const workspaceId = useWorkspaceStore(state => state.activeId);
  const previous = useRef({ pathname, workspaceId });
  const [faded, setFaded] = useState<string>();
  const [arrived, setArrived] = useState<ArchiveReturnRequest>();
  const returning = pathname === NOTEBOOK_ROUTES.home && isProjectRoute(previous.current.pathname)
    ? { key, projectId: previous.current.workspaceId }
    : arrived?.key === key && pathname === NOTEBOOK_ROUTES.home ? arrived : undefined;

  useLayoutEffect(() => {
    if (returning && arrived?.key !== key) setArrived(returning);
    previous.current = { pathname, workspaceId };
  }, [arrived, key, pathname, returning, workspaceId]);

  return <ReturnContext.Provider value={returning}>
    {children}
    {returning && faded !== returning.key && <div key={returning.key} className="ns-archive-crossfade" data-archive-return-fade="" aria-hidden="true" onAnimationEnd={() => setFaded(returning.key)} />}
  </ReturnContext.Provider>;
}
