import { tr, localizeLabels } from '../../lib/language.ts';
import type { Release } from '@/lib/model-engineering-types';
import { releaseStateLabel, STAGES } from './presentation';

type Stage = typeof STAGES[number];

const stageDetails: Record<Stage, string> = localizeLabels({
  DRAFT: '准备发布与离线证据',
  OFFLINE_EVAL: '核对已保存的评测',
  SHADOW: '记录候选演练输出',
  CANARY_5: '模拟分配 5%',
  CANARY_25: '模拟分配 25%',
  CANARY_50: '模拟分配 50%',
  PROMOTED: '模拟分配 100%',
});

export function StageTimeline({ release }: { release: Release }) {
  const position = (release.state === 'PAUSED' ? release.paused_from : release.state) as Stage;
  const index = STAGES.indexOf(position);
  return <div className="grid gap-2">
    <ol aria-label={tr("模拟灰度阶段")} className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
      {STAGES.map((state, stageIndex) => (
        <li key={state} aria-current={release.state === state ? 'step' : undefined} data-done={index >= stageIndex}
          className="grid min-w-0 gap-1 border-l border-border-soft pl-2 text-meta text-text-3 data-[done=true]:border-border-strong aria-[current=step]:bg-secondary">
          <strong className="text-label font-medium text-text-1">{releaseStateLabel(state)}</strong>
          <span>{stageDetails[state]}</span>
        </li>
      ))}
    </ol>
    {!STAGES.includes(release.state as Stage) && <p className="text-label text-text-2">
      {releaseStateLabel(release.state)}
      {release.paused_from && (" " + tr("· 暂停前") + " ") + releaseStateLabel(release.paused_from)}
      {release.state === 'ROLLED_BACK' && (" " + tr("· 已恢复稳定版本，审计记录可查看。"))}
    </p>}
  </div>;
}
