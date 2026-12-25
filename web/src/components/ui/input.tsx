import * as React from "react";
import { cn } from "@/lib/utils";

export function Input({
  className,
  ...props
}: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "glass-input flex h-10 w-full rounded-full px-4 py-1 text-[16px] text-[var(--color-foreground)] placeholder:text-[var(--color-muted-foreground)]/70 outline-none disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm",
        className,
      )}
      {...props}
    />
  );
}
