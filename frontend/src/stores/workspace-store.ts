import { tr } from '../lib/language.ts';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { api, type Workspace } from '@/lib/api';
import { useUiStore } from './ui-store';

export const LOCAL_WORKSPACE: Workspace = {
  id: 'local', name: '本地工作区', project_path: '', project_id: '', default_model_id: '', created_at: '', updated_at: '',
};

export type WorkspaceInput = Partial<Workspace> & Pick<Workspace, 'name' | 'project_path' | 'default_model_id'>;

interface WorkspaceState {
  activeId: string;
  recentProjectIds: string[];
  lastChatByWorkspace: Record<string, string>;
  workspaces: Workspace[];
  hydrated: boolean;
  refresh: () => Promise<void>;
  select: (id: string) => void;
  rememberChat: (workspaceId: string, sessionId: string | null) => void;
  save: (input: WorkspaceInput) => Promise<Workspace>;
  openProject: (path: string) => Promise<Workspace>;
}

function syncProject(workspace: Workspace) {
  // Both values come from the same backend record; never carry the old project's ID.
  useUiStore.setState({ projectPath: workspace.project_path, projectId: workspace.project_id });
}

let workspaceEpoch = 0;
let refreshInFlight: Promise<void> | null = null;

export const useWorkspaceStore = create<WorkspaceState>()(persist((set, get) => ({
  activeId: 'local',
  recentProjectIds: [],
  lastChatByWorkspace: {},
  workspaces: [LOCAL_WORKSPACE],
  hydrated: false,
  refresh: () => {
    if (refreshInFlight) return refreshInFlight;
    const epoch = workspaceEpoch;
    refreshInFlight = (async () => {
      const response = await api.listWorkspaces();
      if (epoch !== workspaceEpoch) return;
      if (!Array.isArray(response.workspaces) || !response.workspaces.length) throw new Error(tr('无法读取工作区列表，请重试。'));
      const state = get();
      const active = response.workspaces.find(workspace => workspace.id === state.activeId) ?? response.workspaces.find(workspace => workspace.id === 'local') ?? response.workspaces[0];
      const oldActive = state.workspaces.find(workspace => workspace.id === state.activeId);
      const draftPath = useUiStore.getState().projectPath;
      const valid = new Set(response.workspaces.map(workspace => workspace.id));
      set({ workspaces: response.workspaces, activeId: active.id, hydrated: true,
        recentProjectIds: state.recentProjectIds.filter(id => valid.has(id)),
        lastChatByWorkspace: Object.fromEntries(Object.entries(state.lastChatByWorkspace).filter(([id]) => valid.has(id))),
      });
      // Preserve an unsaved directory input while refreshing job status. It is not an indexed context.
      const legacyDraft = !state.hydrated && active.id === 'local' && !active.project_path && !!draftPath;
      if (legacyDraft || (state.hydrated && oldActive?.id === active.id && draftPath !== oldActive.project_path)) {
        useUiStore.setState({ projectId: '' });
      } else syncProject(active);
    })().finally(() => { if (epoch === workspaceEpoch) refreshInFlight = null; });
    return refreshInFlight;
  },
  select: id => {
    const workspace = get().workspaces.find(item => item.id === id);
    if (!workspace) return;
    set(state => ({ activeId: id, recentProjectIds: [id, ...state.recentProjectIds.filter(recent => recent !== id)] }));
    syncProject(workspace);
  },
  rememberChat: (workspaceId, sessionId) => {
    const existing = get().lastChatByWorkspace;
    if ((existing[workspaceId] ?? null) === sessionId) return;
    const next = { ...existing };
    if (sessionId) next[workspaceId] = sessionId;
    else delete next[workspaceId];
    set({ lastChatByWorkspace: next });
  },
  save: async input => {
    const workspace = await api.saveWorkspace(input);
    workspaceEpoch++; refreshInFlight = null;
    set(state => ({ workspaces: state.workspaces.some(item => item.id === workspace.id)
      ? state.workspaces.map(item => item.id === workspace.id ? workspace : item)
      : [...state.workspaces, workspace] }));
    if (get().activeId === workspace.id) syncProject(workspace);
    return workspace;
  },
  openProject: async path => {
    const workspace = await api.openProjectWorkspace(path);
    workspaceEpoch++; refreshInFlight = null;
    set(state => ({ workspaces: state.workspaces.some(item => item.id === workspace.id)
      ? state.workspaces.map(item => item.id === workspace.id ? workspace : item)
      : [...state.workspaces, workspace] }));
    return workspace;
  },
}), {
  name: 'noosphere-workspace-v1',
  partialize: ({ activeId, recentProjectIds, lastChatByWorkspace }) => ({ activeId, recentProjectIds, lastChatByWorkspace }),
}));
