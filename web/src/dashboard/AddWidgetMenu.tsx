import { LayoutGrid } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { ADDABLE_WIDGETS } from "./widgets";
import { AddWidgetDialog } from "./AddWidgetDialog";

interface AddWidgetMenuProps {
  existingTypes: Set<string>;
  onAdd: (type: string) => void;
  disabled?: boolean;
}

export function AddWidgetMenu({
  existingTypes,
  onAdd,
  disabled = false,
}: AddWidgetMenuProps) {
  const t = useT();
  const [open, setOpen] = useState(false);

  const availableCount = ADDABLE_WIDGETS.filter(
    (widget) => !existingTypes.has(widget.type),
  ).length;

  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        title={t("header.addWidget")}
        aria-label={t("header.addWidget")}
        disabled={disabled || availableCount === 0}
        onClick={() => setOpen(true)}
        className="px-2.5 sm:px-3.5"
      >
        <LayoutGrid className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">{t("header.addWidget")}</span>
      </Button>

      <AddWidgetDialog
        open={open}
        onOpenChange={setOpen}
        existingTypes={existingTypes}
        onAdd={onAdd}
        disabled={disabled}
      />
    </>
  );
}
