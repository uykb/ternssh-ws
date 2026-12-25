import { GlassTabs } from "@/components/ui/glass-tabs";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import { THEME_OPTIONS, useTheme, type ThemeMode } from "@/theme";

export function ThemeSelect() {
  const { mode, setMode } = useTheme();
  const t = useT();

  return (
    <div className="grid gap-2">
      <Label>{t("header.theme")}</Label>
      <GlassTabs<ThemeMode>
        fullWidth
        size="sm"
        value={mode}
        onChange={setMode}
        aria-label={t("header.theme")}
        options={THEME_OPTIONS.map((option) => ({
          value: option.id,
          label: t(option.labelKey),
        }))}
      />
      <p className="text-[11px] text-[var(--color-muted-foreground)]">
        {t("header.themeHint")}
      </p>
    </div>
  );
}
