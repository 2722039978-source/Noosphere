import { tr } from '../lib/language.ts';
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation, useNavigationType } from "react-router-dom";
import { AppLayout } from "./layout";
import { LaunchGate } from "./LaunchGate";
import { NOTEBOOK_ROUTES, WORKSPACE_ROUTE_ALIASES } from "./notebook-routes";
import { getWorkspacePage, preloadWorkspace } from "./workspace-loaders";
import { LoadingState } from "@/components/ui/feedback";

const ChatPage = lazy(() => preloadWorkspace().then((m) => ({ default: m.ChatPage })));
const TasksPage = lazy(() => import("@/features/chat/TasksPage").then((m) => ({ default: m.TasksPage })));
const HomePage = lazy(() => {
  void preloadWorkspace().catch(() => undefined);
  return import("@/features/home/HomePage").then((m) => ({ default: m.HomePage }));
});
const NebulaPage = lazy(() => import("@/features/nebula/NebulaPage").then((m) => ({ default: m.NebulaPage })));
const CodeLensPage = lazy(() => import("@/features/codelens/CodeLensPage").then((m) => ({ default: m.CodeLensPage })));
const DevOpsPage = lazy(() => import("@/features/devops/DevOpsPage").then((m) => ({ default: m.DevOpsPage })));
const SettingsPage = lazy(() => import("@/features/settings/SettingsPage").then((m) => ({ default: m.SettingsPage })));
const ModelHubPage = lazy(() => import('@/features/model-lab/ModelHubPage').then(m => ({ default: m.ModelHubPage })));
const LocalModelsPage = lazy(() => import('@/features/gateway/LocalModelsPage').then(m => ({ default: m.LocalModelsPage })));
const ModelCheckPage = lazy(() => import('@/features/model-lab/ModelCheckPage').then(m => ({ default: m.ModelCheckPage })));
const ModelLabPage = lazy(() => import('@/features/model-lab/ModelLabPage').then(m => ({ default: m.ModelLabPage })));
const DatasetManagerPage = lazy(() => import('@/features/model-lab/DatasetManagerPage').then(m => ({ default: m.DatasetManagerPage })));
const EvaluationReportPage = lazy(() => import('@/features/model-lab/EvaluationReportPage').then(m => ({ default: m.EvaluationReportPage })));

const ReleaseCenterPage = lazy(() => import('@/features/modelops/ReleaseCenterPage').then(m => ({ default: m.ReleaseCenterPage })));
const ReleaseDetailPage = lazy(() => import('@/features/modelops/ReleaseDetailPage').then(m => ({ default: m.ReleaseDetailPage })));

const DesignPage = import.meta.env.DEV ? lazy(() => import("@/features/design/DesignPage")) : null;

function PageAnchor() {
  const { pathname, hash, key } = useLocation();
  useEffect(() => {
    const id = hash.slice(1) || (pathname === NOTEBOOK_ROUTES.settings ? 'settings-start' : pathname === NOTEBOOK_ROUTES.sources ? 'codelens-start' : '');
    if (id) document.getElementById(id)?.scrollIntoView({ block: 'start', inline: 'nearest' });
  }, [pathname, hash, key]);
  return null;
}

function Screen({ children, animate = true }: { children: ReactNode; animate?: boolean }) {
  const { pathname } = useLocation();
  const navigation = useNavigationType();
  const page = pathname === NOTEBOOK_ROUTES.home ? 'archive' : 'content';
  return (
    <Suspense fallback={<LoadingState className="h-full" label={tr("正在打开工作区…")} />}>
      {animate ? (
        <div key={pathname} data-page={page} data-navigation={navigation} className="ns-view-enter relative flex min-h-0 min-w-0 flex-1 flex-col">
          {children}
        </div>
      ) : children}
      <PageAnchor />
    </Suspense>
  );
}

function RouteRedirect({ to, preserveRecord }: { to: string; preserveRecord?: boolean }) {
  const { pathname, search, hash, state } = useLocation();
  // Carry the original encoded path segment through the redirect. Reading a
  // decoded param here could change IDs containing a slash or percent sign.
  const original = preserveRecord ? pathname.replace(/\/+$/, '') : '';
  const record = original.slice(original.lastIndexOf('/') + 1);
  return <Navigate replace to={{ pathname: record ? `${to}/${record}` : to, search, hash }} state={state} />;
}

function ConversationRoute() {
  const { search } = useLocation();
  const [Page] = useState(() => getWorkspacePage() ?? ChatPage);
  return new URLSearchParams(search).get('task')
    ? <RouteRedirect to={NOTEBOOK_ROUTES.tasks} />
    : <Screen><Page /></Screen>;
}

export function AppRoutes() {
  return (
    <Routes>
      {DesignPage && <Route path="/__design" element={<Screen><DesignPage /></Screen>} />}
      <Route path="/" element={<LaunchGate />} />
      <Route path="/archive" element={<RouteRedirect to={NOTEBOOK_ROUTES.home} />} />
      <Route path={NOTEBOOK_ROUTES.home} element={<Screen><HomePage /></Screen>} />
      <Route element={<AppLayout area="project" />}>
        <Route path={NOTEBOOK_ROUTES.chat} element={<ConversationRoute />} />
        <Route path={NOTEBOOK_ROUTES.tasks} element={<Screen><TasksPage /></Screen>} />
        <Route path={NOTEBOOK_ROUTES.memory} element={<Screen><NebulaPage /></Screen>} />
        <Route path={NOTEBOOK_ROUTES.sources} element={<Screen><CodeLensPage /></Screen>} />
      </Route>
      <Route element={<AppLayout area="settings" />}>
        <Route path={NOTEBOOK_ROUTES.settings} element={<Screen><SettingsPage /></Screen>} />
      </Route>
      <Route path={NOTEBOOK_ROUTES.modelSpace} element={<AppLayout area="models" />}>
        <Route index element={<RouteRedirect to={NOTEBOOK_ROUTES.localModels} />} />
        <Route path={NOTEBOOK_ROUTES.localModels} element={<Screen><LocalModelsPage /></Screen>} />
        <Route path={NOTEBOOK_ROUTES.apiConnections} element={<Screen><ModelHubPage /></Screen>} />
        <Route path={NOTEBOOK_ROUTES.connectionCheck} element={<Screen><ModelCheckPage /></Screen>} />
        <Route path={NOTEBOOK_ROUTES.experiments} element={<Screen><ModelLabPage /></Screen>} />
        <Route path={NOTEBOOK_ROUTES.datasets} element={<Screen><DatasetManagerPage /></Screen>} />
        <Route path={NOTEBOOK_ROUTES.reports} element={<Screen><EvaluationReportPage /></Screen>} />
        <Route path={`${NOTEBOOK_ROUTES.reports}/:id`} element={<Screen><EvaluationReportPage /></Screen>} />
        <Route path={NOTEBOOK_ROUTES.releases} element={<Screen><ReleaseCenterPage /></Screen>} />
        <Route path={`${NOTEBOOK_ROUTES.releases}/:id`} element={<Screen><ReleaseDetailPage /></Screen>} />
        <Route path={NOTEBOOK_ROUTES.runtimeStatus} element={<Screen><DevOpsPage /></Screen>} />
      </Route>
      {WORKSPACE_ROUTE_ALIASES.map(([from, to, preserveRecord]) => (
        <Route key={from} path={from} element={<RouteRedirect to={to} preserveRecord={preserveRecord} />} />
      ))}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
