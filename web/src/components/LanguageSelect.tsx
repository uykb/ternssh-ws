import { GlassTabs } from "@/components/ui/glass-tabs";
import { Label } from "@/components/ui/label";
import { useI18n, SUPPORTED_LOCALES, type Locale } from "@/i18n";

export function LanguageSelect() {
  const { locale, setLocale, t } = useI18n();

  return (
    <div className="grid gap-2">
      <Label>{t("header.language")}</Label>
      <GlassTabs<Locale>
        fullWidth
        size="sm"
        value={locale}
        onChange={setLocale}
        aria-label={t("header.language")}
        options={SUPPORTED_LOCALES.map((item) => ({
          value: item.id,
          label: item.nativeLabel,
        }))}
      />
    </div>
  );
}
