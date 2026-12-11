import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-control border px-2 py-0.5 text-meta font-medium [&>svg]:pointer-events-none [&>svg]:size-3 [&>svg]:stroke-[1.5]",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground font-semibold",
        secondary: "border-border-hairline bg-secondary text-text-2",
        destructive: "border-transparent bg-signal-fill text-signal-on",
        outline: "border-border-seam bg-surface-well/60 text-text-2",
        ok: "rounded-pill border-optics-edge bg-optics-tint text-optics-ink",
        warn: "rounded-pill border-amber-edge bg-amber-tint text-amber-ink",
        err: "rounded-pill border-signal-edge bg-signal-tint text-signal-tint-ink",
        info: "border-optics-edge bg-optics-tint text-optics-ink",
        pending: "rounded-pill border-signal-edge bg-signal-tint text-signal-tint-ink",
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
