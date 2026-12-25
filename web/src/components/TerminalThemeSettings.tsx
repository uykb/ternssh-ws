import { Button } from "@/components/ui/button";
import { GlassTabs } from "@/components/ui/glass-tabs";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import type {
  CustomTerminalThemeColors,
  TerminalThemeColors,
  TerminalThemeConfig,
  TerminalThemeMode,
} from "@/theme";

const COLOR_FIELDS: Array<{
  key: keyof CustomTerminalThemeColors;
  labelKey: string;
}> = [
  { key: "foreground", labelKey: "terminal.terminalColorForeground" },
  { key: "cursor", labelKey: "terminal.terminalColorCursor" },
];

interface TerminalThemeSettingsProps {
  idPrefix?: string;
  terminalTheme: TerminalThemeConfig;
  resolvedTerminalColors: TerminalThemeColors;
  onModeChange: (mode: TerminalThemeMode) => void;
  onColorChange: (key: keyof CustomTerminalThemeColors, value: string) => void;
  onResetCustom: () => void;
}

export function TerminalThemeSettings({
  idPrefix = "terminal",
  terminalTheme,
  resolvedTerminalColors,
  onModeChange,
  onColorChange,
  onResetCustom,
}: TerminalThemeSettingsProps) {
  const t = useT();

  return (
    <div className="grid gap-2">
      <Label>{t("terminal.terminalTheme")}</Label>
      <GlassTabs<TerminalThemeMode>
        fullWidth
        size="sm"
        value={terminalTheme.mode}
        onChange={onModeChange}
        aria-label={t("terminal.terminalTheme")}
        options={[
          { value: "default", label: t("terminal.terminalThemeDefault") },
          { value: "custom", label: t("terminal.terminalThemeCustom") },
        ]}
      />

      <div className="terminal-theme-preview flex h-10 items-center gap-2 border border-[var(--color-border)] px-2 font-mono text-[11px] text-[var(--color-foreground)]">
        <span
          className="inline-block h-3 w-3 rounded-full"
          style={{ backgroundColor: resolvedTerminalColors.cursor }}
          aria-hidden
        />
        <span style={{ color: resolvedTerminalColors.foreground }}>
          $ echo ternssh
        </span>
      </div>

      {terminalTheme.mode === "custom" && (
        <div className="grid grid-cols-2 gap-2">
          {COLOR_FIELDS.map(({ key, labelKey }) => (
            <div key={key} className="grid gap-1">
              <Label
                htmlFor={`${idPrefix}-terminal-color-${key}`}
                className="text-[11px]"
              >
                {t(labelKey)}
              </Label>
              <input
                id={`${idPrefix}-terminal-color-${key}`}
                type="color"
                value={terminalTheme.custom[key]}
                className="h-9 w-full cursor-pointer rounded-xl border border-[var(--glass-border)] bg-transparent p-1"
                onChange={(event) => onColorChange(key, event.target.value)}
              />
            </div>
          ))}
        </div>
      )}

      {terminalTheme.mode === "custom" && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="justify-start px-0"
          onClick={onResetCustom}
        >
          {t("terminal.terminalThemeReset")}
        </Button>
      )}

      <p className="text-[11px] text-[var(--color-muted-foreground)]">
        {t("terminal.terminalThemeHint")}
      </p>
    </div>
  );
}
