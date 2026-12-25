import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { applyRubberBand, SHEET_SPRING } from "@/lib/glass-spring";
import { useViewport } from "@/lib/use-viewport";
import { cn } from "@/lib/utils";

interface ModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
  className?: string;
}

export function Modal({
  open,
  onOpenChange,
  children,
  className,
}: ModalProps) {
  const { isMobile } = useViewport();
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const dragStartRef = useRef<{ y: number; time: number } | null>(null);

  useEffect(() => {
    if (!open) {
      setDragY(0);
      setDragging(false);
      dragStartRef.current = null;
      return;
    }

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false);
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onOpenChange]);

  const handleSheetPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isMobile) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = { y: event.clientY, time: performance.now() };
    setDragging(true);
  };

  const handleSheetPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging || !dragStartRef.current) return;
    const rawDelta = event.clientY - dragStartRef.current.y;
    if (rawDelta < 0) {
      setDragY(
        applyRubberBand(
          rawDelta,
          SHEET_SPRING.rubberBandDimension,
          SHEET_SPRING.rubberBand,
        ),
      );
    } else {
      setDragY(rawDelta);
    }
  };

  const handleSheetPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging || !dragStartRef.current) return;
    const elapsed = Math.max(1, performance.now() - dragStartRef.current.time);
    const deltaY = event.clientY - dragStartRef.current.y;
    const velocity = deltaY / elapsed; // px/ms

    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }

    dragStartRef.current = null;
    setDragging(false);

    if (deltaY > 110 || velocity > SHEET_SPRING.minFlingVelocity) {
      setDragY(0);
      onOpenChange(false);
      return;
    }

    setDragY(0);
  };

  if (!open) return null;

  if (isMobile) {
    return createPortal(
      <div
        className="glass-backdrop fixed inset-0 z-[200] flex items-end justify-center"
        onClick={() => onOpenChange(false)}
      >
        <div
          role="dialog"
          aria-modal="true"
          style={{
            transform: dragY !== 0 ? `translateY(${dragY}px)` : undefined,
            transition: dragging
              ? "none"
              : "transform 0.34s cubic-bezier(0.22, 1, 0.36, 1)",
            paddingBottom: "max(1.25rem, env(safe-area-inset-bottom))",
          }}
          className={cn(
            "glass-sheet flex max-h-[90dvh] w-full max-w-none flex-col overflow-hidden p-5 pt-0",
            className,
          )}
          onClick={(event) => event.stopPropagation()}
        >
          {/* Draggable GlassSheet handle */}
          <div
            className="flex h-7 w-full shrink-0 touch-none cursor-grab items-center justify-center active:cursor-grabbing"
            onPointerDown={handleSheetPointerDown}
            onPointerMove={handleSheetPointerMove}
            onPointerUp={handleSheetPointerUp}
            onPointerCancel={handleSheetPointerUp}
          >
            <span className="h-[5px] w-10 rounded-full bg-[var(--color-muted-foreground)]/35" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      className="glass-backdrop fixed inset-0 z-[200] flex items-center justify-center p-4"
      onClick={() => onOpenChange(false)}
    >
      <div
        role="dialog"
        aria-modal="true"
        className={cn(
          "glass-dialog max-h-[90dvh] w-full max-w-md overflow-y-auto p-6",
          className,
        )}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>,
    document.body,
  );
}
