import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "@/lib/utils";

interface GlassSliderProps {
  id?: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
  "aria-label"?: string;
  className?: string;
}

function clampAndStep(raw: number, min: number, max: number, step: number): number {
  const clamped = Math.min(max, Math.max(min, raw));
  const stepped = Math.round((clamped - min) / step) * step + min;
  return Number(Math.min(max, Math.max(min, stepped)).toFixed(6));
}

export function GlassSlider({
  id,
  min,
  max,
  step = 1,
  value,
  onChange,
  disabled = false,
  "aria-label": ariaLabel,
  className,
}: GlassSliderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);

  const range = max - min;
  const ratio = range > 0 ? Math.min(1, Math.max(0, (value - min) / range)) : 0;

  const updateFromClientX = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const nextRatio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const nextValue = clampAndStep(min + nextRatio * range, min, max, step);
    if (nextValue !== value) onChange(nextValue);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
    updateFromClientX(event.clientX);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging || disabled) return;
    event.stopPropagation();
    updateFromClientX(event.clientX);
  };

  const handlePointerUp = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    event.stopPropagation();
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") {
      event.preventDefault();
      onChange(clampAndStep(value + step, min, max, step));
    } else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
      event.preventDefault();
      onChange(clampAndStep(value - step, min, max, step));
    } else if (event.key === "Home") {
      event.preventDefault();
      onChange(min);
    } else if (event.key === "End") {
      event.preventDefault();
      onChange(max);
    }
  };

  return (
    <div
      id={id}
      ref={trackRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-disabled={disabled || undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onKeyDown={handleKeyDown}
      className={cn(
        "widget-no-drag relative flex h-8 w-full touch-none cursor-pointer items-center outline-none select-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] focus-visible:ring-offset-1 focus-visible:ring-offset-transparent rounded-full",
        disabled && "cursor-not-allowed opacity-45",
        className,
      )}
    >
      {/* Track */}
      <div className="relative h-2.5 w-full overflow-hidden rounded-full border border-[var(--glass-border)] bg-[var(--color-secondary)] shadow-[inset_0_1px_2px_rgb(0_0_0/0.1)]">
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-[#3291FF]"
          style={{ width: `${ratio * 100}%` }}
        />
      </div>

      {/* Liquid glass lens thumb */}
      <div
        aria-hidden
        style={{
          left: `clamp(16px, ${ratio * 100}%, calc(100% - 16px))`,
          transform: `translate(-50%, -50%) scale(${dragging ? 1.15 : 1})`,
        }}
        className={cn(
          "pointer-events-none absolute top-1/2 h-6 w-9 rounded-full border transition-[transform,box-shadow,background-color] duration-[200ms] ease-[cubic-bezier(0.2,0.8,0.2,1)]",
          dragging
            ? "border-white/80 bg-white/40 shadow-[0_6px_18px_rgb(0_0_0/0.22),inset_0_1px_2px_rgb(255_255_255/0.95)] backdrop-blur-[3px] dark:border-white/60 dark:bg-white/25"
            : "border-white/75 bg-white/92 shadow-[0_2px_8px_rgb(0_0_0/0.18),inset_0_1px_1px_rgb(255_255_255/1)] backdrop-blur-sm dark:border-white/45 dark:bg-white/88",
        )}
      />
    </div>
  );
}
