import * as React from "react";

import { cn } from "@/lib/utils";

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(function Input(
  { className, type, ...props },
  ref
) {
  return (
    <input
      ref={ref}
      type={type}
      data-slot="input"
      className={cn(
        "ns-well flex h-9 w-full min-w-0 rounded-control border border-control-edge px-3 py-1 text-ui text-text-1 placeholder:text-text-3 placeholder:opacity-100 focus:border-amber file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-ui file:font-medium file:text-text-1 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-signal",
        className
      )}
      {...props}
    />
  );
});

export { Input };
