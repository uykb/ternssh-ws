import * as React from "react";
import { cn } from "@/lib/utils";

export function Textarea({
  className,
  ...props
}: React.TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        "glass-input flex min-h-[120px] w-full resize-y rounded-2xl px-4 py-2.5 text-[16px] text-[var(--color-foreground)] placeholder:text-[var(--color-muted-foreground)]/70 outline-none disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm",
        className,
      )}
      {...props}
    />
  );
}
