import { useState } from "react";
import { SPRING_PRESETS, useSpringValue } from "@/lib/glass-spring";
import { cn } from "@/lib/utils";

interface GlassSwitchProps {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  size?: "sm" | "md";
  "aria-label"?: string;
  className?: string;
}

export function GlassSwitch({
  id,
  checked,
  onChange,
  disabled = false,
  size = "md",
  "aria-label": ariaLabel,
  className,
}: GlassSwitchProps) {
  const [pressed, setPressed] = useState(false);

  const trackWidth = size === "sm" ? 40 : 50;
  const trackHeight = size === "sm" ? 22 : 28;
  const thumbWidth = size === "sm" ? 22 : 28;
  const thumbHeight = size === "sm" ? 18 : 24;
  const pad = 2;
  const maxTravel = trackWidth - thumbWidth - pad * 2;

  const progress = useSpringValue(checked ? 1 : 0, SPRING_PRESETS.switchThumb);
  const translateX = pad + Math.max(0, Math.min(1, progress)) * maxTravel;

  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => {
        if (!disabled) onChange(!checked);
      }}
      onPointerDown={() => {
        if (!disabled) setPressed(true);
      }}
      onPointerUp={() => setPressed(false)}
      onPointerLeave={() => setPressed(false)}
      onPointerCancel={() => setPressed(false)}
      style={{ width: trackWidth, height: trackHeight }}
      className={cn(
        "widget-no-drag relative inline-flex shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-[260ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-transparent disabled:cursor-not-allowed disabled:opacity-45",
        checked
          ? "border-[#3291FF]/40 bg-[#3291FF] shadow-[inset_0_1px_2px_rgb(0_0_0/0.14)]"
          : "border-[var(--glass-border)] bg-[var(--color-secondary)] shadow-[inset_0_1px_2px_rgb(0_0_0/0.12)]",
        className,
      )}
    >
      <span
        aria-hidden
        style={{
          width: thumbWidth,
          height: thumbHeight,
          transform: `translateX(${translateX}px) scaleX(${pressed ? 1.14 : 1}) scaleY(${pressed ? 1.06 : 1})`,
          transformOrigin: checked ? "right center" : "left center",
        }}
        className={cn(
          "pointer-events-none absolute top-1/2 left-0 -translate-y-1/2 rounded-full border border-white/70 bg-white/95 shadow-[0_2px_6px_rgb(0_0_0/0.18),inset_0_1px_1px_rgb(255_255_255/1)] backdrop-blur-sm transition-transform duration-[140ms] ease-[cubic-bezier(0.2,0.8,0.2,1)] dark:border-white/50",
        )}
      />
    </button>
  );
}
