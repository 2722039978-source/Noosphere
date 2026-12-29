import { tr } from '../../lib/language.ts';
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

/** 统一空状态 */
export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div className={cn("flex flex-col items-center justify-center gap-2 px-4 py-12 text-center", className)}>
      {icon && (
        <div className="flex size-8 items-center justify-center text-text-3 [&_svg]:size-4 [&_svg]:stroke-[1.5]">
          {icon}
        </div>
      )}
      <p className="text-answer font-medium text-text-1">{title}</p>
      {description && (
        <p className="max-w-sm text-ui text-text-3">{description}</p>
      )}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

interface LoadingStateProps {
  label?: string;
  className?: string;
}

/** 统一加载状态 */
export function LoadingState({ label = tr("正在加载…"), className }: LoadingStateProps) {
  return (
    <div className={cn("flex items-center justify-center px-4 py-12 text-ui text-text-3", className)} role="status">
      {label}
    </div>
  );
}
