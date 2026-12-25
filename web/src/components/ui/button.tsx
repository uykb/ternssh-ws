import * as React from "react";
import { cn } from "@/lib/utils";

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "default" | "secondary" | "ghost" | "destructive";
  size?: "default" | "sm" | "lg" | "icon" | "icon-sm";
};

export function Button({
  className,
  variant = "default",
  size = "default",
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(
        "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full font-medium whitespace-nowrap select-none outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-transparent",
        "transition-[transform,background-color,box-shadow,border-color,opacity] duration-[220ms] ease-[cubic-bezier(0.2,0.8,0.2,1)]",
        "hover:scale-[1.03] active:scale-[0.96] disabled:pointer-events-none disabled:opacity-45 disabled:hover:scale-100 disabled:active:scale-100",
        variant === "default" &&
          "border border-white/25 bg-[var(--color-primary)] text-[var(--color-primary-foreground)] shadow-[inset_0_1px_1px_rgb(255_255_255/0.35),0_2px_10px_color-mix(in_srgb,var(--color-primary)_32%,transparent)] hover:brightness-105",
        variant === "secondary" &&
          "glass-pill text-[var(--color-secondary-foreground)] hover:bg-[var(--glass-pill-hover-bg)]",
        variant === "ghost" &&
          "border border-transparent text-[var(--color-foreground)] hover:bg-[var(--glass-pill-bg)]",
        variant === "destructive" &&
          "border border-white/20 bg-[var(--color-destructive)] text-[var(--color-destructive-foreground)] shadow-[inset_0_1px_1px_rgb(255_255_255/0.28),0_2px_10px_color-mix(in_srgb,var(--color-destructive)_28%,transparent)] hover:brightness-105",
        size === "default" && "h-10 gap-2 px-5 text-sm",
        size === "sm" && "h-8 gap-1.5 px-3 text-[13px]",
        size === "lg" && "h-12 gap-2 px-6 text-[15px]",
        size === "icon" && "h-9 w-9 p-0",
        size === "icon-sm" && "h-8 w-8 p-0",
        className,
      )}
      {...props}
    />
  );
}
