import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { cn } from '@/lib/utils';

export function SidebarItem({ to, end, icon, children, accessory, onNavigate }: {
  to: string;
  end?: boolean;
  icon?: ReactNode;
  children: ReactNode;
  accessory?: ReactNode;
  onNavigate?: () => void;
}) {
  return <NavLink to={to} end={end} onClick={onNavigate} className={({ isActive }) => cn(
    'ns-navigation-link flex min-h-9 min-w-0 items-center gap-2.5 rounded-control border border-transparent px-3 py-1 text-ui text-text-2 transition-[background-color,border-color,color,transform] duration-(--motion-fast) ease-(--motion-ease) hover:bg-secondary hover:text-text-1 active:scale-[0.985] [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.5]',
    isActive && 'ns-lightguide ns-active-wash border-amber-edge/50 font-semibold text-text-1 [&_svg]:text-amber',
  )}>
    {icon}
    <span className="min-w-0 flex-1 truncate">{children}</span>
    {accessory}
  </NavLink>;
}
