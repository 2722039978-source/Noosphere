import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-control text-ui font-medium transition-[background-color,border-color,color,box-shadow,transform] duration-(--motion-fast) ease-(--motion-ease) active:scale-[0.975] disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.5]",
  {
    variants: {
      variant: {
        default: "ns-key border border-transparent bg-primary text-primary-foreground font-semibold hover:bg-primary-hover hover:text-primary-foreground active:shadow-none",
        destructive: "ns-key border border-signal-edge bg-signal-fill text-signal-on hover:bg-signal-fill-hover active:shadow-none",
        outline: "ns-shell border border-border-seam text-text-1 hover:border-amber hover:bg-surface-card active:shadow-none",
        secondary: "ns-shell border border-border-hairline text-text-1 hover:border-border-active hover:bg-surface-card",
        ghost: "text-text-2 hover:bg-secondary hover:text-text-1 aria-pressed:bg-secondary aria-pressed:text-text-1",
        link: "text-amber-ink underline underline-offset-4 hover:text-text-1 hover:decoration-2",
      },
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3",
        sm: "h-8 px-3 has-[>svg]:px-2",
        lg: "h-11 px-6 has-[>svg]:px-4",
        icon: "size-9",
        "icon-sm": "size-8",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
);

const Button = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<"button"> & VariantProps<typeof buttonVariants> & { asChild?: boolean }>(function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}, ref) {
  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      ref={ref}
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
});

export { Button, buttonVariants };
