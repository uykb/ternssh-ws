import { cn } from "@/lib/utils";

export function Badge({
  className,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn(
        "glass-pill inline-flex shrink-0 items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium tabular-nums text-[var(--color-foreground)]",
        className,
      )}
      {...props}
    />
  );
}
