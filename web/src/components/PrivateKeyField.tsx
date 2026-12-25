import { useEffect, useRef, useState, type DragEvent } from "react";
import { KeyRound, Trash2, Upload, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassSelect } from "@/components/ui/glass-select";
import { GlassSwitch } from "@/components/ui/glass-switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/i18n";
import { isEncryptedOpenSSHPrivateKey } from "@/lib/private-key-credential";
import {
  privateKeyLabelFromFile,
  readPrivateKeyFile,
} from "@/lib/private-key-file";
import {
  deleteSavedPrivateKey,
  listSavedPrivateKeys,
  type SavedPrivateKey,
} from "@/lib/saved-private-keys";
import { cn } from "@/lib/utils";

interface PrivateKeyFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  selectedKeyId?: string;
  onSelectedKeyIdChange?: (id: string) => void;
  passphrase: string;
  onPassphraseChange: (value: string) => void;
  saveKey: boolean;
  onSaveKeyChange: (save: boolean) => void;
  keyName: string;
  onKeyNameChange: (name: string) => void;
  required?: boolean;
  placeholder?: string;
}

export function PrivateKeyField({
  id,
  value,
  onChange,
  selectedKeyId: controlledSelectedId,
  onSelectedKeyIdChange,
  passphrase,
  onPassphraseChange,
  saveKey,
  onSaveKeyChange,
  keyName,
  onKeyNameChange,
  required = false,
  placeholder,
}: PrivateKeyFieldProps) {
  const t = useT();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [savedKeys, setSavedKeys] = useState<SavedPrivateKey[]>([]);
  const [internalSelectedId, setInternalSelectedId] = useState("");
  const [loading, setLoading] = useState(true);
  const [uploadFileName, setUploadFileName] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const encrypted = isEncryptedOpenSSHPrivateKey(value);

  const selectedKeyId =
    controlledSelectedId !== undefined
      ? controlledSelectedId
      : internalSelectedId;

  const setSelectedKeyId = (nextId: string) => {
    if (controlledSelectedId === undefined) {
      setInternalSelectedId(nextId);
    }
    onSelectedKeyIdChange?.(nextId);
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void listSavedPrivateKeys()
      .then((keys) => {
        if (!cancelled) setSavedKeys(keys);
      })
      .catch(() => {
        if (!cancelled) setSavedKeys([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedSaved = savedKeys.find((item) => item.id === selectedKeyId);

  const applyUploadedFile = async (file: File) => {
    setUploadError(null);
    try {
      const text = await readPrivateKeyFile(file);
      if (!text) {
        setUploadError(t("privateKey.uploadEmpty"));
        return;
      }
      onChange(text);
      onPassphraseChange("");
      onKeyNameChange(privateKeyLabelFromFile(file));
      setUploadFileName(file.name);
      setSelectedKeyId("");
    } catch {
      setUploadError(t("privateKey.uploadFailed"));
    }
  };

  const handleSelectSavedKey = (keyId: string) => {
    setSelectedKeyId(keyId);
    if (!keyId) return;
    const saved = savedKeys.find((item) => item.id === keyId);
    if (!saved) return;
    onChange("");
    onPassphraseChange("");
    onKeyNameChange(saved.name);
    onSaveKeyChange(false);
    setUploadFileName(null);
    setUploadError(null);
  };

  const handleImportFile = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    await applyUploadedFile(file);
  };

  const handleDragOver = (event: DragEvent) => {
    event.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = (event: DragEvent) => {
    event.preventDefault();
    setDragOver(false);
  };

  const handleDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragOver(false);
    const file = event.dataTransfer.files[0];
    if (!file) return;
    void applyUploadedFile(file);
  };

  const handleDeleteSavedKey = (keyId: string) => {
    void deleteSavedPrivateKey(keyId)
      .then(() => {
        setSavedKeys((current) => current.filter((item) => item.id !== keyId));
        if (selectedKeyId === keyId) {
          setSelectedKeyId("");
        }
      })
      .catch(() => {});
  };

  return (
    <div className="grid gap-2">
      {!loading && savedKeys.length > 0 && (
        <div className="grid gap-2">
          <Label htmlFor={`${id}-saved`}>{t("privateKey.savedKeys")}</Label>
          <div className="flex gap-2">
            <GlassSelect
              id={`${id}-saved`}
              className="min-w-0 flex-1"
              value={selectedKeyId}
              onChange={(event) => handleSelectSavedKey(event.target.value)}
            >
              <option value="">{t("privateKey.selectSavedKey")}</option>
              {savedKeys.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.maskedPreview
                    ? `${item.name} (${item.maskedPreview})`
                    : item.name}
                  {item.encrypted ? ` · ${t("privateKey.encryptedBadge")}` : ""}
                </option>
              ))}
            </GlassSelect>
            {selectedKeyId && (
              <Button
                type="button"
                variant="secondary"
                size="icon"
                aria-label={t("privateKey.deleteSavedKey")}
                onClick={() => handleDeleteSavedKey(selectedKeyId)}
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
              {t("privateKey.usingSaved", {
                name: selectedSaved.name,
                preview: selectedSaved.maskedPreview,
              })}
            </span>
            {selectedSaved.encrypted && (
              <Badge>{t("privateKey.encryptedBadge")}</Badge>
            )}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="h-6 w-6 shrink-0"
            aria-label={t("common.close")}
            onClick={() => setSelectedKeyId("")}
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}

      <div
        className={cn(
          "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-4 py-5 text-center transition-colors",
          dragOver
            ? "border-[var(--color-primary)] bg-[var(--color-primary)]/10"
            : "border-[var(--glass-border)] bg-[var(--glass-pill-bg)] hover:bg-[var(--glass-pill-hover-bg)]",
        )}
        onClick={() => fileInputRef.current?.click()}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        role="button"
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            fileInputRef.current?.click();
          }
        }}
      >
        <Upload className="h-5 w-5 text-[var(--color-muted-foreground)]" />
        <div className="text-sm">{t("privateKey.uploadHint")}</div>
        <div className="text-[11px] text-[var(--color-muted-foreground)]">
          {t("privateKey.uploadFormats")}
        </div>
        {uploadFileName && (
          <div className="text-xs text-[var(--color-primary)]">
            {t("privateKey.uploadedFile", { name: uploadFileName })}
          </div>
        )}
      </div>

      <input
        ref={fileInputRef}
        id={`${id}-file`}
        type="file"
        className="hidden"
        onChange={(event) => void handleImportFile(event)}
      />

      {uploadError && (
        <p className="text-xs text-[var(--color-destructive)]">{uploadError}</p>
      )}

      <Textarea
        id={id}
        className="min-h-28 font-mono text-xs sm:text-xs"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
          if (selectedKeyId) {
            setSelectedKeyId("");
          }
          setUploadFileName(null);
          setUploadError(null);
        }}
        placeholder={
          selectedSaved
            ? t("privateKey.manualOverridePlaceholder")
            : (placeholder ?? t("privateKey.pastePlaceholder"))
        }
        required={required && !selectedKeyId}
      />

      {!selectedKeyId && (
        <>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-passphrase`}>{t("privateKey.passphrase")}</Label>
            <Input
              id={`${id}-passphrase`}
              type="password"
              value={passphrase}
              onChange={(event) => onPassphraseChange(event.target.value)}
              autoComplete="off"
              placeholder={t("privateKey.passphraseHint")}
            />
            {encrypted && !passphrase.trim() && (
              <p className="text-[11px] text-[var(--color-destructive)]">
                {t("privateKey.encryptedDetected")}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-[13px]">{t("privateKey.saveForLater")}</span>
            <GlassSwitch
              size="sm"
              checked={saveKey}
              aria-label={t("privateKey.saveForLater")}
              onChange={onSaveKeyChange}
            />
          </div>

          {saveKey && (
            <Input
              id={`${id}-name`}
              value={keyName}
              onChange={(event) => onKeyNameChange(event.target.value)}
              placeholder={t("privateKey.keyNamePlaceholder")}
            />
          )}
        </>
      )}
    </div>
  );
}
