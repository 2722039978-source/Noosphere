import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-control border px-2 py-1 text-meta font-medium [&>svg]:pointer-events-none [&>svg]:size-4 [&>svg]:stroke-[1.5]",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        destructive: "border-transparent bg-signal-fill text-signal-on",
        outline: "text-foreground border-border",
        ok: "border-border-soft text-ok",
        warn: "border-border-soft text-warn",
        err: "border-transparent bg-signal-tint text-signal-tint-ink",
        info: "border-transparent bg-secondary text-text-2",
        pending: "border-transparent bg-signal-tint text-signal-tint-ink",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
);

function Badge({
  className,
  variant,
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot : "span";
  return (
    <Comp
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
