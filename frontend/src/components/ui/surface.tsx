import * as React from "react";

import { cn } from "@/lib/utils";

function Surface({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="surface"
      className={cn("ns-surface ns-shell rounded-card border border-border-seam", className)}
      {...props}
    />
  );
}

export { Surface };
