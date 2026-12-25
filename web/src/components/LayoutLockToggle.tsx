import { useEffect, useState } from "react";
import { GlassSwitch } from "@/components/ui/glass-switch";
import { useT } from "@/i18n";
import {
  LAYOUT_LOCK_CHANGED_EVENT,
  SETTINGS_RESET_EVENT,
} from "@/lib/app-settings";
import {
  readLayoutLocked,
  writeLayoutLocked,
} from "@/lib/layout-lock";

export function LayoutLockToggle() {
  const t = useT();
  const [locked, setLocked] = useState(readLayoutLocked);

  useEffect(() => {
    const sync = () => setLocked(readLayoutLocked());
    window.addEventListener(LAYOUT_LOCK_CHANGED_EVENT, sync);
    window.addEventListener(SETTINGS_RESET_EVENT, sync);
    return () => {
      window.removeEventListener(LAYOUT_LOCK_CHANGED_EVENT, sync);
      window.removeEventListener(SETTINGS_RESET_EVENT, sync);
    };
  }, []);

  return (
    <div className="flex items-start justify-between gap-3 text-sm">
      <label htmlFor="settings-layout-lock" className="cursor-pointer">
        <span className="font-medium">{t("settings.layoutLock")}</span>
        <span className="mt-1 block text-[11px] text-[var(--color-muted-foreground)]">
          {t("settings.layoutLockHint")}
        </span>
      </label>
      <GlassSwitch
        id="settings-layout-lock"
        size="sm"
        checked={locked}
        aria-label={t("settings.layoutLock")}
        onChange={(next) => {
          writeLayoutLocked(next);
          setLocked(next);
        }}
      />
    </div>
  );
}
