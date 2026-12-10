import type { ReactNode } from 'react';

export function ViewHeader({ title, description, actions, heading: Heading = 'h1' }: { heading?: 'h1' | 'h2'; title: string; description?: string; actions?: ReactNode }) {
  return <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border-soft px-4 py-4 sm:px-6">
    <div className="grid min-w-0 gap-1">
      <Heading className="text-view font-semibold">{title}</Heading>
      {description && <p className="text-ui text-text-3">{description}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </header>;
}
