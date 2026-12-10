import type { ReactNode } from 'react';
import { ViewHeader } from './ViewHeader';

export function ModelSpacePage({ title, description, actions, children }: {
  title: string;
  description?: string;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return <div className="min-h-0 flex-1 overflow-y-auto">
    <ViewHeader title={title} description={description} actions={actions} />
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-5 sm:px-6 sm:py-6">
      {children}
    </div>
  </div>;
}
