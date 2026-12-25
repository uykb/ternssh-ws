import { GlassSlider } from "@/components/ui/glass-slider";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import {
  GRID_MARGIN_MAX,
  GRID_MARGIN_MIN,
  usePersonalization,
} from "@/theme";

export function LayoutSpacingSlider() {
  const { gridMargin, setGridMargin } = usePersonalization();
  const t = useT();

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="app-layout-spacing">{t("header.layoutSpacing")}</Label>
        <span className="text-xs font-medium tabular-nums text-[var(--color-muted-foreground)]">
          {gridMargin}px
        </span>
      </div>
      <GlassSlider
        id="app-layout-spacing"
        min={GRID_MARGIN_MIN}
        max={GRID_MARGIN_MAX}
        step={2}
        value={gridMargin}
        aria-label={t("header.layoutSpacing")}
        onChange={setGridMargin}
      />
      <p className="text-[11px] text-[var(--color-muted-foreground)]">
        {t("header.layoutSpacingHint")}
      </p>
    </div>
  );
}
