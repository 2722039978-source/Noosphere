import { tr } from '../../lib/language.ts';
import { useId } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { NOTEBOOK_ROUTES } from '@/app/notebook-routes';
import { useExperienceStore, type GraphicsMode } from '@/stores/experience-store';

export function ExperienceSettings() {
  const title = useId();
  const { graphics, update } = useExperienceStore();
  return <section aria-labelledby={title} className="grid gap-3 border-t border-border-soft py-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id={title} className="text-view font-semibold">{tr("项目档案墙")}</h2>
      <Button asChild type="button" variant="outline" size="sm"><Link to={NOTEBOOK_ROUTES.home}>{tr("查看项目")}</Link></Button>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <label htmlFor="graphics-mode" className="font-medium">{tr("三维画质")}</label>
        <p className="text-label text-text-3">{tr("自动模式根据帧间隔调节画质。关闭时显示静态档案墙。")}</p>
      </div>
      <select id="graphics-mode" className="min-h-8 rounded-control border border-border-strong bg-bg-input px-2 text-ui"
        value={graphics} onChange={event => update({ graphics: event.target.value as GraphicsMode })}>
        <option value="auto">{tr("自动")}</option>
        <option value="high">{tr("高画质")}</option>
        <option value="low">{tr("低画质")}</option>
        <option value="off">{tr("静态图")}</option>
      </select>
    </div>
  </section>;
}
