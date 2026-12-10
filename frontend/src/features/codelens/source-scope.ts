import { createElement, useCallback } from 'react';
import { SourceEvidence } from '@/components/CodeLensEvidence';
import { useInspector } from '@/components/workbench/Inspector';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { isSourceLocation, type SourceHit } from './source-tree';

export type SourceScope = { workspaceId: string; projectPath: string; projectId: string };

export function sourceScopeCurrent(scope: SourceScope, includeIndex = true) {
  const state = useWorkspaceStore.getState();
  const current = state.workspaces.find(workspace => workspace.id === state.activeId);
  return state.hydrated && current?.id === scope.workspaceId && current.project_path === scope.projectPath &&
    (!includeIndex || current.project_id === scope.projectId);
}

export function useSourcePreview(scope: SourceScope) {
  const { openInspection } = useInspector();
  return useCallback((location: SourceHit, trigger: HTMLElement) => {
    if (!sourceScopeCurrent(scope) || !isSourceLocation(location)) return;
    const range = { ...location, end_line: Math.min(location.end_line, location.start_line + 199) };
    openInspection({
      title: location.file,
      description: location.symbol ? `${location.symbol} · 第 ${location.start_line} 行` : `第 ${location.start_line} 行`,
      content: createElement(SourceEvidence, {
        key: `${scope.workspaceId}:${scope.projectId}:${location.file}:${location.start_line}:${range.end_line}:${location.source_hash}`,
        workspaceId: scope.workspaceId,
        location: range,
        snapshot: location.excerpt,
        snapshotLabel: '搜索时读取的节选',
      }),
    }, trigger);
  }, [openInspection, scope]);
}
