import * as React from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

type GlassSelectProps = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "size"> & {
  size?: "sm" | "default";
  wrapperClassName?: string;
};

export function GlassSelect({
  className,
  wrapperClassName,
  size = "default",
  children,
  ...props
}: GlassSelectProps) {
  return (
    <div
      className={cn(
        "relative inline-flex min-w-0 max-w-full items-center",
        size === "sm" ? "w-auto" : "w-full",
        wrapperClassName,
      )}
    >
      <select
        className={cn(
          "glass-input widget-no-drag min-w-0 w-full cursor-pointer appearance-none rounded-full text-[var(--color-foreground)] outline-none disabled:cursor-not-allowed disabled:opacity-50",
          size === "sm"
            ? "h-8 pl-3 pr-7 text-xs"
            : "h-10 pl-4 pr-9 text-[16px] sm:text-sm",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        aria-hidden
        className={cn(
          "pointer-events-none absolute text-[var(--color-muted-foreground)]",
          size === "sm" ? "right-2 h-3.5 w-3.5" : "right-3 h-4 w-4",
        )}
      />
    </div>
  );
}
