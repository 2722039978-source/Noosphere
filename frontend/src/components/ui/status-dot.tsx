import { cn } from "@/lib/utils";

export type DotStatus = "ok" | "warn" | "err" | "idle";

const DOT_COLOR: Record<DotStatus, string> = {
  ok: "bg-ok-light",
  warn: "bg-amber",
  err: "bg-signal-light",
  idle: "bg-text-3",
};

/** 状态文字旁的颜色标记 */
export function StatusDot({
  status,
  className,
}: {
  status: DotStatus;
  /** @deprecated 状态点统一使用静态样式。 */
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-block size-2 shrink-0 rounded-dot",
        DOT_COLOR[status],
        className
      )}
      aria-hidden="true"
    />
  );
}
