import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

export function SidebarItem({ to, end, icon, children, accessory, onNavigate, iconOnly, description }: {
  to: string;
  end?: boolean;
  icon?: ReactNode;
  children: string;
  accessory?: ReactNode;
  onNavigate?: () => void;
  iconOnly?: boolean;
  description?: string;
}) {
  const link = <NavLink to={to} end={end} onClick={onNavigate} aria-label={iconOnly ? children : undefined}
    aria-description={description} className={cn(
    'ns-navigation-link flex min-h-9 min-w-0 items-center gap-2.5 rounded-control border border-transparent px-3 py-1 text-ui text-text-2 transition-[background-color,border-color,color,transform] duration-(--motion-fast) ease-(--motion-ease) hover:bg-secondary hover:text-text-1 active:scale-[0.985] [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.5]',
    'aria-[current=page]:ns-lightguide aria-[current=page]:font-semibold aria-[current=page]:[&_svg]:text-amber',
    iconOnly && 'relative size-10 shrink-0 justify-center gap-0 p-0',
  )}>
    {icon}
    {!iconOnly && <span className={cn('min-w-0 flex-1', icon || accessory ? 'truncate' : 'wrap-anywhere leading-snug')}>{children}</span>}
    {accessory}
  </NavLink>;
  if (!iconOnly) return link;
  return <Tooltip delayDuration={160}>
    <TooltipTrigger asChild>{link}</TooltipTrigger>
    <TooltipContent side="right" className="px-2.5 py-1.5">
      {children}{description && ' · ' + description}
    </TooltipContent>
  </Tooltip>;
}
