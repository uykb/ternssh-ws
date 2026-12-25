import { useEffect, useRef, useState, type ReactNode } from "react";
import { GlassTabBar } from "@/components/ui/glass-tab-bar";
import { useT } from "@/i18n";
import type { Dashboard } from "@/lib/api";
import { widgetIcon, widgetTitleKey } from "./widget-catalog";

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    (el instanceof HTMLElement && el.isContentEditable)
  );
}

interface MobileDashboardProps {
  widgets: Dashboard["widgets"];
  activeWidgetId: string | null;
  onSelectWidget: (widgetId: string) => void;
  renderHandleActions?: (widget: Dashboard["widgets"][number]) => ReactNode;
  renderItem: (widget: Dashboard["widgets"][number]) => ReactNode;
}

/**
 * Mobile single-widget workspace with floating LiquidGlass tab bar.
 * Keeps all widgets mounted (hiding inactive ones via CSS) so SSH/SFTP sessions
 * stay alive when switching tabs, and never writes to the desktop D1 layout.
 */
export function MobileDashboard({
  widgets,
  activeWidgetId,
  onSelectWidget,
  renderHandleActions,
  renderItem,
}: MobileDashboardProps) {
  const t = useT();

  const resolvedActiveId =
    activeWidgetId && widgets.some((w) => w.id === activeWidgetId)
      ? activeWidgetId
      : (widgets[0]?.id ?? null);

  const [keyboardState, setKeyboardState] = useState<{
    visualInset: number;
    keyboardOpen: boolean;
  }>({ visualInset: 0, keyboardOpen: false });
  const maxHeightRef = useRef<number>(
    typeof window !== "undefined" ? window.innerHeight : 0,
  );
  const lastWidthRef = useRef<number>(
    typeof window !== "undefined" ? window.innerWidth : 0,
  );

  // Centralize soft-keyboard detection so mobile cards dock flush above the
  // keyboard and hide the floating bottom tab bar while typing.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const vv = window.visualViewport;
    let pendingFocusRaf = 0;

    const syncViewport = () => {
      if (Math.abs(window.innerWidth - lastWidthRef.current) > 40) {
        lastWidthRef.current = window.innerWidth;
        maxHeightRef.current = window.innerHeight;
      } else if (window.innerHeight > maxHeightRef.current) {
        maxHeightRef.current = window.innerHeight;
      }

      const rawInset = vv
        ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
        : 0;
      const visualInset = rawInset > 80 ? rawInset : 0;
      const layoutShrunk = maxHeightRef.current - window.innerHeight > 140;
      const keyboardOpen =
        visualInset > 0 ||
        (layoutShrunk && isEditableElement(document.activeElement));

      setKeyboardState((prev) =>
        prev.visualInset === visualInset && prev.keyboardOpen === keyboardOpen
          ? prev
          : { visualInset, keyboardOpen },
      );
    };

    const scheduleFocusSync = () => {
      if (pendingFocusRaf) cancelAnimationFrame(pendingFocusRaf);
      pendingFocusRaf = requestAnimationFrame(() => {
        pendingFocusRaf = 0;
        syncViewport();
      });
    };

    syncViewport();
    window.addEventListener("resize", syncViewport);
    vv?.addEventListener("resize", syncViewport);
    vv?.addEventListener("scroll", syncViewport);
    document.addEventListener("focusin", syncViewport);
    document.addEventListener("focusout", scheduleFocusSync);
    return () => {
      if (pendingFocusRaf) cancelAnimationFrame(pendingFocusRaf);
      window.removeEventListener("resize", syncViewport);
      vv?.removeEventListener("resize", syncViewport);
      vv?.removeEventListener("scroll", syncViewport);
      document.removeEventListener("focusin", syncViewport);
      document.removeEventListener("focusout", scheduleFocusSync);
    };
  }, []);

  // Trigger resize when switching tabs or keyboard inset changes so xterm-addon-fit recalculates rows/cols
  useEffect(() => {
    if (!resolvedActiveId) return;
    const raf = requestAnimationFrame(() => {
      window.dispatchEvent(new Event("resize"));
    });
    return () => cancelAnimationFrame(raf);
  }, [resolvedActiveId, keyboardState.keyboardOpen, keyboardState.visualInset]);

  const tabItems = widgets.map((widget) => ({
    id: widget.id,
    label: t(widgetTitleKey(widget.type)),
    icon: widgetIcon(widget.type),
  }));

  if (widgets.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-6 text-center text-sm text-[var(--color-muted-foreground)]">
        {t("mobile.noWidgets")}
      </div>
    );
  }

  return (
    <div
      className="relative flex h-full w-full flex-col overflow-hidden p-2.5"
      style={{
        paddingBottom:
          keyboardState.visualInset > 80
            ? `${keyboardState.visualInset + 8}px`
            : keyboardState.keyboardOpen
              ? "8px"
              : "calc(82px + env(safe-area-inset-bottom))",
      }}
    >
      {widgets.map((widget) => {
        const isActive = widget.id === resolvedActiveId;
        return (
          <section
            key={widget.id}
            data-active={isActive ? "true" : "false"}
            aria-hidden={!isActive}
            className="mobile-widget-card min-h-0 flex-1"
          >
            <div className="widget-drag-handle pl-3.5">
              <span className="widget-drag-label">
                {t(widgetTitleKey(widget.type))}
              </span>
              {renderHandleActions && (
                <div className="widget-drag-actions widget-no-drag">
                  {renderHandleActions(widget)}
                </div>
              )}
            </div>
            <div className="widget-body">{renderItem(widget)}</div>
          </section>
        );
      })}

      {!keyboardState.keyboardOpen && (
        <GlassTabBar
          items={tabItems}
          activeId={resolvedActiveId}
          onSelect={onSelectWidget}
          moreLabel={t("mobile.moreWidgets")}
        />
      )}
    </div>
  );
}
