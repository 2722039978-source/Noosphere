const KEY = 'noosphere-launch-view-v1';

type ProjectView = {
  workspaceId: string;
  pathname: string;
  search: string;
  hash: string;
};

const projectPaths = new Set(['/chat', '/chat/tasks', '/chat/memory', '/chat/sources']);

export function projectLaunchView(workspaceId: string, projectPath: string, location: Pick<ProjectView, 'pathname' | 'search' | 'hash'>): ProjectView | null {
  if (!workspaceId || !projectPath || !projectPaths.has(location.pathname)) return null;
  const params = new URLSearchParams(location.search);
  let search = '';
  if (location.pathname === '/chat/tasks') {
    const id = params.get('task');
    if (id && id !== 'new') search = '?' + new URLSearchParams({ task: id });
  } else if (location.pathname === '/chat/memory' && params.get('view') === 'history') {
    search = '?view=history';
  }
  return { workspaceId, pathname: location.pathname, search, hash: location.hash.startsWith('#') ? location.hash : '' };
}

export function readLaunchView(storage: Pick<Storage, 'getItem'>) {
  try {
    const value = JSON.parse(storage.getItem(KEY) ?? 'null');
    if (value && typeof value.workspaceId === 'string' && typeof value.pathname === 'string'
      && typeof value.search === 'string' && typeof value.hash === 'string') {
      return projectLaunchView(value.workspaceId, 'project', value);
    }
  } catch { /* Local preference storage is optional. */ }
  return null;
}

export function writeLaunchView(storage: Pick<Storage, 'setItem' | 'removeItem'>, value: ProjectView | null) {
  try {
    if (value) storage.setItem(KEY, JSON.stringify(value));
    else storage.removeItem(KEY);
  } catch { /* Local preference storage is optional. */ }
}
