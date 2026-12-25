import { useEffect, useState } from "react";
import { Modal } from "@/components/Modal";
import { ServerNetworkFields } from "@/components/NetworkProfilesSection";
import { PrivateKeyField } from "@/components/PrivateKeyField";
import { PasswordField } from "@/components/PasswordField";
import { Button } from "@/components/ui/button";
import { GlassTabs } from "@/components/ui/glass-tabs";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/i18n";
import { api, type NetworkMode, type Server } from "@/lib/api";
import { isTailscaleNetworkMode } from "@/lib/network-profiles";
import { maybeSavePrivateKey } from "@/lib/saved-private-keys";
import { maybeSavePassword } from "@/lib/saved-passwords";
import {
  privateKeyRequiresPassphrase,
  serializePrivateKeyCredential,
} from "@/lib/private-key-credential";
import { isValidServerHost } from "@/lib/validate-host";

interface CopyServerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  source: Server | null;
  onCopied: () => Promise<void>;
}

export function CopyServerDialog({
  open,
  onOpenChange,
  source,
  onCopied,
}: CopyServerDialogProps) {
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

  useEffect(() => {
    if (!open || !source) return;
    setName(`${source.name}${t("copyServer.nameSuffix")}`);
    setHost(source.host);
    setPort(String(source.port));
    setUsername(source.username);
    setNetworkMode(source.network_mode ?? "direct");
    setNetworkProfileId(source.network_profile_id ?? "");
    setProfileError(null);
    setJumpServerId(source.jump_server_id ?? "");
    setTailscaleSsh(Boolean(source.tailscale_ssh));
    setAuthType(source.auth_type);
    setCredential("");
    setPassphrase("");
    setSelectedPasswordId("");
    setSelectedPrivateKeyId("");
    setSaveKey(false);
    setKeyName("");
    setSavePassword(false);
    setPasswordName("");
    setError(null);
  }, [open, source, t]);

  if (!open || !source) return null;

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
      document.getElementById("copy-network-profile")?.focus();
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
      authType === "private_key" &&
      !useSavedKey &&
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
      await api.copyServer(source.id, {
        name,
        host,
        port: Number(port),
        username,
        auth_type: effectiveTailscaleSsh ? "password" : authType,
        group_id: source.group_id,
        ...(storedCredential ? { credential: storedCredential } : {}),
        ...(useSavedPassword ? { saved_password_id: selectedPasswordId } : {}),
        ...(useSavedKey ? { saved_private_key_id: selectedPrivateKeyId } : {}),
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
      await onCopied();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("copyServer.createFailed"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal className="max-w-lg" open={open} onOpenChange={onOpenChange}>
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-lg font-semibold">{t("copyServer.title")}</h2>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          {t("common.close")}
        </Button>
      </div>

      <form className="space-y-4" onSubmit={(event) => void handleSubmit(event)}>
        <div className="grid gap-2">
          <Label htmlFor="copy-name">{t("common.name")}</Label>
          <Input
            id="copy-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
          />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="grid gap-2 sm:col-span-2">
            <Label htmlFor="copy-host">{t("addServer.host")}</Label>
            <Input
              id="copy-host"
              value={host}
              onChange={(event) => setHost(event.target.value)}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="copy-port">{t("addServer.port")}</Label>
            <Input
              id="copy-port"
              value={port}
              onChange={(event) => setPort(event.target.value)}
              required
            />
          </div>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="copy-username">{t("addServer.username")}</Label>
          <Input
            id="copy-username"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
          />
        </div>
        <ServerNetworkFields
          idPrefix="copy"
          open={open}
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
              <Label htmlFor="copy-credential">
                {authType === "password"
                  ? t("addServer.password")
                  : t("addServer.privateKeyContent")}
              </Label>
              {authType === "password" ? (
                <PasswordField
                  id="copy-credential"
                  value={credential}
                  onChange={setCredential}
                  selectedPasswordId={selectedPasswordId}
                  onSelectedPasswordIdChange={setSelectedPasswordId}
                  savePassword={savePassword}
                  onSavePasswordChange={setSavePassword}
                  passwordName={passwordName}
                  onPasswordNameChange={setPasswordName}
                  placeholder={t("copyServer.credentialPlaceholder")}
                />
              ) : (
                <PrivateKeyField
                  id="copy-credential"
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
                  placeholder={t("copyServer.credentialPlaceholder")}
                />
              )}
              <p className="text-[11px] text-[var(--color-muted-foreground)]">
                {t("copyServer.credentialHint")}
              </p>
            </div>
          </>
        )}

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
