import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { MoreHorizontal, type LucideIcon } from "lucide-react";
import { SPRING_PRESETS, useSpringValue } from "@/lib/glass-spring";
import { cn } from "@/lib/utils";

export interface GlassTabBarItem {
  id: string;
  label: string;
  icon: LucideIcon;
}

interface GlassTabBarProps {
  items: GlassTabBarItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  moreLabel?: string;
  className?: string;
}

const MAX_PRIMARY_TABS = 4;

export function GlassTabBar({
  items,
  activeId,
  onSelect,
  moreLabel = "More",
  className,
}: GlassTabBarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const barRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  const [targetRect, setTargetRect] = useState<{ left: number; width: number } | null>(
    null,
  );
  const [initialized, setInitialized] = useState(false);

  const hasOverflow = items.length > 5;
  const primaryItems = hasOverflow ? items.slice(0, MAX_PRIMARY_TABS) : items;
  const overflowItems = hasOverflow ? items.slice(MAX_PRIMARY_TABS) : [];
  const activeInOverflow = overflowItems.some((item) => item.id === activeId);
  const visualActiveKey = activeInOverflow ? "__more__" : (activeId ?? "");

  const measure = () => {
    const activeEl = itemRefs.current.get(visualActiveKey);
    if (!barRef.current || !activeEl) {
      setTargetRect(null);
      return;
    }
    setTargetRect({
      left: activeEl.offsetLeft,
      width: activeEl.offsetWidth,
    });
  };

  useLayoutEffect(() => {
    measure();
    if (!initialized && itemRefs.current.get(visualActiveKey)) {
      const id = requestAnimationFrame(() => setInitialized(true));
      return () => cancelAnimationFrame(id);
    }
  }, [visualActiveKey, primaryItems.length, hasOverflow]);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [visualActiveKey, primaryItems.length, hasOverflow]);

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

  if (items.length === 0) return null;

  return (
    <div
      className={cn(
        "pointer-events-none fixed inset-x-0 bottom-0 z-[120] flex flex-col items-center px-3",
        className,
      )}
      style={{
        paddingBottom: "max(10px, env(safe-area-inset-bottom))",
      }}
    >
      {moreOpen && overflowItems.length > 0 && (
        <>
          <div
            className="pointer-events-auto fixed inset-0 z-[-1]"
            onClick={() => setMoreOpen(false)}
          />
          <div className="glass-popover pointer-events-auto mb-2.5 grid w-full max-w-[360px] grid-cols-2 gap-1.5 p-2">
            {overflowItems.map((item) => {
              const Icon = item.icon;
              const isActive = item.id === activeId;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelect(item.id);
                    setMoreOpen(false);
                  }}
                  className={cn(
                    "flex min-h-[44px] items-center gap-2 rounded-xl px-3 text-left text-[13px] font-medium transition-colors",
                    isActive
                      ? "bg-[#0088ff]/15 text-[#0088ff] dark:bg-[#0091ff]/20 dark:text-[#8bbfff]"
                      : "text-[var(--color-foreground)] hover:bg-[var(--glass-pill-bg)]",
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </>
      )}

      <nav
        ref={barRef}
        aria-label="Workspace navigation"
        className="glass-tab-bar pointer-events-auto relative flex w-full max-w-[440px] items-center p-1"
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
            className="pointer-events-none absolute inset-y-1 left-0 rounded-full border border-[var(--glass-border-strong)] backdrop-blur-md"
          />
        )}

        {primaryItems.map((item) => {
          const Icon = item.icon;
          const isActive = item.id === activeId;
          return (
            <button
              key={item.id}
              ref={(el) => {
                if (el) itemRefs.current.set(item.id, el);
                else itemRefs.current.delete(item.id);
              }}
              type="button"
              aria-current={isActive ? "page" : undefined}
              onClick={() => {
                onSelect(item.id);
                setMoreOpen(false);
              }}
              className={cn(
                "relative z-10 flex min-h-[46px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-1 transition-colors duration-[200ms] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]",
                isActive
                  ? "text-[#0088ff] dark:text-[#8bbfff]"
                  : "text-[var(--color-muted-foreground)]",
              )}
            >
              <Icon className="h-[18px] w-[18px] shrink-0" />
              <span className="max-w-full truncate text-[10px] font-medium leading-tight">
                {item.label}
              </span>
            </button>
          );
        })}

        {hasOverflow && (
          <button
            ref={(el) => {
              if (el) itemRefs.current.set("__more__", el);
              else itemRefs.current.delete("__more__");
            }}
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
            className={cn(
              "relative z-10 flex min-h-[46px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-full px-1 transition-colors duration-[200ms] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-ring)]",
              activeInOverflow || moreOpen
                ? "text-[#0088ff] dark:text-[#8bbfff]"
                : "text-[var(--color-muted-foreground)]",
            )}
          >
            <MoreHorizontal className="h-[18px] w-[18px] shrink-0" />
            <span className="max-w-full truncate text-[10px] font-medium leading-tight">
              {moreLabel}
            </span>
          </button>
        )}
      </nav>
    </div>
  );
}
