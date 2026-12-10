import type { ReactNode } from 'react';

export function EmptyState({ title, description, action }: { title: string; description?: string; action?: ReactNode }) {
  return <section className="grid justify-items-start gap-2 px-4 py-8 text-left sm:px-0">
    <h2 className="text-view font-semibold">{title}</h2>
    {description && <p className="text-ui text-text-3">{description}</p>}
    {action}
  </section>;
}
