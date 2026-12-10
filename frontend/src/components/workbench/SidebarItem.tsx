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
    'flex min-h-8 min-w-0 items-center gap-2 rounded-control px-2 py-1 text-ui text-text-2 hover:bg-secondary hover:text-text-1 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.5]',
    isActive && 'bg-secondary font-medium text-text-1',
  )}>
    {icon}
    <span className="min-w-0 flex-1 truncate">{children}</span>
    {accessory}
  </NavLink>;
}
