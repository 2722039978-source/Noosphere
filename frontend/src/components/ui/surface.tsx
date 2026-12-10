import * as React from "react";

import { cn } from "@/lib/utils";

function Surface({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="surface"
      className={cn("ns-surface rounded-panel border border-border-soft bg-bg-panel", className)}
      {...props}
    />
  );
}

export { Surface };
