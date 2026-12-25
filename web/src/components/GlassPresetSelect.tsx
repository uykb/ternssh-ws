import { GlassTabs } from "@/components/ui/glass-tabs";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import {
  GLASS_PRESET_OPTIONS,
  usePersonalization,
  type GlassPreset,
} from "@/theme";

export function GlassPresetSelect() {
  const { glassPreset, setGlassPreset } = usePersonalization();
  const t = useT();

  return (
    <div className="grid gap-2">
      <Label>{t("header.glassPreset")}</Label>
      <GlassTabs<GlassPreset>
        fullWidth
        size="sm"
        value={glassPreset}
        onChange={setGlassPreset}
        aria-label={t("header.glassPreset")}
        options={GLASS_PRESET_OPTIONS.map((option) => ({
          value: option.id,
          label: t(option.labelKey),
        }))}
      />
      <p className="text-[11px] text-[var(--color-muted-foreground)]">
        {t("header.glassPresetHint")}
      </p>
    </div>
  );
}
