import {
  LayoutGrid,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useT } from "@/i18n";
import { cn } from "@/lib/utils";
import {
  ADDABLE_WIDGETS,
  widgetDescriptionKey,
  widgetIcon,
  widgetTitleKey,
} from "./widget-catalog";

interface AddWidgetDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingTypes: Set<string>;
  onAdd: (type: string) => void;
  disabled?: boolean;
}

export function AddWidgetDialog({
  open,
  onOpenChange,
  existingTypes,
  onAdd,
  disabled = false,
}: AddWidgetDialogProps) {
  const t = useT();
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!open) {
      setQuery("");
    }
  }, [open]);

  const filteredWidgets = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) {
      return ADDABLE_WIDGETS;
    }

    return ADDABLE_WIDGETS.filter((widget) => {
      const title = t(widgetTitleKey(widget.type)).toLowerCase();
      const description = t(widgetDescriptionKey(widget.type)).toLowerCase();
      const type = widget.type.toLowerCase();
      return (
        title.includes(normalized)
        || description.includes(normalized)
        || type.includes(normalized)
      );
    });
  }, [query, t]);

  return (
    <Modal open={open} onOpenChange={onOpenChange} className="max-w-xl">
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <LayoutGrid className="h-4 w-4 text-[var(--color-muted-foreground)]" />
          <h2 className="text-base font-semibold">{t("header.addWidget")}</h2>
        </div>

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--color-muted-foreground)]" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("header.addWidgetSearchPlaceholder")}
            className="pl-9"
            autoFocus
          />
        </div>

        <div className="max-h-[min(420px,60vh)] space-y-2 overflow-y-auto pr-1">
          {filteredWidgets.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--color-muted-foreground)]">
              {t("header.addWidgetNoResults")}
            </p>
          ) : (
            filteredWidgets.map((widget) => {
              const exists = existingTypes.has(widget.type);
              const Icon = widgetIcon(widget.type);
              return (
                <button
                  key={widget.type}
                  type="button"
                  disabled={disabled || exists}
                  className={cn(
                    "flex w-full cursor-pointer items-start gap-3 rounded-2xl border px-3.5 py-3 text-left transition-[transform,background-color,border-color,box-shadow] duration-[220ms] ease-[cubic-bezier(0.2,0.8,0.2,1)]",
                    exists
                      ? "cursor-not-allowed border-[var(--glass-border)] opacity-50"
                      : "glass-pill border-[var(--glass-border)] hover:scale-[1.01] hover:border-[var(--color-primary)]/50 hover:bg-[var(--glass-pill-hover-bg)] active:scale-[0.99]",
                  )}
                  onClick={() => {
                    if (exists || disabled) return;
                    onAdd(widget.type);
                    onOpenChange(false);
                  }}
                >
                  <span
                    className={cn(
                      "mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--color-primary)]/12 text-[var(--color-primary)]",
                      exists && "bg-[var(--color-secondary)] text-[var(--color-muted-foreground)]",
                    )}
                  >
                    <Icon className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="font-medium">{t(widgetTitleKey(widget.type))}</span>
                      {exists && (
                        <Badge className="text-[10px] text-[var(--color-muted-foreground)]">
                          {t("common.added")}
                        </Badge>
                      )}
                    </span>
                    <span className="mt-1 block text-xs leading-relaxed text-[var(--color-muted-foreground)]">
                      {t(widgetDescriptionKey(widget.type))}
                    </span>
                  </span>
                </button>
              );
            })
          )}
        </div>

        <div className="flex justify-end">
          <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
