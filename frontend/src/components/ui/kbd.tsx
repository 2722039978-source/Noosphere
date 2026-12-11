import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export function Kbd({ className, ...props }: ComponentProps<'kbd'>) {
  return <kbd
    data-slot="kbd"
    className={cn('inline-flex min-h-5 min-w-5 items-center justify-center whitespace-nowrap rounded-control border border-border-seam bg-surface-card px-1.5 font-mono text-meta text-text-2 shadow-[0_1px_0_var(--border-active)]', className)}
    {...props}
  />;
}
