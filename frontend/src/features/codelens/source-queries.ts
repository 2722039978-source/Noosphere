import { tr } from '../../lib/language.ts';
import { api, type SourceLocation } from '@/lib/api';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { isSourceLocation, sourcePathParts } from './source-tree';

interface ProjectSearchScope {
  workspaceId: string;
  projectPath?: string;
  indexId?: string;
}

const cacheLifetime = 3000;

function readScoped<T>(scope: ProjectSearchScope, read: () => Promise<T>) {
  return async ({ signal }: { signal: AbortSignal }) => {
    function verify() {
      const state = useWorkspaceStore.getState();
      const active = state.workspaces.find(workspace => workspace.id === state.activeId);
      if (signal.aborted || !state.hydrated || active?.id !== scope.workspaceId ||
          active.project_path !== scope.projectPath || active.project_id !== scope.indexId) {
        throw new DOMException(tr("项目或索引已变化。"), 'AbortError');
      }
    }
    verify();
    const value = await read();
    verify();
    return value;
  };
}
export function projectSourceKey(workspaceId: string) {
  return ['project-sources', workspaceId] as const;
}

export function projectTextQuery(scope: ProjectSearchScope, term: string) {
  const { workspaceId, projectPath, indexId } = scope;
  return {
    queryKey: [...projectSourceKey(workspaceId), 'text', projectPath, indexId, term] as const,
    queryFn: readScoped(scope, () => api.codelensProjectSearch(workspaceId, term)),
    staleTime: cacheLifetime,
    retry: false as const,
  };
}

export function projectSymbolQuery(scope: ProjectSearchScope, term: string) {
  const { workspaceId, projectPath, indexId } = scope;
  return {
    queryKey: [...projectSourceKey(workspaceId), 'symbols', projectPath, indexId, term] as const,
    queryFn: readScoped(scope, () => api.codelensTrace(workspaceId, term)),
    staleTime: cacheLifetime,
    retry: false as const,
  };
}

export function projectFileQuery(scope: ProjectSearchScope, file?: string) {
  const { workspaceId, projectPath, indexId } = scope;
  return {
    queryKey: [...projectSourceKey(workspaceId), 'file', projectPath, indexId, file] as const,
    queryFn: readScoped(scope, async () => {
      if (!file || !sourcePathParts(file)) return null;
      try {
        const result = await api.codelensSource(workspaceId, { file, start_line: 1, end_line: 1 });
        return result.matches_version && result.file === file && result.start_line === 1 && result.end_line === 1 ? result : null;
      } catch {
        // A path being typed may not identify a file yet; keep other search results available.
        return null;
      }
    }),
    staleTime: cacheLifetime,
    retry: false as const,
  };
}

export function uniqueSourceLocations(locations: readonly SourceLocation[], limit: number) {
  const matches = new Map<string, SourceLocation>();
  for (const location of locations) {
    if (!isSourceLocation(location)) continue;
    const key = location.file + ':' + location.start_line;
    if (!matches.has(key)) matches.set(key, location);
    if (matches.size >= limit) break;
  }
  return [...matches.values()];
}
