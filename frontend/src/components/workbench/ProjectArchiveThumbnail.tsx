import { useSyncExternalStore } from 'react';
import { archiveThumbnail, listenForArchiveThumbnails } from '@/features/home/archive-thumbnail';
import { useThemeStore } from '@/stores/theme-store';
import { cn } from '@/lib/utils';

export function ProjectArchiveThumbnail({ project, className }: { project: { id: string; path: string }; className?: string }) {
  const theme = useThemeStore(state => state.resolved);
  const image = useSyncExternalStore(listenForArchiveThumbnails, () => archiveThumbnail(project, theme));
  return <span aria-hidden="true" className={cn('ns-well grid h-7 w-11 shrink-0 place-items-center overflow-hidden rounded-control border border-border-seam', className)}>
    {image ? <img alt="" src={image} width={160} height={96} className="size-full object-cover" draggable={false} data-archive-thumbnail="rendered" /> :
      <svg viewBox="0 0 48 30" className="h-full w-full" fill="none" data-archive-thumbnail="fallback">
        <rect x="5.5" y="4.5" width="37" height="21" rx="4" fill="var(--surface-card)" stroke="var(--control-edge)" />
        <rect x="10" y="8" width="3" height="14" rx="1.5" fill="var(--accent-amber)" />
        <rect x="17.5" y="9.5" width="16" height="11" rx="1.5" fill="var(--surface-well)" stroke="var(--border-active)" />
        <path d="M21 13h9m-9 4h6" stroke="var(--text-2)" strokeLinecap="round" />
        <circle cx="38" cy="9" r="1" fill="var(--text-2)" />
        <circle cx="38" cy="21" r="1" fill="var(--text-2)" />
      </svg>}
  </span>;
}
