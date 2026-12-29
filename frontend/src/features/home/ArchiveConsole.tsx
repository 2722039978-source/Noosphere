import { tr, localizeLabels } from '../../lib/language.ts';
import { ArrowUpRight, ChevronLeft, ChevronRight, Focus, Gauge, Infinity as Loop, Waves, Minus, Plus, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { Workspace } from '@/lib/api';
import { useExperienceStore, type GraphicsMode } from '@/stores/experience-store';
import { ARCHIVE_ZOOM, type ArchiveLayout, type ProjectArchiveCard } from './scene/project-archive';

const graphicsOptions: ReadonlyArray<{ mode: GraphicsMode; label: string }> = localizeLabels([
  { mode: 'auto', label: '自动' }, { mode: 'high', label: '高画质' },
  { mode: 'low', label: '低画质' }, { mode: 'off', label: '静态图' },
]);

function StageControls({ autoLow }: { autoLow: boolean }) {
  const graphics = useExperienceStore(state => state.graphics);
  const updateExperience = useExperienceStore(state => state.update);
  const label = graphicsOptions.find(option => option.mode === graphics)?.label;
  return <div role="group" className="ns-stage-controls" aria-label={tr("档案舞台操作")}>
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" aria-label={tr("档案画质：") + label}>
          <Gauge aria-hidden="true" />{graphics === 'auto' && autoLow ? tr("自动 · 低") : label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top">
        {graphicsOptions.map(({ mode, label }) => <DropdownMenuCheckboxItem key={mode} checked={graphics === mode}
          onSelect={() => updateExperience({ graphics: mode })}>{label}</DropdownMenuCheckboxItem>)}
      </DropdownMenuContent>
    </DropdownMenu>
  </div>;
}

const layouts = localizeLabels([
  { value: 'wave', icon: Waves, label: '波浪' },
  { value: 'mobius', icon: Loop, label: '莫比乌斯环' },
] as const);

function LayoutPicker({ layout, disabled, onLayout }: {
  layout: ArchiveLayout;
  disabled: boolean;
  onLayout: (layout: ArchiveLayout) => void;
}) {
  return <div className="ns-layout-picker" role="group" aria-label={tr("档案排列")}>
    {layouts.map(({ value, icon: Icon, label }) => (
      <Button key={value} type="button" variant="ghost" size="sm" disabled={disabled}
        aria-pressed={layout === value} onClick={() => onLayout(value)}>
        <Icon aria-hidden="true" />{label}
      </Button>
    ))}
  </div>;
}

function count(value?: number) {
  return value == null ? '—' : String(value).padStart(2, '0');
}

export function ArchiveConsole({ layout, onLayout, projects, index, card, state, preparing, autoLow, inspecting, disabled, zoomIndex,
  onSelect, onOpen, onToggleInspect, onZoom, onReset }: {
  layout: ArchiveLayout;
  onLayout: (layout: ArchiveLayout) => void;
  projects: readonly Workspace[];
  index: number;
  card?: ProjectArchiveCard;
  state: 'ready' | 'pending' | 'fallback';
  autoLow: boolean;
  preparing: boolean;
  inspecting: boolean;
  disabled: boolean;
  zoomIndex: number;
  onSelect: (id: string) => void;
  onOpen: (id: string) => void;
  onToggleInspect: () => void;
  onZoom: (delta: number) => void;
  onReset: () => void;
}) {
  const selected = projects[index];
  const step = (delta: number) => {
    const next = projects[(index + delta + projects.length) % projects.length];
    if (next) onSelect(next.id);
  };
  const metrics = [
    [tr("对话"), count(card?.threadCount)], [tr("任务"), count(card?.taskCount)], [tr("记忆"), count(card?.memoryCount)],
  ];
  return <div role="group" aria-label={tr("档案控制台")} className="ns-archive-console">
    <div className="ns-archive-heading">
      {selected ? <>
        <div className="min-w-0">
          <button type="button" className="ns-archive-name group" disabled={disabled}
            title={(tr("进入工作区 ·") + " ") + selected.name} onClick={() => onOpen(selected.id)}>
            <span key={selected.id} className="truncate ns-name-arrive">{selected.name}</span><ArrowUpRight aria-hidden="true" />
          </button>
          <p key={selected.id} className="truncate font-mono ns-path-arrive" title={selected.project_path}>{selected.project_path}</p>
        </div>
        <div className="ns-archive-steps">
          <Button type="button" variant="ghost" size="icon" disabled={disabled || projects.length < 2}
            aria-label={tr("上一个项目")} onClick={() => step(-1)}><ChevronLeft aria-hidden="true" /></Button>
          <span aria-live="polite" aria-atomic="true"><b>{count(index + 1)}</b> / {count(projects.length)}</span>
          <Button type="button" variant="ghost" size="icon" disabled={disabled || projects.length < 2}
            aria-label={tr("下一个项目")} onClick={() => step(1)}><ChevronRight aria-hidden="true" /></Button>
          <i aria-hidden="true" style={{ width: ((index + 1) / projects.length * 100) + '%' }} />
        </div>
      </> : <div className="ns-archive-name" aria-hidden="true">Noosphere<span className="ns-brand-dot">.</span></div>}
    </div>
    <div aria-hidden="true" className="ns-archive-plot"><i /><i /><i /><i /></div>
    <div className="ns-archive-rail">
      {selected && <dl>
        {metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>}
      <div className="ns-archive-view">
        {!inspecting && <LayoutPicker layout={layout} onLayout={onLayout} disabled={disabled} />}
        {state === 'ready' && <>
          {inspecting && <div className="ns-archive-zoom">
            <Button variant="ghost" size="icon-sm" disabled={disabled || !zoomIndex} aria-label={tr("缩小")} aria-keyshortcuts="-" onClick={() => onZoom(-1)}>
              <Minus aria-hidden="true" />
            </Button>
            <Button variant="ghost" size="sm" disabled={disabled} aria-label={tr("复位视角")} aria-keyshortcuts="0" title={tr("复位视角 (0)")} onClick={onReset}>
              <RotateCcw aria-hidden="true" />{Math.round(ARCHIVE_ZOOM[zoomIndex] * 100)}%
            </Button>
            <Button variant="ghost" size="icon-sm" disabled={disabled || zoomIndex === ARCHIVE_ZOOM.length - 1}
              aria-label={tr("放大")} aria-keyshortcuts="+" onClick={() => onZoom(1)}><Plus aria-hidden="true" /></Button>
          </div>}
          <Button type="button" variant="outline" className="ns-inspect-button" disabled={disabled}
            aria-pressed={inspecting} onClick={onToggleInspect}>
            {inspecting ? <X aria-hidden="true" /> : <Focus aria-hidden="true" />}
            {inspecting ? tr("收回") : selected ? tr("检视") : tr("检视样片")}
          </Button>
        </>}
        {state === 'pending' && <span className="ns-stage-loading" role="status">
          <i aria-hidden="true" />{preparing ? tr("准备材质") : tr("加载模型")}
        </span>}
        {state === 'fallback' && <span className="text-label text-text-2">{tr("静态预览")}</span>}
      </div>
      <StageControls autoLow={autoLow} />
    </div>
    {state === 'ready' && (inspecting || selected) && <span className="ns-archive-hint">
      {inspecting ? tr("拖动旋转 · 滚轮缩放") + (zoomIndex ? (" " + tr("· Shift + 拖动平移")) : '') + (" " + tr("· Esc 收回")) : tr("↑↓ 切换  ·  Enter 打开")}
    </span>}
  </div>;
}
