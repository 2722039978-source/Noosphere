import { tr } from '../../lib/language.ts';
import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import { cn } from "@/lib/utils";

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    data-slot="dialog-overlay"
    className={cn(
      "fixed inset-0 z-50 bg-dialog-overlay",
      className
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

function composing(event: KeyboardEvent) {
  return event.isComposing || event.keyCode === 229;
}

function DialogDismissButton({ onEscapeKeyDown }: Pick<React.ComponentProps<typeof DialogPrimitive.Content>, 'onEscapeKeyDown'>) {
  const close = React.useRef<HTMLButtonElement>(null);
  React.useLayoutEffect(() => {
    const button = close.current;
    const dialog = button?.closest('[data-slot="dialog-content"]');
    if (!button || !dialog) return;
    const doc = button.ownerDocument;
    // Radix updates its document listener in a passive effect. When panels
    // overlap it can still belong to the previous layer. Resolve nested
    // dialogs before document capture and leave single dialogs to Radix.
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.repeat || composing(event)) return;
      const layers = doc.querySelectorAll('[data-slot="dialog-content"], [data-slot="dropdown-menu-content"], [data-slot="select-content"]');
      if (event.eventPhase === Event.CAPTURING_PHASE && layers.length === 1) return;
      if (layers[layers.length - 1] !== dialog || dialog.getAttribute('data-state') !== 'open') return;
      onEscapeKeyDown?.(event);
      if (event.defaultPrevented) return;
      event.preventDefault();
      button.click();
    };
    // Immediately after the top portal detaches the parent may have no
    // listener yet. Bubble only if no layer already consumed the key.
    doc.defaultView?.addEventListener('keydown', handleEscape, true);
    doc.defaultView?.addEventListener('keydown', handleEscape);
    return () => {
      doc.defaultView?.removeEventListener('keydown', handleEscape, true);
      doc.defaultView?.removeEventListener('keydown', handleEscape);
    };
  }, [onEscapeKeyDown]);
  return <DialogPrimitive.Close ref={close} className="absolute top-2 right-2 inline-flex size-8 items-center justify-center rounded-control text-text-2 hover:bg-secondary hover:text-text-1">
    <X aria-hidden="true" className="size-4" strokeWidth={1.5} />
    <span className="sr-only">{tr("关闭")}</span>
  </DialogPrimitive.Close>;
}

function DialogContent({
  className,
  children,
  container,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onEscapeKeyDown,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  container?: React.ComponentProps<typeof DialogPrimitive.Portal>["container"];
}) {
  const previous = React.useRef<HTMLElement | null>(null);
  return (
    <DialogPortal container={container}>
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        onEscapeKeyDown={event => {
          if (event.defaultPrevented) return;
          if (composing(event)) { event.preventDefault(); return; }
          onEscapeKeyDown?.(event);
        }}
        onOpenAutoFocus={event => {
          previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
          onOpenAutoFocus?.(event);
        }}
        onCloseAutoFocus={event => {
          // A route change or a rapid reopen may already own focus.
          const active = document.activeElement;
          if (active && active !== document.body && active.isConnected && active.closest('[role="dialog"][data-state="open"]')) {
            event.preventDefault();
            return;
          }
          onCloseAutoFocus?.(event);
          if (event.defaultPrevented || (active && active !== document.body)) return;
          const target = previous.current;
          if (target?.isConnected && target !== document.body && !target.matches(':disabled')) {
            event.preventDefault();
            target.focus({ preventScroll: true });
          } else if (target && !target.isConnected) {
            event.preventDefault();
            document.getElementById('workspace-main')?.focus({ preventScroll: true });
          }
        }}
        className={cn(
          "ns-frosted fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-auto rounded-float border border-border-seam p-6 text-text-1 shadow-pop",
          className
        )}
        {...props}
      >
        {children}
        <DialogDismissButton onEscapeKeyDown={onEscapeKeyDown} />
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 pr-8", className)}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    />
  );
}

const DialogTitle = React.forwardRef<React.ElementRef<typeof DialogPrimitive.Title>, React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>>(
  function DialogTitle({ className, ...props }, ref) {
    return (
      <DialogPrimitive.Title
        ref={ref}
        data-slot="dialog-title"
        className={cn("text-view font-semibold", className)}
        {...props}
      />
    );
  });

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-ui text-text-2", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
