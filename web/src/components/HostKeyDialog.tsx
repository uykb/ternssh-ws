import { useState } from "react";
import { Check, Copy, ShieldAlert, ShieldCheck } from "lucide-react";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";

export type HostKeyPrompt =
  | {
      mode: "challenge";
      host: string;
      port: number;
      keyType: string;
      fingerprint: string;
    }
  | {
      mode: "mismatch";
      host: string;
      port: number;
      keyType: string;
      expectedFingerprint: string;
      receivedFingerprint: string;
    };

interface HostKeyDialogProps {
  prompt: HostKeyPrompt | null;
  onRespond?: (accept: boolean) => void;
  onClose: () => void;
}

export function HostKeyDialog({
  prompt,
  onRespond,
  onClose,
}: HostKeyDialogProps) {
  const t = useT();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  if (!prompt) return null;

  const isMismatch = prompt.mode === "mismatch";

  const handleCopy = (value: string, label: string) => {
    void navigator.clipboard
      ?.writeText(value)
      .then(() => {
        setCopiedKey(label);
        window.setTimeout(() => {
          setCopiedKey((current) => (current === label ? null : current));
        }, 1800);
      })
      .catch(() => {});
  };

  const handleOpenChange = (open: boolean) => {
    if (!open) {
      if (prompt.mode === "challenge") {
        onRespond?.(false);
      }
      onClose();
    }
  };

  return (
    <Modal
      className="max-w-lg"
      open={Boolean(prompt)}
      onOpenChange={handleOpenChange}
    >
      <div className="min-w-0 space-y-4">
        <div className="flex items-start gap-3">
          <div
            className={
              isMismatch
                ? "flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-red-500/14 text-red-700 dark:bg-red-500/22 dark:text-red-300"
                : "flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[var(--color-primary)]/15 text-[var(--color-primary)]"
            }
          >
            {isMismatch ? (
              <ShieldAlert className="h-5 w-5" />
            ) : (
              <ShieldCheck className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <h2
              className={
                isMismatch
                  ? "text-base font-semibold text-red-700 dark:text-red-300"
                  : "text-base font-semibold text-[var(--color-foreground)]"
              }
            >
              {isMismatch
                ? t("hostKey.mismatchTitle")
                : t("hostKey.challengeTitle")}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-[var(--color-muted-foreground)]">
              {isMismatch
                ? t("hostKey.mismatchDescription")
                : t("hostKey.challengeDescription")}
            </p>
          </div>
        </div>

        <div className="glass-pill flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-2xl px-3.5 py-2.5 text-xs">
          <div className="min-w-0 flex-1">
            <span className="text-[var(--color-muted-foreground)]">
              {t("hostKey.hostLabel")}:{" "}
            </span>
            <span className="font-mono font-medium break-all text-[var(--color-foreground)]">
              {prompt.host}:{prompt.port}
            </span>
          </div>
          <Badge className="max-w-full truncate font-mono text-[10px]">
            {prompt.keyType}
          </Badge>
        </div>

        {prompt.mode === "challenge" ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-[var(--color-muted-foreground)]">
                {t("hostKey.fingerprintLabel")}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() => handleCopy(prompt.fingerprint, "challenge")}
              >
                {copiedKey === "challenge" ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
                    {t("ai.copied")}
                  </>
                ) : (
                  <>
                    <Copy className="h-3.5 w-3.5" />
                    {t("ai.copy")}
                  </>
                )}
              </Button>
            </div>
            <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] px-3.5 py-2.5 font-mono text-xs break-all select-all text-[var(--color-foreground)]">
              {prompt.fingerprint}
            </div>
            <p className="text-[11px] leading-relaxed text-[var(--color-muted-foreground)]">
              {t("hostKey.challengeHint")}
            </p>
          </div>
        ) : (
          <div className="min-w-0 space-y-3">
            <div className="rounded-2xl border border-red-500/45 bg-red-500/10 px-3.5 py-2.5 text-xs leading-relaxed font-medium text-red-700 dark:border-red-400/45 dark:bg-red-500/18 dark:text-red-300">
              {t("hostKey.mismatchWarning")}
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-[var(--color-muted-foreground)]">
                  {t("hostKey.expectedFingerprint")}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() =>
                    handleCopy(prompt.expectedFingerprint, "expected")
                  }
                >
                  {copiedKey === "expected" ? (
                    <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </Button>
              </div>
              <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] px-3.5 py-2 font-mono text-xs leading-relaxed break-all select-all text-[var(--color-foreground)]">
                {prompt.expectedFingerprint}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-red-700 dark:text-red-300">
                  {t("hostKey.receivedFingerprint")}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() =>
                    handleCopy(prompt.receivedFingerprint, "received")
                  }
                >
                  {copiedKey === "received" ? (
                    <Check className="h-3.5 w-3.5 text-[var(--color-success)]" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </Button>
              </div>
              <div className="rounded-2xl border border-red-500/45 bg-red-500/10 px-3.5 py-2 font-mono text-xs leading-relaxed break-all select-all text-[var(--color-foreground)] dark:border-red-400/45 dark:bg-red-500/16">
                {prompt.receivedFingerprint}
              </div>
            </div>

            <p className="text-[11px] leading-relaxed text-[var(--color-muted-foreground)]">
              {t("hostKey.mismatchResetGuide")}
            </p>
          </div>
        )}

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          {prompt.mode === "challenge" ? (
            <>
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  onRespond?.(false);
                  onClose();
                }}
              >
                {t("hostKey.reject")}
              </Button>
              <Button
                type="button"
                onClick={() => {
                  onRespond?.(true);
                  onClose();
                }}
              >
                {t("hostKey.trustAndConnect")}
              </Button>
            </>
          ) : (
            <Button type="button" variant="destructive" onClick={onClose}>
              {t("common.close")}
            </Button>
          )}
        </div>
      </div>
    </Modal>
  );
}
