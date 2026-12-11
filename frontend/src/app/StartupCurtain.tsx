import { useEffect, useLayoutEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { RefreshCw, ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useBackend } from '@/hooks/useBackend';
import { useExperienceStore } from '@/stores/experience-store';
import { useWorkspaceStore } from '@/stores/workspace-store';
import { notifyStartupRevealed, setStartupHolding } from './startup-readiness';

const SETTLE_DELAY_MS = 120;
const REVEAL_DURATION_MS = 460;
const COLD_START_GRACE_MS = 6500;
const FALLBACK_TIMEOUT_MS = 10000;

type StepState = 'done' | 'loading' | 'error';

function StartupBrandMark() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6 shrink-0 text-amber" fill="none">
      <path d="M12 2.5v19M3.8 7.25l16.4 9.5M20.2 7.25l-16.4 9.5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Wait for the local services and workspace records. The archive can open
 * with its static picture while WebGL prepares in the background.
 */
export function StartupCurtain() {
  const { pathname } = useLocation();
  const bootEnabled = useExperienceStore(state => state.boot);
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
    }, REVEAL_DURATION_MS);
    return () => window.clearTimeout(doneTimer);
  }, [phase]);

  if (phase === 'done') return null;

  const steps: ReadonlyArray<{ code: string; label: string; detail: string; state: StepState }> = [
    {
      code: '01',
      label: '后端服务',
      detail: backendDone ? '已连接' : backendFailed ? '连接失败' : startingBackend || waitingForColdStart ? '正在启动后端…' : '检测服务中…',
      state: backendDone ? 'done' : backendFailed ? 'error' : 'loading',
    },
    {
      code: '02',
      label: '模型连接',
      detail: modelsReady ? '已就绪' : modelsError ? '读取异常' : '同步本地与 API 模型…',
      state: modelsDone ? (modelsError ? 'error' : 'done') : 'loading',
    },
    {
      code: '03',
      label: '项目档案',
      detail: projectsDone ? '已加载' : '读取工作区记录…',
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
      aria-label="正在准备 Noosphere 工作台"
      data-startup-curtain=""
      data-state={phase}
      className="ns-startup-curtain fixed inset-0 z-50 grid place-items-center p-6 text-text-1"
    >
      <div className="ns-card ns-dossier-frame grid w-full max-w-md gap-5 rounded-float border border-border-seam p-6 shadow-pop">
        <header className="flex items-center justify-between gap-3 border-b border-border-hairline pb-4">
          <div className="flex items-center gap-2.5">
            <StartupBrandMark />
            <div className="grid">
              <span className="text-view font-bold tracking-[-0.03em] text-text-1">
                Noosphere<span aria-hidden="true" className="ns-brand-dot">.</span>
              </span>
              <span className="font-mono text-meta tracking-[0.08em] text-text-3 uppercase">
                INITIALIZING WORKBENCH
              </span>
            </div>
          </div>
          <span className="ns-well rounded-control border border-border-hairline px-2 py-0.5 font-mono text-meta text-amber-ink">
            {String(progress).padStart(2, '0')}%
          </span>
        </header>

        <ol className="grid gap-2.5" aria-label="启动进度">
          {steps.map(step => (
            <li
              key={step.code}
              className="flex items-center justify-between gap-3 rounded-control border border-border-hairline bg-surface-shell/75 px-3 py-2 text-ui"
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span className="font-mono text-meta text-text-3">{step.code}</span>
                <span
                  aria-hidden="true"
                  className={
                    step.state === 'done'
                      ? 'size-2 shrink-0 rounded-pill bg-optics shadow-[0_0_8px_rgba(185,228,50,0.75)]'
                      : step.state === 'error'
                        ? 'size-2 shrink-0 rounded-pill bg-signal-light shadow-[0_0_8px_rgba(255,123,104,0.75)]'
                        : 'ns-beam-pulse size-2 shrink-0 rounded-pill bg-amber shadow-[0_0_8px_rgba(255,148,66,0.7)]'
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

        <div className="ns-well h-1.5 overflow-hidden rounded-pill border border-border-hairline">
          <div
            className="h-full rounded-pill transition-[width] duration-300 ease-(--motion-ease)"
            style={{
              width: `${Math.max(12, progress)}%`,
              background: progress >= 100
                ? 'linear-gradient(90deg, var(--accent-amber), var(--accent-optics))'
                : 'linear-gradient(90deg, var(--accent-amber-energy), var(--accent-amber))',
              boxShadow: '0 0 12px rgba(255, 148, 66, 0.55)',
            }}
          />
        </div>

        {canDismiss && (
          <footer className="grid gap-2.5 border-t border-border-hairline pt-3.5">
            {backendError && <p role="alert" className="text-label text-signal">{backendError}</p>}
            <div className="flex flex-wrap items-center justify-end gap-2">
              {backendFailed && (
                <Button type="button" size="sm" variant="outline" disabled={startingBackend} onClick={() => void restartBackend()}>
                  <RefreshCw aria-hidden="true" />{startingBackend ? '正在重启…' : '重试启动后端'}
                </Button>
              )}
              <Button type="button" size="sm" onClick={() => setPhase('revealing')}>
                直接进入<ArrowRight aria-hidden="true" />
              </Button>
            </div>
          </footer>
        )}
      </div>
    </div>
  );
}
