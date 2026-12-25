import { useEffect, useState } from "react";
import { RotateCcw, ShieldCheck } from "lucide-react";
import { Modal } from "@/components/Modal";
import { ServerNetworkFields } from "@/components/NetworkProfilesSection";
import { PrivateKeyField } from "@/components/PrivateKeyField";
import { PasswordField } from "@/components/PasswordField";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassTabs } from "@/components/ui/glass-tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/i18n";
import {
  api,
  type NetworkMode,
  type Server,
  type ServerHostKeyRecord,
} from "@/lib/api";
import { isTailscaleNetworkMode } from "@/lib/network-profiles";
import { maybeSavePrivateKey } from "@/lib/saved-private-keys";
import { maybeSavePassword } from "@/lib/saved-passwords";
import {
  privateKeyRequiresPassphrase,
  serializePrivateKeyCredential,
} from "@/lib/private-key-credential";
import { isValidServerHost } from "@/lib/validate-host";

interface EditServerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  server: Server | null;
  onUpdated: () => Promise<void>;
}

export function EditServerDialog({
  open,
  onOpenChange,
  server,
  onUpdated,
}: EditServerDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("22");
  const [username, setUsername] = useState("");
  const [networkMode, setNetworkMode] = useState<NetworkMode>("direct");
  const [networkProfileId, setNetworkProfileId] = useState("");
  const [profileError, setProfileError] = useState<string | null>(null);
  const [jumpServerId, setJumpServerId] = useState("");
  const [tailscaleSsh, setTailscaleSsh] = useState(false);
  const [authType, setAuthType] = useState<"password" | "private_key">(
    "password",
  );
  const [credential, setCredential] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [selectedPasswordId, setSelectedPasswordId] = useState("");
  const [selectedPrivateKeyId, setSelectedPrivateKeyId] = useState("");
  const [saveKey, setSaveKey] = useState(false);
  const [keyName, setKeyName] = useState("");
  const [savePassword, setSavePassword] = useState(false);
  const [passwordName, setPasswordName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hostKeys, setHostKeys] = useState<ServerHostKeyRecord[]>([]);
  const [hostKeysLoading, setHostKeysLoading] = useState(false);
  const [hostKeysError, setHostKeysError] = useState<string | null>(null);
  const [confirmResetHostKeys, setConfirmResetHostKeys] = useState(false);
  const [resettingHostKeys, setResettingHostKeys] = useState(false);

  useEffect(() => {
    if (!open || !server) return;
    setName(server.name);
    setHost(server.host);
    setPort(String(server.port));
    setUsername(server.username);
    setNetworkMode(server.network_mode ?? "direct");
    setNetworkProfileId(server.network_profile_id ?? "");
    setProfileError(null);
    setJumpServerId(server.jump_server_id ?? "");
    setTailscaleSsh(Boolean(server.tailscale_ssh));
    setAuthType(server.auth_type);
    setCredential("");
    setPassphrase("");
    setSelectedPasswordId("");
    setSelectedPrivateKeyId("");
    setSaveKey(false);
    setKeyName("");
    setSavePassword(false);
    setPasswordName("");
    setError(null);
    setConfirmResetHostKeys(false);
    setHostKeysError(null);

    let cancelled = false;
    setHostKeysLoading(true);
    void api
      .getServerHostKeys(server.id)
      .then((res) => {
        if (!cancelled) setHostKeys(res.hostKeys ?? []);
      })
      .catch(() => {
        if (!cancelled) {
          setHostKeys([]);
          setHostKeysError(t("hostKey.loadFailed"));
        }
      })
      .finally(() => {
        if (!cancelled) setHostKeysLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, server, t]);

  if (!open || !server) return null;

  const handleResetHostKeys = async () => {
    setResettingHostKeys(true);
    setHostKeysError(null);
    try {
      await api.resetServerHostKeys(server.id);
      setHostKeys([]);
      setConfirmResetHostKeys(false);
    } catch (err) {
      setHostKeysError(
        err instanceof Error ? err.message : t("hostKey.resetFailed"),
      );
    } finally {
      setResettingHostKeys(false);
    }
  };

  const effectiveTailscaleSsh =
    tailscaleSsh && isTailscaleNetworkMode(networkMode);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!isValidServerHost(host)) {
      setError(t("addServer.invalidHost"));
      return;
    }
    if (networkMode !== "direct" && !networkProfileId) {
      const msg = t("network.profileRequired");
      setProfileError(msg);
      setError(msg);
      document.getElementById("edit-network-profile")?.focus();
      return;
    }
    setProfileError(null);

    const trimmedCredential = credential.trim();
    const trimmedPassphrase = passphrase.trim();
    const useSavedPassword =
      !effectiveTailscaleSsh &&
      authType === "password" &&
      !trimmedCredential &&
      Boolean(selectedPasswordId);
    const useSavedKey =
      !effectiveTailscaleSsh &&
      authType === "private_key" &&
      !trimmedCredential &&
      Boolean(selectedPrivateKeyId);

    if (
      !effectiveTailscaleSsh &&
      authType !== server.auth_type &&
      !trimmedCredential &&
      !useSavedPassword &&
      !useSavedKey
    ) {
      setError(t("editServer.credentialRequiredOnAuthChange"));
      return;
    }
    if (
      !effectiveTailscaleSsh &&
      authType === "private_key" &&
      trimmedCredential &&
      privateKeyRequiresPassphrase(trimmedCredential, trimmedPassphrase)
    ) {
      setError(t("privateKey.passphraseRequired"));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const storedCredential =
        !effectiveTailscaleSsh &&
        !useSavedPassword &&
        !useSavedKey &&
        trimmedCredential
          ? authType === "private_key"
            ? serializePrivateKeyCredential(trimmedCredential, trimmedPassphrase)
            : trimmedCredential
          : undefined;

      await api.updateServer(server.id, {
        name,
        host,
        port: Number(port),
        username,
        auth_type: effectiveTailscaleSsh ? "password" : authType,
        ...(storedCredential ? { credential: storedCredential } : {}),
        ...(useSavedPassword ? { saved_password_id: selectedPasswordId } : {}),
        ...(useSavedKey ? { saved_private_key_id: selectedPrivateKeyId } : {}),
        ...(!effectiveTailscaleSsh &&
        !storedCredential &&
        !useSavedKey &&
        trimmedPassphrase
          ? { passphrase: trimmedPassphrase }
          : {}),
        network_mode: networkMode,
        network_profile_id: networkMode === "direct" ? null : networkProfileId,
        jump_server_id: jumpServerId || null,
        tailscale_ssh: effectiveTailscaleSsh,
      });
      if (!effectiveTailscaleSsh && authType === "private_key" && storedCredential) {
        await maybeSavePrivateKey(keyName, storedCredential, saveKey);
      } else if (!effectiveTailscaleSsh && authType === "password" && trimmedCredential) {
        await maybeSavePassword(passwordName, trimmedCredential, savePassword);
      }
      onOpenChange(false);
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("editServer.updateFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal className="max-w-lg" open={open} onOpenChange={onOpenChange}>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">{t("editServer.title")}</h2>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          {t("common.close")}
        </Button>
      </div>

      <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
        <div className="grid gap-2">
          <Label htmlFor="edit-name">{t("common.name")}</Label>
          <Input
            id="edit-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="edit-host">{t("addServer.host")}</Label>
            <Input
              id="edit-host"
              value={host}
              onChange={(event) => setHost(event.target.value)}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="edit-port">{t("addServer.port")}</Label>
            <Input
              id="edit-port"
              value={port}
              onChange={(event) => setPort(event.target.value)}
              required
            />
          </div>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="edit-username">{t("addServer.username")}</Label>
          <Input
            id="edit-username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
          />
        </div>
        <ServerNetworkFields
          idPrefix="edit"
          open={open}
          excludeServerId={server.id}
          networkMode={networkMode}
          onNetworkModeChange={(mode) => {
            setNetworkMode(mode);
            setProfileError(null);
          }}
          networkProfileId={networkProfileId}
          onNetworkProfileIdChange={(id) => {
            setNetworkProfileId(id);
            if (id) setProfileError(null);
          }}
          jumpServerId={jumpServerId}
          onJumpServerIdChange={setJumpServerId}
          tailscaleSsh={tailscaleSsh}
          onTailscaleSshChange={setTailscaleSsh}
          profileError={profileError}
        />

        {!effectiveTailscaleSsh && (
          <>
            <div className="grid gap-2">
              <Label>{t("addServer.authType")}</Label>
              <GlassTabs<"password" | "private_key">
                fullWidth
                size="sm"
                value={authType}
                onChange={setAuthType}
                aria-label={t("addServer.authType")}
                options={[
                  { value: "password", label: t("addServer.password") },
                  { value: "private_key", label: t("addServer.privateKey") },
                ]}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="edit-credential">
                {authType === "password"
                  ? t("addServer.password")
                  : t("addServer.privateKeyContent")}
              </Label>
              {authType === "password" ? (
                <PasswordField
                  id="edit-credential"
                  value={credential}
                  onChange={setCredential}
                  selectedPasswordId={selectedPasswordId}
                  onSelectedPasswordIdChange={setSelectedPasswordId}
                  savePassword={savePassword}
                  onSavePasswordChange={setSavePassword}
                  passwordName={passwordName}
                  onPasswordNameChange={setPasswordName}
                  placeholder={t("editServer.credentialPlaceholder")}
                />
              ) : (
                <PrivateKeyField
                  id="edit-credential"
                  value={credential}
                  onChange={setCredential}
                  selectedKeyId={selectedPrivateKeyId}
                  onSelectedKeyIdChange={setSelectedPrivateKeyId}
                  passphrase={passphrase}
                  onPassphraseChange={setPassphrase}
                  saveKey={saveKey}
                  onSaveKeyChange={setSaveKey}
                  keyName={keyName}
                  onKeyNameChange={setKeyName}
                  placeholder={t("editServer.credentialPlaceholder")}
                />
              )}
              <p className="text-[11px] text-[var(--color-muted-foreground)]">
                {t("editServer.credentialHint")}
              </p>
            </div>
          </>
        )}

        <div className="min-w-0 space-y-2.5 overflow-hidden rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-pill-bg)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-[var(--color-foreground)]">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--color-primary)]" />
              <span className="break-words">{t("hostKey.trustedSectionTitle")}</span>
            </div>
            {hostKeys.length > 0 && !confirmResetHostKeys && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="h-7 shrink-0 px-2.5 text-xs text-red-700 dark:text-red-300"
                onClick={() => setConfirmResetHostKeys(true)}
              >
                <RotateCcw className="h-3 w-3" />
                {t("hostKey.resetAction")}
              </Button>
            )}
          </div>

          {hostKeysLoading && (
            <p className="text-xs text-[var(--color-muted-foreground)]">
              {t("security.loading")}
            </p>
          )}

          {!hostKeysLoading && hostKeys.length === 0 && !hostKeysError && (
            <p className="text-xs text-[var(--color-muted-foreground)]">
              {t("hostKey.noTrustedKeys")}
            </p>
          )}

          {!hostKeysLoading && hostKeys.length > 0 && (
            <div className="space-y-2">
              {hostKeys.map((item) => (
                <div
                  key={item.id}
                  className="min-w-0 overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--glass-input-bg)] px-3 py-2.5 text-xs dark:border-[var(--glass-border)]"
                >
                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5">
                    <Badge className="max-w-full truncate font-mono text-[10px]">
                      {item.keyType}
                    </Badge>
                    <span className="break-words text-[11px] text-[var(--color-muted-foreground)]">
                      {item.trustSource} ·{" "}
                      {new Date(item.updatedAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="rounded-lg border border-[var(--glass-border)] bg-[var(--color-background)]/75 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed break-all select-all text-[var(--color-foreground)] dark:bg-[var(--color-background)]/55">
                    {item.fingerprint}
                  </div>
                </div>
              ))}
            </div>
          )}

          {confirmResetHostKeys && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-2.5 text-xs dark:border-red-400/45 dark:bg-red-500/16">
              <p className="mb-2 font-medium text-red-700 dark:text-red-300">
                {t("hostKey.resetConfirm")}
              </p>
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  className="h-7 text-xs"
                  disabled={resettingHostKeys}
                  onClick={() => setConfirmResetHostKeys(false)}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  className="h-7 text-xs"
                  disabled={resettingHostKeys}
                  onClick={() => void handleResetHostKeys()}
                >
                  {resettingHostKeys
                    ? t("hostKey.resetting")
                    : t("hostKey.confirmResetAction")}
                </Button>
              </div>
            </div>
          )}

          {hostKeysError && (
            <p className="text-xs text-[var(--color-destructive)]">
              {hostKeysError}
            </p>
          )}
        </div>

        {error && (
          <p className="text-sm text-[var(--color-destructive)]">{error}</p>
        )}

        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
          >
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? t("common.saving") : t("common.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
