import { tr } from '../lib/language.ts';
import { useEffect, useLayoutEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { RefreshCw, ArrowRight } from 'lucide-react';
import { readArchiveLayout } from '@/features/home/archive-preference';
import { BrandMark } from '@/components/BrandMark';
import { Button } from '@/components/ui/button';
import { useBackend } from '@/hooks/useBackend';
import { useExperienceStore } from '@/stores/experience-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { notifyStartupRevealed, setStartupHolding } from './startup-readiness';

const SETTLE_DELAY_MS = 40;
const REVEAL_DURATION_MS = 240;
const COLD_START_GRACE_MS = 6500;
const FALLBACK_TIMEOUT_MS = 10000;

type StepState = 'done' | 'loading' | 'error';

/**
 * Wait for the local services and workspace records. The archive can open
 * with its static picture while WebGL prepares in the background.
 */
export function StartupCurtain() {
  const { pathname } = useLocation();
  const [archiveLayout] = useState(readArchiveLayout);
  const bootEnabled = useExperienceStore(state => state.boot);
  const motion = useExperienceStore(state => state.motion);
  const { health, modelsReady, modelsError, startingBackend, backendError, restartBackend } = useBackend();
  const workspacesHydrated = useWorkspaceStore(state => state.hydrated);

  const skipImmediately = !bootEnabled || pathname === '/__design';
  const [phase, setPhase] = useState<'holding' | 'revealing' | 'done'>(() => (skipImmediately ? 'done' : 'holding'));
  const [graceElapsed, setGraceElapsed] = useState(false);
  const [timedOut, setTimedOut] = useState(false);

  useLayoutEffect(() => {
    setStartupHolding(phase !== 'done');
    return () => setStartupHolding(false);
  }, [phase]);

  // Trigger early workspace hydration as soon as the backend comes online so
  // projects and models finish loading together before the curtain parts.
  useEffect(() => {
    if (phase === 'done' || health !== 'online' || workspacesHydrated) return;
    void useWorkspaceStore.getState().refresh().catch(() => {});
  }, [phase, health, workspacesHydrated]);

  useEffect(() => {
    if (phase !== 'holding') return;
    const graceTimer = window.setTimeout(() => setGraceElapsed(true), COLD_START_GRACE_MS);
    const timeoutTimer = window.setTimeout(() => setTimedOut(true), FALLBACK_TIMEOUT_MS);
    return () => {
      window.clearTimeout(graceTimer);
      window.clearTimeout(timeoutTimer);
    };
  }, [phase]);

  const backendDone = health === 'online';
  const waitingForColdStart = Boolean(backendError && /正在等待后端启动|尚未报告监听地址/.test(backendError));
  const backendFailed = graceElapsed && !startingBackend && !waitingForColdStart && (health === 'offline' || health === 'error');
  const modelsDone = modelsReady || Boolean(modelsError);
  const projectsDone = workspacesHydrated;
  const allReady = backendDone && modelsDone && projectsDone;

  useEffect(() => {
    if (phase !== 'holding' || !allReady) return;
    const settleTimer = window.setTimeout(() => setPhase('revealing'), SETTLE_DELAY_MS);
    return () => window.clearTimeout(settleTimer);
  }, [phase, allReady]);

  useEffect(() => {
    if (phase !== 'revealing') return;
    const doneTimer = window.setTimeout(() => {
      setPhase('done');
      notifyStartupRevealed();
    }, motion === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : REVEAL_DURATION_MS);
    return () => window.clearTimeout(doneTimer);
  }, [phase, motion]);

  if (phase === 'done') return null;

  const steps: ReadonlyArray<{ code: string; label: string; detail: string; state: StepState }> = [
    {
      code: '01',
      label: tr("后端服务"),
      detail: backendDone ? tr("已连接") : backendFailed ? tr("连接失败") : startingBackend || waitingForColdStart ? tr("正在启动后端…") : tr("检测服务中…"),
      state: backendDone ? 'done' : backendFailed ? 'error' : 'loading',
    },
    {
      code: '02',
      label: tr("模型连接"),
      detail: modelsReady ? tr("已就绪") : modelsError ? tr("读取异常") : tr("同步本地与 API 模型…"),
      state: modelsDone ? (modelsError ? 'error' : 'done') : 'loading',
    },
    {
      code: '03',
      label: tr("项目档案"),
      detail: projectsDone ? tr("已加载") : tr("读取工作区记录…"),
      state: projectsDone ? 'done' : backendFailed ? 'error' : 'loading',
    },
  ];

  const completedCount = steps.filter(step => step.state === 'done').length;
  const progress = Math.round((completedCount / steps.length) * 100);
  const canDismiss = timedOut || backendFailed;

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={tr("正在准备 Noosphere 工作台")}
      data-startup-curtain=""
      data-archive-layout={archiveLayout}
      data-state={phase}
      className="ns-startup-curtain ns-paper fixed inset-0 z-50 grid place-items-center p-6 text-text-1"
    >
      <div className="ns-startup-progress grid w-full min-w-0 max-w-md gap-5">
        <header className="flex items-center justify-between gap-3 border-b border-border-hairline pb-4">
          <div className="flex items-center gap-2.5">
            <BrandMark className="size-8" />
            <div className="grid">
              <span className="ns-wordmark text-text-1">
                Noosphere<span aria-hidden="true" className="ns-brand-dot">.</span>
              </span>
              <span className="font-mono text-meta tracking-[0.08em] text-text-3 uppercase">
                INITIALIZING WORKBENCH
              </span>
            </div>
          </div>
          <span className="font-mono text-view font-semibold text-text-1">
            {String(progress).padStart(2, '0')}%
          </span>
        </header>

        <ol className="grid" aria-label={tr("启动进度")}>
          {steps.map(step => (
            <li
              key={step.code}
              className="flex items-center justify-between gap-3 border-b border-border-hairline py-3 text-ui"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span className="font-mono text-meta text-text-3">{step.code}</span>
                <span
                  aria-hidden="true"
                  className={
                    step.state === 'done'
                      ? 'size-2 shrink-0 bg-optics'
                      : step.state === 'error'
                        ? 'size-2 shrink-0 bg-signal-light'
                        : 'ns-beam-pulse size-2 shrink-0 bg-amber'
                  }
                />
                <span className={step.state === 'done' ? 'font-medium text-text-1' : 'text-text-2'}>
                  {step.label}
                </span>
              </span>
              <span className={
                'truncate font-mono text-meta ' +
                (step.state === 'done' ? 'text-optics-ink' : step.state === 'error' ? 'text-signal' : 'text-text-3')
              }>
                {step.detail}
              </span>
            </li>
          ))}
        </ol>

        <div className="h-1 overflow-hidden bg-border-hairline">
          <div
            className="h-full bg-amber transition-[width] duration-300 ease-(--motion-ease)"
            style={{ width: `${progress}%` }}
          />
        </div>

        {canDismiss && (
          <footer className="grid gap-2.5 border-t border-border-hairline pt-3.5">
            {backendError && <p role="alert" className="text-label text-signal">{backendError}</p>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {backendFailed && (
                <Button type="button" size="sm" variant="outline" disabled={startingBackend} onClick={() => void restartBackend()}>
                  <RefreshCw aria-hidden="true" />{startingBackend ? tr("正在重启…") : tr("重试启动后端")}
                </Button>
              )}
              <Button type="button" size="sm" onClick={() => setPhase('revealing')}>
                {tr("直接进入")}<ArrowRight aria-hidden="true" />
              </Button>
            </div>
          </footer>
        )}
      </div>
    </div>
  );
}
