import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { SPRING_PRESETS, useSpringValue } from "@/lib/glass-spring";
import { cn } from "@/lib/utils";

function hasHorizontalScrollAncestor(el: HTMLElement): boolean {
  let parent = el.parentElement;
  while (parent) {
    if (parent.scrollWidth > parent.clientWidth + 1) {
      const style = window.getComputedStyle(parent);
      if (style.overflowX === "auto" || style.overflowX === "scroll") {
        return true;
      }
    }
    parent = parent.parentElement;
  }
  return false;
}

export interface GlassTabOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

interface GlassTabsProps<T extends string> {
  options: ReadonlyArray<GlassTabOption<T>>;
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "md";
  fullWidth?: boolean;
  "aria-label"?: string;
  className?: string;
}

export function GlassTabs<T extends string>({
  options,
  value,
  onChange,
  size = "md",
  fullWidth = false,
  "aria-label": ariaLabel,
  className,
}: GlassTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<T, HTMLButtonElement>());
  const [targetRect, setTargetRect] = useState<{ left: number; width: number } | null>(
    null,
  );
  const [initialized, setInitialized] = useState(false);

  const optionsSignature = options.map((option) => option.value).join("|");

  const measure = useCallback(() => {
    const container = containerRef.current;
    const activeEl = itemRefs.current.get(value);
    if (!container || !activeEl) return;
    const nextLeft = activeEl.offsetLeft;
    const nextWidth = activeEl.offsetWidth;
    setTargetRect((prev) =>
      prev && prev.left === nextLeft && prev.width === nextWidth
        ? prev
        : { left: nextLeft, width: nextWidth },
    );
  }, [value]);

  useLayoutEffect(() => {
    measure();
    if (!initialized && itemRefs.current.get(value)) {
      const id = requestAnimationFrame(() => setInitialized(true));
      return () => cancelAnimationFrame(id);
    }
  }, [measure, value, optionsSignature, size, fullWidth, initialized]);

  useEffect(() => {
    const activeEl = itemRefs.current.get(value);
    if (!activeEl || typeof activeEl.scrollIntoView !== "function") return;
    if (!hasHorizontalScrollAncestor(activeEl)) return;
    activeEl.scrollIntoView({
      inline: "nearest",
      block: "nearest",
      behavior: initialized ? "smooth" : "auto",
    });
  }, [value, optionsSignature, initialized]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measure();
    });
    observer.observe(container);
    const activeEl = itemRefs.current.get(value);
    if (activeEl) observer.observe(activeEl);
    return () => observer.disconnect();
  }, [measure, value, optionsSignature]);

  const springLeft = useSpringValue(
    targetRect?.left ?? 0,
    SPRING_PRESETS.slide,
    !initialized,
  );
  const springWidth = useSpringValue(
    targetRect?.width ?? 0,
    SPRING_PRESETS.slide,
    !initialized,
  );

  return (
    <div
      ref={containerRef}
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        "widget-no-drag glass-pill relative inline-flex items-center rounded-full",
        size === "sm" ? "p-0.5" : "p-1",
        fullWidth && "flex w-full",
        className,
      )}
    >
      {targetRect && springWidth > 0 && (
        <span
          aria-hidden
          style={{
            width: springWidth,
            transform: `translateX(${springLeft}px)`,
            background: "var(--glass-lens-bg)",
            boxShadow: "var(--glass-lens-shadow)",
          }}
          className={cn(
            "pointer-events-none absolute left-0 rounded-full border border-[var(--glass-border-strong)] backdrop-blur-md",
            size === "sm" ? "inset-y-0.5" : "inset-y-1",
          )}
        />
      )}

      {options.map((option) => {
        const isActive = option.value === value;
        return (
          <button
            key={option.value}
            ref={(el) => {
              if (el) itemRefs.current.set(option.value, el);
              else itemRefs.current.delete(option.value);
            }}
            type="button"
            role="radio"
            aria-checked={isActive}
            disabled={option.disabled}
            onClick={() => {
              if (!option.disabled && option.value !== value) {
                onChange(option.value);
              }
            }}
            className={cn(
              "relative z-10 inline-flex cursor-pointer items-center justify-center rounded-full font-medium whitespace-nowrap transition-colors duration-[200ms] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)] disabled:cursor-not-allowed disabled:opacity-40",
              fullWidth && "flex-1",
              size === "sm"
                ? "h-7 gap-1.5 px-3 text-xs"
                : "h-8 gap-1.5 px-3.5 text-[13px]",
              isActive
                ? "text-[var(--color-foreground)]"
                : "text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]",
            )}
          >
            {option.icon}
            <span>{option.label}</span>
          </button>
        );
      })}
    </div>
  );
}
