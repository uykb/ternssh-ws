import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { useT } from "@/i18n";
import { useViewport } from "@/lib/use-viewport";
import { cn } from "@/lib/utils";

export interface ContextMenuItem {
  id: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export function ContextMenu({ open, x, y, items, onClose }: ContextMenuProps) {
  const t = useT();
  const { isMobile } = useViewport();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };

    if (isMobile) {
      window.addEventListener("keydown", onKeyDown);
      return () => {
        window.removeEventListener("keydown", onKeyDown);
      };
    }

    const onPointerDown = (event: MouseEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      onClose();
    };

    const onScroll = () => onClose();

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("scroll", onScroll, true);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [open, isMobile, onClose]);

  useEffect(() => {
    if (!open || isMobile || !menuRef.current) return;
    const rect = menuRef.current.getBoundingClientRect();
    const maxX = Math.max(8, window.innerWidth - rect.width - 8);
    const maxY = Math.max(8, window.innerHeight - rect.height - 8);
    menuRef.current.style.left = `${Math.max(8, Math.min(x, maxX))}px`;
    menuRef.current.style.top = `${Math.max(8, Math.min(y, maxY))}px`;
  }, [open, isMobile, x, y, items]);

  if (!open) return null;

  if (isMobile) {
    return createPortal(
      <div
        className="glass-backdrop widget-no-drag fixed inset-0 z-[220] flex flex-col justify-end p-3"
        style={{ paddingBottom: "max(12px, env(safe-area-inset-bottom))" }}
        onClick={onClose}
      >
        <div
          className="glass-sheet flex flex-col gap-1 overflow-hidden rounded-[28px] border-b p-2"
          role="menu"
          onClick={(event) => event.stopPropagation()}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              className={cn(
                "flex min-h-[46px] w-full items-center justify-center rounded-2xl px-4 text-[15px] font-medium transition-colors active:bg-[var(--glass-pill-hover-bg)] disabled:cursor-not-allowed disabled:opacity-40",
                item.danger
                  ? "text-[var(--color-destructive)]"
                  : "text-[var(--color-foreground)]",
              )}
              onClick={() => {
                if (item.disabled) return;
                item.onSelect();
                onClose();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="glass-pill mt-2 flex min-h-[48px] w-full items-center justify-center rounded-full text-[15px] font-semibold text-[var(--color-foreground)] active:scale-[0.98] transition-transform"
          onClick={onClose}
        >
          {t("common.cancel")}
        </button>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      ref={menuRef}
      className="glass-popover widget-no-drag fixed z-[200] min-w-44 p-1.5"
      style={{ left: x, top: y }}
      role="menu"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          disabled={item.disabled}
          className={cn(
            "flex w-full cursor-pointer items-center rounded-xl px-3 py-1.5 text-left text-sm transition-colors hover:bg-[var(--glass-pill-hover-bg)] disabled:cursor-not-allowed disabled:opacity-40",
            item.danger &&
              "text-[var(--color-destructive)] hover:bg-[var(--color-destructive)]/12",
          )}
          onClick={() => {
            if (item.disabled) return;
            item.onSelect();
            onClose();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
