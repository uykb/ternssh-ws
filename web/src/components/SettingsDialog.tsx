import { useCallback, useEffect, useState } from "react";
import { AuditLogsSection } from "@/components/AuditLogsSection";
import { LanguageSelect } from "@/components/LanguageSelect";
import { LayoutImportExportSection } from "@/components/LayoutImportExportSection";
import { NetworkProfilesSection } from "@/components/NetworkProfilesSection";
import { SiteNameField } from "@/components/SiteNameField";
import { StatusPollIntervalSection } from "@/components/StatusPollIntervalSection";
import { GlassTabs } from "@/components/ui/glass-tabs";
import { Modal } from "@/components/Modal";
import { PersonalizationSection } from "@/components/PersonalizationSection";
import { SecuritySection } from "@/components/SecuritySection";
import { Button } from "@/components/ui/button";
import { useI18n } from "@/i18n";
import { api, type MeResponse } from "@/lib/api";
import { useResetAllSettings } from "@/lib/use-reset-all-settings";
import { useViewport } from "@/lib/use-viewport";
import { cn } from "@/lib/utils";

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type SettingsSection =
  | "general"
  | "security"
  | "network"
  | "audit"
  | "personalization";

export function SettingsDialog({ open, onOpenChange }: SettingsDialogProps) {
  const { t, locale } = useI18n();
  const tf = useCallback(
    (key: string, zhFallback: string, enFallback: string) => {
      const translated = t(key);
      if (translated !== key) return translated;
      return locale === "zh" ? zhFallback : enFallback;
    },
    [locale, t],
  );
  const { isMobile } = useViewport();
  const resetAllSettings = useResetAllSettings();
  const [section, setSection] = useState<SettingsSection>("general");
  const [authMode, setAuthMode] = useState<MeResponse["authMode"] | null>(null);
  const [resetStep, setResetStep] = useState<0 | 1 | 2>(0);
  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);

  const settingsSections: Array<{
    id: SettingsSection;
    label: string;
    visible: boolean;
  }> = [
    { id: "general", label: t("header.settingsGeneral"), visible: true },
    {
      id: "security",
      label: t("header.settingsSecurity"),
      visible: authMode === "basic",
    },
    {
      id: "network",
      label: tf("header.settingsNetwork", "网络通道", "Network"),
      visible: true,
    },
    {
      id: "audit",
      label: tf("header.settingsAudit", "审计日志", "Audit Logs"),
      visible: true,
    },
    { id: "personalization", label: t("header.personalization"), visible: true },
  ];

  useEffect(() => {
    if (!open) return;

    setSection("general");
    setResetStep(0);
    setResetError(null);
    setAuthMode(null);

    let cancelled = false;
    void api
      .getMe()
      .then((response) => {
        if (!cancelled) setAuthMode(response.authMode);
      })
      .catch(() => {
        if (!cancelled) setAuthMode(null);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (section === "security" && authMode !== "basic") {
      setSection("general");
    }
  }, [authMode, section]);

  const handleReset = () => {
    setResetting(true);
    setResetError(null);
    void resetAllSettings()
      .then(() => {
        setResetStep(0);
      })
      .catch((err) => {
        setResetError(
          err instanceof Error ? err.message : t("settings.resetAllFailed"),
        );
      })
      .finally(() => {
        setResetting(false);
      });
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      className={cn("p-0", !isMobile && "max-w-3xl overflow-hidden")}
    >
      <div className="flex items-center justify-between border-b border-[var(--glass-border)] px-5 py-3.5 sm:px-6 sm:py-4">
        <h2 className="text-lg font-semibold tracking-[-0.01em]">{t("header.settings")}</h2>
        <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
          {t("common.close")}
        </Button>
      </div>

      {isMobile && (
        <div className="border-b border-[var(--glass-border)]">
          <div className="overflow-x-auto overscroll-x-contain scroll-px-4 px-4 py-2.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <GlassTabs<SettingsSection>
              size="sm"
              className="w-max min-w-full"
              value={section}
              onChange={setSection}
              aria-label={t("header.settings")}
              options={settingsSections
                .filter((item) => item.visible)
                .map((item) => ({
                  value: item.id,
                  label: item.label,
                }))}
            />
          </div>
        </div>
      )}

      <div className={cn("flex", !isMobile && "min-h-[30rem] max-h-[calc(90dvh-4.25rem)]")}>
        {!isMobile && (
          <nav
            className="flex w-44 shrink-0 flex-col gap-1 border-r border-[var(--glass-border)] bg-[var(--color-secondary)]/30 p-2.5"
            aria-label={t("header.settings")}
          >
            {settingsSections
              .filter((item) => item.visible)
              .map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={cn(
                    "cursor-pointer rounded-xl px-3 py-2 text-left text-sm transition-colors",
                    section === item.id
                      ? "glass-pill font-medium text-[var(--color-foreground)]"
                      : "text-[var(--color-muted-foreground)] hover:bg-[var(--glass-pill-bg)] hover:text-[var(--color-foreground)]",
                  )}
                  aria-current={section === item.id ? "page" : undefined}
                  onClick={() => setSection(item.id)}
                >
                  {item.label}
                </button>
              ))}
          </nav>
        )}

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-5 sm:p-6">
          {section === "general" && (
            <section className="space-y-6">
              <div>
                <h3 className="text-sm font-semibold">
                  {t("header.settingsGeneral")}
                </h3>
                <p className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
                  {t("header.settingsGeneralHint")}
                </p>
              </div>
              <SiteNameField />
              <LanguageSelect />
              <StatusPollIntervalSection />
              <LayoutImportExportSection />

              <div className="border-t border-[var(--color-border)] pt-6">
                <h3 className="text-sm font-semibold">
                  {t("settings.resetAllTitle")}
                </h3>
                <p className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
                  {t("settings.resetAllHint")}
                </p>

                {resetError && (
                  <p className="mt-3 text-sm text-[var(--color-destructive)]">
                    {resetError}
                  </p>
                )}

                {resetStep === 0 && (
                  <Button
                    className="mt-3"
                    variant="destructive"
                    onClick={() => setResetStep(1)}
                  >
                    {t("settings.resetAllAction")}
                  </Button>
                )}

                {resetStep === 1 && (
                  <div className="mt-3 space-y-3 rounded-2xl border border-[color-mix(in_oklch,var(--color-destructive)_30%,transparent)] bg-[color-mix(in_oklch,var(--color-destructive)_8%,transparent)] p-3.5">
                    <p className="text-sm">{t("settings.resetAllConfirm1")}</p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="destructive"
                        disabled={resetting}
                        onClick={() => setResetStep(2)}
                      >
                        {t("settings.resetAllContinue")}
                      </Button>
                      <Button variant="secondary" onClick={() => setResetStep(0)}>
                        {t("common.cancel")}
                      </Button>
                    </div>
                  </div>
                )}

                {resetStep === 2 && (
                  <div className="mt-3 space-y-3 rounded-2xl border border-[color-mix(in_oklch,var(--color-destructive)_40%,transparent)] bg-[color-mix(in_oklch,var(--color-destructive)_12%,transparent)] p-3.5">
                    <p className="text-sm font-medium">
                      {t("settings.resetAllConfirm2")}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        disabled={resetting}
                        variant="destructive"
                        onClick={handleReset}
                      >
                        {resetting
                          ? t("settings.resetAllResetting")
                          : t("settings.resetAllFinalAction")}
                      </Button>
                      <Button variant="secondary" onClick={() => setResetStep(0)}>
                        {t("common.cancel")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          )}

          {section === "security" && authMode === "basic" && <SecuritySection />}

          {section === "network" && <NetworkProfilesSection />}

          {section === "audit" && <AuditLogsSection />}

          {section === "personalization" && <PersonalizationSection />}
        </div>
      </div>
    </Modal>
  );
}
