import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function Composer({ className, children, ...props }: ComponentProps<'div'>) {
  return <div className="shrink-0 pb-3 sm:pb-4" data-workbench-composer>
    <div
      {...props}
      className={cn('ns-frosted ns-composer-dock mx-auto grid w-[calc(100%-2*clamp(12px,4%,32px))] max-w-[760px] gap-2 rounded-float border border-border-active p-2 shadow-dock sm:px-3', className)}
    >
      {children}
    </div>
  </div>;
}

export interface ComposerOption {
  key: string;
  label: string;
  detail?: string;
  mono?: boolean;
  disabled?: boolean;
}

export function composerOptionId(menuId: string, index: number) {
  return menuId + '-' + index;
}

export function ComposerMenu({ id, label, options, activeIndex, onChoose, status }: {
  id: string;
  label: string;
  options: readonly ComposerOption[];
  activeIndex: number;
  onChoose: (index: number) => void;
  status?: ReactNode;
}) {
  return <div className="absolute inset-x-0 bottom-full z-10 mb-2 rounded-panel border border-border-soft bg-popover p-1 shadow-pop">
    <div id={id} role="listbox" aria-label={label} tabIndex={-1} className="max-h-52 overflow-y-auto">
      {options.map((option, index) => <div
        key={option.key}
        id={composerOptionId(id, index)}
        role="option"
        aria-selected={index === activeIndex}
        aria-disabled={option.disabled || undefined}
        className={cn(
          'flex flex-col gap-1 rounded-control px-2 py-2 text-ui text-text-1',
          !option.disabled && 'cursor-pointer hover:bg-secondary',
          index === activeIndex && 'bg-secondary font-medium',
          option.disabled && 'text-text-3',
        )}
        onPointerDown={event => { if (event.pointerType === 'mouse') event.preventDefault(); }}
        onClick={() => { if (!option.disabled) onChoose(index); }}
      >
        <span className={cn('truncate', option.mono && !option.detail && 'font-mono')}>{option.label}</span>
        {option.detail && <span className={cn('truncate text-meta text-text-3', option.mono && 'font-mono')}>{option.detail}</span>}
      </div>)}
    </div>
    {status && <p role="status" className="px-2 py-2 text-label text-text-3">{status}</p>}
  </div>;
}
