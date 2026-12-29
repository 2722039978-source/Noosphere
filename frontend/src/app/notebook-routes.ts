import { localizeLabels } from '../lib/language.ts';
export const NOTEBOOK_ROUTES = {
  home: '/home',
  chat: '/chat',
  tasks: '/chat/tasks',
  memory: '/chat/memory',
  sources: '/chat/sources',
  modelSpace: '/models',
  localModels: '/models/local',
  apiConnections: '/models/api',
  connectionCheck: '/models/check',
  experiments: '/models/lab',
  datasets: '/models/lab/datasets',
  reports: '/models/reports',
  releases: '/models/releases',
  runtimeStatus: '/models/status',
  settings: '/settings',
} as const;

export const MODEL_NAV_ITEMS = localizeLabels([
  { to: NOTEBOOK_ROUTES.localModels, label: '本地模型' },
  { to: NOTEBOOK_ROUTES.apiConnections, label: 'API 连接' },
  { to: NOTEBOOK_ROUTES.connectionCheck, label: '连接检查' },
  { to: NOTEBOOK_ROUTES.experiments, label: '实验与数据集' },
  { to: NOTEBOOK_ROUTES.reports, label: '评测报告' },
  { to: NOTEBOOK_ROUTES.releases, label: '发布' },
  { to: NOTEBOOK_ROUTES.runtimeStatus, label: '运行状态' },
] as const);

type Alias = readonly [from: string, to: string, preserveRecord?: true];

export const WORKSPACE_ROUTE_ALIASES: readonly Alias[] = [
  ['/nebula', NOTEBOOK_ROUTES.memory],
  ['/codelens', NOTEBOOK_ROUTES.sources],
  ['/devops', NOTEBOOK_ROUTES.runtimeStatus],
  ['/gateway', NOTEBOOK_ROUTES.localModels],
  ['/model-hub', NOTEBOOK_ROUTES.localModels],
  ['/model-hub/config', NOTEBOOK_ROUTES.apiConnections],
  ['/model-check', NOTEBOOK_ROUTES.connectionCheck],
  ['/model-lab', NOTEBOOK_ROUTES.experiments],
  ['/model-lab/datasets', NOTEBOOK_ROUTES.datasets],
  ['/evaluation-reports', NOTEBOOK_ROUTES.reports],
  ['/evaluation-reports/:id', NOTEBOOK_ROUTES.reports, true],
  ['/release-center', NOTEBOOK_ROUTES.releases],
  ['/release-center/:id', NOTEBOOK_ROUTES.releases, true],
];
