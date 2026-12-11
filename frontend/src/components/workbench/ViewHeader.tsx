import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function ViewHeader({ title, description, actions, heading: Heading = 'h1', className }: { heading?: 'h1' | 'h2'; title: string; description?: string; actions?: ReactNode; className?: string }) {
  return <header className={cn('relative flex flex-wrap items-start justify-between gap-4 border-b border-border-seam px-4 py-4 sm:px-6', className)}>
    <div className="grid min-w-0 gap-1">
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="h-4 w-1 rounded-pill bg-amber shadow-[0_0_8px_rgba(255,148,66,0.55)]" />
        <Heading className="text-view font-bold tracking-[-0.03em] text-text-1">
          {title}<span aria-hidden="true" className="ns-brand-dot">.</span>
        </Heading>
      </div>
      {description && <p className="pl-3 text-ui text-text-2">{description}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    <span aria-hidden="true" className="ns-rule-enter pointer-events-none absolute right-0 -bottom-px left-0 h-px bg-gradient-to-r from-amber/45 via-border-seam to-transparent" />
  </header>;
}
