import { useEffect, useState } from "react";
import { KeyRound, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassSelect } from "@/components/ui/glass-select";
import { GlassSwitch } from "@/components/ui/glass-switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/i18n";
import {
  deleteSavedPassword,
  listSavedPasswords,
  type SavedPassword,
} from "@/lib/saved-passwords";

interface PasswordFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  selectedPasswordId?: string;
  onSelectedPasswordIdChange?: (id: string) => void;
  savePassword: boolean;
  onSavePasswordChange: (save: boolean) => void;
  passwordName: string;
  onPasswordNameChange: (name: string) => void;
  required?: boolean;
  placeholder?: string;
}

export function PasswordField({
  id,
  value,
  onChange,
  selectedPasswordId: controlledSelectedId,
  onSelectedPasswordIdChange,
  savePassword,
  onSavePasswordChange,
  passwordName,
  onPasswordNameChange,
  required = false,
  placeholder,
}: PasswordFieldProps) {
  const t = useT();
  const [savedPasswords, setSavedPasswords] = useState<SavedPassword[]>([]);
  const [internalSelectedId, setInternalSelectedId] = useState("");
  const [loading, setLoading] = useState(true);

  const selectedPasswordId =
    controlledSelectedId !== undefined
      ? controlledSelectedId
      : internalSelectedId;

  const setSelectedPasswordId = (nextId: string) => {
    if (controlledSelectedId === undefined) {
      setInternalSelectedId(nextId);
    }
    onSelectedPasswordIdChange?.(nextId);
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void listSavedPasswords()
      .then((passwords) => {
        if (!cancelled) setSavedPasswords(passwords);
      })
      .catch(() => {
        if (!cancelled) setSavedPasswords([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedSaved = savedPasswords.find(
    (item) => item.id === selectedPasswordId,
  );

  const handleSelectSavedPassword = (passwordId: string) => {
    setSelectedPasswordId(passwordId);
    if (!passwordId) return;
    const saved = savedPasswords.find((item) => item.id === passwordId);
    if (!saved) return;
    onChange("");
    onPasswordNameChange(saved.name);
    onSavePasswordChange(false);
  };

  const handleDeleteSavedPassword = (passwordId: string) => {
    void deleteSavedPassword(passwordId)
      .then(() => {
        setSavedPasswords((current) =>
          current.filter((item) => item.id !== passwordId),
        );
        if (selectedPasswordId === passwordId) {
          setSelectedPasswordId("");
        }
      })
      .catch(() => {});
  };

  return (
    <div className="grid gap-2">
      {!loading && savedPasswords.length > 0 && (
        <div className="grid gap-2">
          <Label htmlFor={`${id}-saved`}>{t("savedPassword.savedPasswords")}</Label>
          <div className="flex gap-2">
            <GlassSelect
              id={`${id}-saved`}
              className="min-w-0 flex-1"
              value={selectedPasswordId}
              onChange={(event) => handleSelectSavedPassword(event.target.value)}
            >
              <option value="">{t("savedPassword.selectSavedPassword")}</option>
              {savedPasswords.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.maskedPreview
                    ? `${item.name} (${item.maskedPreview})`
                    : item.name}
                </option>
              ))}
            </GlassSelect>
            {selectedPasswordId && (
              <Button
                type="button"
                variant="secondary"
                size="icon"
                aria-label={t("savedPassword.deleteSavedPassword")}
                onClick={() => handleDeleteSavedPassword(selectedPasswordId)}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
      )}

      {selectedSaved && (
        <div className="glass-pill flex items-center justify-between gap-2 rounded-2xl px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <KeyRound className="h-3.5 w-3.5 shrink-0 text-[var(--color-primary)]" />
            <span className="truncate font-medium text-[var(--color-foreground)]">
              {t("savedPassword.usingSaved", {
                name: selectedSaved.name,
                preview: selectedSaved.maskedPreview,
              })}
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="h-6 w-6 shrink-0"
            aria-label={t("common.close")}
            onClick={() => setSelectedPasswordId("")}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      <Input
        id={id}
        type="password"
        value={value}
        placeholder={
          selectedSaved
            ? t("savedPassword.manualOverridePlaceholder")
            : placeholder
        }
        required={required && !selectedPasswordId}
        onChange={(event) => {
          onChange(event.target.value);
          if (selectedPasswordId) {
            setSelectedPasswordId("");
          }
        }}
      />

      {!selectedPasswordId && (
        <>
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-[13px]">{t("savedPassword.saveForLater")}</span>
            <GlassSwitch
              size="sm"
              checked={savePassword}
              aria-label={t("savedPassword.saveForLater")}
              onChange={onSavePasswordChange}
            />
          </div>

          {savePassword && (
            <Input
              id={`${id}-name`}
              value={passwordName}
              onChange={(event) => onPasswordNameChange(event.target.value)}
              placeholder={t("savedPassword.namePlaceholder")}
            />
          )}
        </>
      )}
    </div>
  );
}
