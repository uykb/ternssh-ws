import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Cloud,
  Globe,
  KeyRound,
  Network,
  Pencil,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassSelect } from "@/components/ui/glass-select";
import { GlassSwitch } from "@/components/ui/glass-switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useI18n } from "@/i18n";
import { api, type Server } from "@/lib/api";
import {
  collectServersFromTree,
  createNetworkProfile,
  deleteNetworkProfile,
  isTailscaleNetworkMode,
  listNetworkProfiles,
  NETWORK_MODES,
  NETWORK_PROFILE_TYPES,
  updateNetworkProfile,
  type NetworkMode,
  type NetworkProfile,
  type NetworkProfileType,
} from "@/lib/network-profiles";

function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    params[name] !== undefined ? String(params[name]) : `{${name}}`,
  );
}

interface ProfileFormState {
  name: string;
  type: NetworkProfileType;
  tunnelUrl: string;
  clientId: string;
  bindingName: string;
  proxyHost: string;
  proxyPort: string;
  username: string;
  secret: string;
  clearSecret: boolean;
}

function emptyForm(type: NetworkProfileType = "cf_tunnel_ws"): ProfileFormState {
  return {
    name: "",
    type,
    tunnelUrl: "",
    clientId: "",
    bindingName: "",
    proxyHost: "",
    proxyPort: type === "tailscale_gateway" ? "1055" : "1080",
    username: "",
    secret: "",
    clearSecret: false,
  };
}

function formFromProfile(profile: NetworkProfile): ProfileFormState {
  const cfg = profile.config ?? {};
  return {
    name: profile.name,
    type: profile.type,
    tunnelUrl: typeof cfg.tunnelUrl === "string" ? cfg.tunnelUrl : "",
    clientId: typeof cfg.clientId === "string" ? cfg.clientId : "",
    bindingName: typeof cfg.bindingName === "string" ? cfg.bindingName : "",
    proxyHost: typeof cfg.proxyHost === "string" ? cfg.proxyHost : "",
    proxyPort:
      typeof cfg.proxyPort === "number" || typeof cfg.proxyPort === "string"
        ? String(cfg.proxyPort)
        : profile.type === "tailscale_gateway"
          ? "1055"
          : "1080",
    username: typeof cfg.username === "string" ? cfg.username : "",
    secret: "",
    clearSecret: false,
  };
}

function profileSummary(profile: NetworkProfile): string {
  const cfg = profile.config ?? {};
  if (profile.type === "cf_tunnel_ws") {
    const url = typeof cfg.tunnelUrl === "string" ? cfg.tunnelUrl : "";
    const clientId = typeof cfg.clientId === "string" ? cfg.clientId : "";
    return [url, clientId ? `ID: ${clientId}` : ""].filter(Boolean).join(" · ");
  }
  if (profile.type === "cf_vpc") {
    const binding = typeof cfg.bindingName === "string" ? cfg.bindingName : "";
    return binding ? `Binding: ${binding}` : "";
  }
  const host = typeof cfg.proxyHost === "string" ? cfg.proxyHost : "";
  const port = cfg.proxyPort !== undefined ? String(cfg.proxyPort) : "";
  const user = typeof cfg.username === "string" ? cfg.username : "";
  const endpoint = host && port ? `${host}:${port}` : host;
  return user ? `${user}@${endpoint}` : endpoint;
}

function ProfileTypeIcon({ type }: { type: NetworkProfileType }) {
  if (type === "cf_tunnel_ws") {
    return <Cloud className="h-4 w-4 text-[var(--color-primary)]" />;
  }
  if (type === "cf_vpc") {
    return <Shield className="h-4 w-4 text-[var(--color-primary)]" />;
  }
  if (type === "tailscale_gateway") {
    return <Network className="h-4 w-4 text-[var(--color-primary)]" />;
  }
  return <Globe className="h-4 w-4 text-[var(--color-primary)]" />;
}

export function NetworkProfilesSection() {
  const { t, locale } = useI18n();
  const tf = useCallback(
    (
      key: string,
      zhFallback: string,
      enFallback: string,
      params?: Record<string, string | number>,
    ) => {
      const translated = t(key, params);
      if (translated !== key) return translated;
      return interpolate(locale === "zh" ? zhFallback : enFallback, params);
    },
    [locale, t],
  );

  const [profiles, setProfiles] = useState<NetworkProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingProfile, setEditingProfile] = useState<NetworkProfile | null>(null);
  const [form, setForm] = useState<ProfileFormState>(() => emptyForm());
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadProfiles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await listNetworkProfiles();
      setProfiles(list);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tf(
              "network.loadFailed",
              "加载网络通道失败",
              "Failed to load network profiles",
            ),
      );
    } finally {
      setLoading(false);
    }
  }, [tf]);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const typeLabel = (type: NetworkProfileType) => {
    switch (type) {
      case "cf_tunnel_ws":
        return tf(
          "network.modes.cf_tunnel_ws",
          "Cloudflare Tunnel (WS)",
          "Cloudflare Tunnel (WS)",
        );
      case "cf_vpc":
        return tf(
          "network.modes.cf_vpc",
          "Cloudflare Workers VPC",
          "Cloudflare Workers VPC",
        );
      case "socks5":
        return tf(
          "network.modes.socks5",
          "SOCKS5 代理 (Tailscale)",
          "SOCKS5 Proxy (Tailscale)",
        );
      case "tailscale_gateway":
        return tf(
          "network.modes.tailscale_gateway",
          "Tailscale 网关",
          "Tailscale Gateway",
        );
    }
  };

  const openCreateForm = () => {
    setEditingProfile(null);
    setForm(emptyForm("cf_tunnel_ws"));
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (profile: NetworkProfile) => {
    setEditingProfile(profile);
    setForm(formFromProfile(profile));
    setFormError(null);
    setConfirmDeleteId(null);
    setFormOpen(true);
  };

  const handleTypeChange = (nextType: NetworkProfileType) => {
    setForm((current) => ({
      ...current,
      type: nextType,
      proxyPort:
        current.proxyPort ||
        (nextType === "tailscale_gateway" ? "1055" : "1080"),
    }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const trimmedName = form.name.trim();
    if (!trimmedName) return;

    let config: Record<string, unknown>;
    const trimmedSecret = form.secret.trim();

    if (form.type === "cf_tunnel_ws") {
      const tunnelUrl = form.tunnelUrl.trim();
      const clientId = form.clientId.trim();
      if (!/^(https?|wss?):\/\/.+/i.test(tunnelUrl)) {
        setFormError(
          tf(
            "network.invalidUrl",
            "请输入有效的 http(s):// 或 ws(s):// 地址",
            "Please enter a valid http(s):// or ws(s):// URL",
          ),
        );
        return;
      }
      if (!editingProfile && !trimmedSecret) {
        setFormError(
          tf(
            "network.secretRequired",
            "新建 Cloudflare Tunnel 通道时必须填写 Client Secret",
            "Client Secret is required for a new Cloudflare Tunnel profile",
          ),
        );
        return;
      }
      config = { tunnelUrl, clientId };
    } else if (form.type === "cf_vpc") {
      config = { bindingName: form.bindingName.trim() };
    } else {
      const portNum = Number(form.proxyPort);
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
        setFormError(
          tf(
            "network.invalidPort",
            "请输入有效的端口号（1–65535）",
            "Please enter a valid port number (1–65535)",
          ),
        );
        return;
      }
      const username = form.username.trim();
      config = {
        proxyHost: form.proxyHost.trim(),
        proxyPort: portNum,
        ...(username ? { username } : {}),
      };
    }

    setSaving(true);
    try {
      if (editingProfile) {
        const updated = await updateNetworkProfile(editingProfile.id, {
          name: trimmedName,
          type: form.type,
          config,
          ...(trimmedSecret ? { secret: trimmedSecret } : {}),
          ...(form.clearSecret && !trimmedSecret ? { clearSecret: true } : {}),
        });
        setProfiles((current) =>
          current.map((item) => (item.id === updated.id ? updated : item)),
        );
      } else {
        const created = await createNetworkProfile({
          name: trimmedName,
          type: form.type,
          config,
          ...(trimmedSecret ? { secret: trimmedSecret } : {}),
        });
        setProfiles((current) => [created, ...current]);
      }
      setFormOpen(false);
      setEditingProfile(null);
    } catch (err) {
      setFormError(
        err instanceof Error
          ? err.message
          : tf(
              "network.saveFailed",
              "保存网络通道失败",
              "Failed to save network profile",
            ),
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    setError(null);
    try {
      await deleteNetworkProfile(id);
      setProfiles((current) => current.filter((item) => item.id !== id));
      setConfirmDeleteId(null);
      if (editingProfile?.id === id) {
        setFormOpen(false);
        setEditingProfile(null);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tf(
              "network.deleteFailed",
              "删除网络通道失败",
              "Failed to delete network profile",
            ),
      );
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">
            {tf("header.settingsNetwork", "网络通道", "Network")}
          </h3>
          <p className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
            {tf(
              "header.settingsNetworkHint",
              "管理 Cloudflare Tunnel、Workers VPC、SOCKS5 与 Tailscale 私有网络通道",
              "Manage Cloudflare Tunnel, Workers VPC, SOCKS5, and Tailscale private network profiles",
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="icon-sm"
            aria-label={t("common.refresh")}
            disabled={loading}
            onClick={() => void loadProfiles()}
          >
            <RefreshCw className={loading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"} />
          </Button>
          {!formOpen && (
            <Button type="button" size="sm" onClick={openCreateForm}>
              <Plus className="h-3.5 w-3.5" />
              {tf("network.addProfile", "新建通道", "New Profile")}
            </Button>
          )}
        </div>
      </div>

      {formOpen && (
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="space-y-3.5 rounded-2xl border border-[var(--glass-border-strong)] bg-[var(--glass-pill-bg)] p-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-[var(--color-foreground)]">
              {editingProfile
                ? tf("network.editProfile", "编辑通道", "Edit Profile")
                : tf("network.addProfile", "新建通道", "New Profile")}
            </h4>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2.5 text-xs"
              onClick={() => {
                setFormOpen(false);
                setEditingProfile(null);
              }}
            >
              {t("common.cancel")}
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="np-name">
                {tf("network.profileName", "通道名称", "Profile Name")}
              </Label>
              <Input
                id="np-name"
                value={form.name}
                placeholder={tf(
                  "network.profileNamePlaceholder",
                  "例如：生产环境 Tailscale 网关",
                  "e.g. Prod Tailscale Gateway",
                )}
                onChange={(event) =>
                  setForm((c) => ({ ...c, name: event.target.value }))
                }
                required
              />
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="np-type">
                {tf("network.profileType", "通道类型", "Channel Type")}
              </Label>
              <GlassSelect
                id="np-type"
                value={form.type}
                onChange={(event) =>
                  handleTypeChange(event.target.value as NetworkProfileType)
                }
              >
                {NETWORK_PROFILE_TYPES.map((item) => (
                  <option key={item} value={item}>
                    {typeLabel(item)}
                  </option>
                ))}
              </GlassSelect>
            </div>
          </div>

          {form.type === "cf_tunnel_ws" && (
            <div className="space-y-3">
              <div className="grid gap-1.5">
                <Label htmlFor="np-tunnel-url">
                  {tf("network.tunnelUrl", "Tunnel WebSocket URL", "Tunnel WebSocket URL")}
                </Label>
                <Input
                  id="np-tunnel-url"
                  value={form.tunnelUrl}
                  placeholder={tf(
                    "network.tunnelUrlPlaceholder",
                    "https://ssh-tunnel.example.com",
                    "https://ssh-tunnel.example.com",
                  )}
                  onChange={(event) =>
                    setForm((c) => ({ ...c, tunnelUrl: event.target.value }))
                  }
                  required
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="np-client-id">
                    {tf("network.clientId", "CF-Access-Client-Id", "CF-Access-Client-Id")}
                  </Label>
                  <Input
                    id="np-client-id"
                    value={form.clientId}
                    placeholder={tf(
                      "network.clientIdPlaceholder",
                      "输入 Service Token Client ID",
                      "Enter Service Token Client ID",
                    )}
                    onChange={(event) =>
                      setForm((c) => ({ ...c, clientId: event.target.value }))
                    }
                    required
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="np-client-secret">
                    {tf(
                      "network.clientSecret",
                      "CF-Access-Client-Secret",
                      "CF-Access-Client-Secret",
                    )}
                  </Label>
                  <Input
                    id="np-client-secret"
                    type="password"
                    autoComplete="new-password"
                    value={form.secret}
                    placeholder={
                      editingProfile?.hasSecret
                        ? editingProfile.secretMasked || "••••••••"
                        : tf(
                            "network.clientSecretPlaceholder",
                            "输入 Service Token Client Secret",
                            "Enter Service Token Client Secret",
                          )
                    }
                    onChange={(event) =>
                      setForm((c) => ({
                        ...c,
                        secret: event.target.value,
                        clearSecret: false,
                      }))
                    }
                    required={!editingProfile}
                  />
                </div>
              </div>
              {editingProfile?.hasSecret && (
                <p className="text-[11px] text-[var(--color-muted-foreground)]">
                  {tf(
                    "network.secretKeepHint",
                    "留空表示保持当前已保存的密钥不变",
                    "Leave blank to keep the currently saved secret",
                  )}
                </p>
              )}
            </div>
          )}

          {form.type === "cf_vpc" && (
            <div className="grid gap-1.5">
              <Label htmlFor="np-binding-name">
                {tf(
                  "network.bindingName",
                  "Workers VPC 绑定名称",
                  "Workers VPC Binding Name",
                )}
              </Label>
              <Input
                id="np-binding-name"
                value={form.bindingName}
                placeholder={tf(
                  "network.bindingNamePlaceholder",
                  "例如：VPC_SOCKET",
                  "e.g. VPC_SOCKET",
                )}
                onChange={(event) =>
                  setForm((c) => ({ ...c, bindingName: event.target.value }))
                }
                required
              />
              <p className="text-[11px] text-[var(--color-muted-foreground)]">
                {tf(
                  "network.bindingNameHint",
                  "对应 wrangler.toml 中配置的 Cloudflare Workers VPC Service 绑定名",
                  "Matches the Cloudflare Workers VPC Service binding name in wrangler.toml",
                )}
              </p>
            </div>
          )}

          {(form.type === "socks5" || form.type === "tailscale_gateway") && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label htmlFor="np-proxy-host">
                    {tf("network.proxyHost", "代理主机", "Proxy Host")}
                  </Label>
                  <Input
                    id="np-proxy-host"
                    value={form.proxyHost}
                    placeholder={tf(
                      "network.proxyHostPlaceholder",
                      "例如：127.0.0.1 或 tailscale-gw.internal",
                      "e.g. 127.0.0.1 or tailscale-gw.internal",
                    )}
                    onChange={(event) =>
                      setForm((c) => ({ ...c, proxyHost: event.target.value }))
                    }
                    required
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="np-proxy-port">
                    {tf("network.proxyPort", "代理端口", "Proxy Port")}
                  </Label>
                  <Input
                    id="np-proxy-port"
                    type="number"
                    min={1}
                    max={65535}
                    value={form.proxyPort}
                    onChange={(event) =>
                      setForm((c) => ({ ...c, proxyPort: event.target.value }))
                    }
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="np-proxy-user">
                    {tf(
                      "network.proxyUsername",
                      "代理用户名（可选）",
                      "Proxy Username (Optional)",
                    )}
                  </Label>
                  <Input
                    id="np-proxy-user"
                    value={form.username}
                    onChange={(event) =>
                      setForm((c) => ({ ...c, username: event.target.value }))
                    }
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="np-proxy-pass">
                    {tf(
                      "network.proxyPassword",
                      "代理密码（可选）",
                      "Proxy Password (Optional)",
                    )}
                  </Label>
                  <Input
                    id="np-proxy-pass"
                    type="password"
                    autoComplete="new-password"
                    value={form.secret}
                    placeholder={
                      editingProfile?.hasSecret && !form.clearSecret
                        ? editingProfile.secretMasked || "••••••••"
                        : ""
                    }
                    disabled={form.clearSecret}
                    onChange={(event) =>
                      setForm((c) => ({ ...c, secret: event.target.value }))
                    }
                  />
                </div>
              </div>

              {editingProfile?.hasSecret && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] px-3 py-2">
                  <span className="text-xs text-[var(--color-muted-foreground)]">
                    {tf(
                      "network.clearSecret",
                      "清除已保存密钥",
                      "Clear saved secret",
                    )}
                  </span>
                  <GlassSwitch
                    size="sm"
                    checked={form.clearSecret}
                    onChange={(checked) =>
                      setForm((c) => ({
                        ...c,
                        clearSecret: checked,
                        secret: checked ? "" : c.secret,
                      }))
                    }
                    aria-label={tf(
                      "network.clearSecret",
                      "清除已保存密钥",
                      "Clear saved secret",
                    )}
                  />
                </div>
              )}
            </div>
          )}

          {formError && (
            <p className="text-xs text-[var(--color-destructive)]">{formError}</p>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={saving}
              onClick={() => {
                setFormOpen(false);
                setEditingProfile(null);
              }}
            >
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={saving}>
              {saving ? t("common.saving") : t("common.save")}
            </Button>
          </div>
        </form>
      )}

      {error && (
        <p className="text-xs text-[var(--color-destructive)]">{error}</p>
      )}

      {loading ? (
        <p className="text-sm text-[var(--color-muted-foreground)]">
          {tf("network.loading", "正在加载网络通道…", "Loading network profiles...")}
        </p>
      ) : profiles.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--glass-border)] bg-[var(--glass-pill-bg)]/50 px-4 py-6 text-center text-xs text-[var(--color-muted-foreground)]">
          {tf(
            "network.emptyProfiles",
            "尚未配置任何私有网络通道。点击「新建通道」添加 Tunnel、VPC 或 Tailscale 网关。",
            'No network profiles yet. Click "New Profile" to add a Tunnel, VPC, or Tailscale gateway.',
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {profiles.map((profile) => {
            const summary = profileSummary(profile);
            const isConfirming = confirmDeleteId === profile.id;
            return (
              <div
                key={profile.id}
                className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-pill-bg)] p-3.5 transition-colors"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)]">
                      <ProfileTypeIcon type={profile.type} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-[var(--color-foreground)]">
                          {profile.name}
                        </span>
                        <Badge>{typeLabel(profile.type)}</Badge>
                        {profile.hasSecret && (
                          <Badge className="gap-1 text-[10px] text-[var(--color-muted-foreground)]">
                            <KeyRound className="h-2.5 w-2.5" />
                            {profile.secretMasked ||
                              tf("network.secretSaved", "已保存密钥", "Secret saved")}
                          </Badge>
                        )}
                      </div>
                      {summary && (
                        <p className="mt-1 truncate font-mono text-[11px] text-[var(--color-muted-foreground)]">
                          {summary}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("common.edit")}
                      onClick={() => openEditForm(profile)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="text-[var(--color-destructive)]"
                      aria-label={t("common.delete")}
                      onClick={() =>
                        setConfirmDeleteId(isConfirming ? null : profile.id)
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>

                {isConfirming && (
                  <div className="mt-3 rounded-xl border border-[var(--color-destructive)]/35 bg-[var(--color-destructive)]/10 p-2.5 text-xs">
                    <p className="mb-2 text-[var(--color-destructive)]">
                      {tf(
                        "network.deleteConfirm",
                        "确定要删除网络通道「{name}」吗？关联该通道的服务器将无法通过此通道连接。",
                        'Delete network profile "{name}"? Servers referencing this profile will no longer be able to connect through it.',
                        { name: profile.name },
                      )}
                    </p>
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={deletingId === profile.id}
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        {t("common.cancel")}
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="h-7 text-xs"
                        disabled={deletingId === profile.id}
                        onClick={() => void handleDelete(profile.id)}
                      >
                        {t("common.delete")}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

export interface ServerNetworkFieldsProps {
  idPrefix: string;
  open: boolean;
  excludeServerId?: string;
  networkMode: NetworkMode;
  onNetworkModeChange: (mode: NetworkMode) => void;
  networkProfileId: string;
  onNetworkProfileIdChange: (profileId: string) => void;
  jumpServerId: string;
  onJumpServerIdChange: (serverId: string) => void;
  tailscaleSsh: boolean;
  onTailscaleSshChange: (enabled: boolean) => void;
  profileError?: string | null;
}

export function ServerNetworkFields({
  idPrefix,
  open,
  excludeServerId,
  networkMode,
  onNetworkModeChange,
  networkProfileId,
  onNetworkProfileIdChange,
  jumpServerId,
  onJumpServerIdChange,
  tailscaleSsh,
  onTailscaleSshChange,
  profileError,
}: ServerNetworkFieldsProps) {
  const { t, locale } = useI18n();
  const tf = useCallback(
    (key: string, zhFallback: string, enFallback: string) => {
      const translated = t(key);
      if (translated !== key) return translated;
      return locale === "zh" ? zhFallback : enFallback;
    },
    [locale, t],
  );

  const [profiles, setProfiles] = useState<NetworkProfile[]>([]);
  const [servers, setServers] = useState<Server[]>([]);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const userClearedProfileRef = useRef(false);

  useEffect(() => {
    if (!open) {
      setLoaded(false);
      userClearedProfileRef.current = false;
      return;
    }
    let cancelled = false;
    setLoading(true);
    void Promise.all([
      listNetworkProfiles().catch(() => [] as NetworkProfile[]),
      api
        .getServerTree()
        .then((res) => collectServersFromTree(res.tree ?? []))
        .catch(() => [] as Server[]),
    ])
      .then(([loadedProfiles, loadedServers]) => {
        if (cancelled) return;
        setProfiles(loadedProfiles);
        setServers(loadedServers);
        setLoaded(true);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const matchingProfiles = useMemo(
    () =>
      networkMode === "direct"
        ? []
        : profiles.filter((profile) => profile.type === networkMode),
    [networkMode, profiles],
  );

  useEffect(() => {
    if (!open || !loaded || networkMode === "direct") return;
    const isCurrentValid =
      Boolean(networkProfileId) &&
      matchingProfiles.some((item) => item.id === networkProfileId);

    if (networkProfileId && !isCurrentValid) {
      onNetworkProfileIdChange(
        matchingProfiles.length === 1 ? matchingProfiles[0].id : "",
      );
      return;
    }

    if (
      !networkProfileId &&
      matchingProfiles.length === 1 &&
      !userClearedProfileRef.current
    ) {
      onNetworkProfileIdChange(matchingProfiles[0].id);
    }
  }, [
    loaded,
    matchingProfiles,
    networkMode,
    networkProfileId,
    onNetworkProfileIdChange,
    open,
  ]);

  const jumpCandidates = useMemo(
    () => servers.filter((item) => item.id !== excludeServerId),
    [excludeServerId, servers],
  );

  const modeLabel = (mode: NetworkMode) => {
    switch (mode) {
      case "direct":
        return tf("network.modes.direct", "直连 (Direct TCP)", "Direct TCP");
      case "cf_tunnel_ws":
        return tf(
          "network.modes.cf_tunnel_ws",
          "Cloudflare Tunnel (WS)",
          "Cloudflare Tunnel (WS)",
        );
      case "cf_vpc":
        return tf(
          "network.modes.cf_vpc",
          "Cloudflare Workers VPC",
          "Cloudflare Workers VPC",
        );
      case "socks5":
        return tf(
          "network.modes.socks5",
          "SOCKS5 代理 (Tailscale)",
          "SOCKS5 Proxy (Tailscale)",
        );
      case "tailscale_gateway":
        return tf(
          "network.modes.tailscale_gateway",
          "Tailscale 网关",
          "Tailscale Gateway",
        );
    }
  };

  const handleModeChange = (nextMode: NetworkMode) => {
    userClearedProfileRef.current = false;
    onNetworkModeChange(nextMode);
    if (nextMode === "direct") {
      onNetworkProfileIdChange("");
      onTailscaleSshChange(false);
      return;
    }
    const nextMatches = profiles.filter((item) => item.type === nextMode);
    if (!nextMatches.some((item) => item.id === networkProfileId)) {
      onNetworkProfileIdChange(
        nextMatches.length === 1 ? nextMatches[0].id : "",
      );
    }
    if (!isTailscaleNetworkMode(nextMode)) {
      onTailscaleSshChange(false);
    }
  };

  const showTailscaleSwitch = isTailscaleNetworkMode(networkMode);

  return (
    <div className="space-y-3 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-pill-bg)] p-3.5">
      <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--color-foreground)]">
        <Network className="h-3.5 w-3.5 text-[var(--color-primary)]" />
        <span>
          {tf("network.sectionTitle", "网络连接与跳板机", "Network & Jump Host")}
        </span>
      </div>

      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-network-mode`}>
          {tf("network.networkMode", "连接通道", "Network Mode")}
        </Label>
        <GlassSelect
          id={`${idPrefix}-network-mode`}
          value={networkMode}
          onChange={(event) =>
            handleModeChange(event.target.value as NetworkMode)
          }
        >
          {NETWORK_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {modeLabel(mode)}
            </option>
          ))}
        </GlassSelect>
      </div>

      {networkMode !== "direct" && (
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-network-profile`}>
            {tf("network.networkProfile", "网络通道 Profile", "Network Profile")}
          </Label>
          {matchingProfiles.length > 0 ? (
            <>
              <GlassSelect
                id={`${idPrefix}-network-profile`}
                value={networkProfileId}
                aria-invalid={Boolean(profileError)}
                className={
                  profileError
                    ? "border-[var(--color-destructive)] focus:border-[var(--color-destructive)]"
                    : undefined
                }
                onChange={(event) => {
                  const nextValue = event.target.value;
                  userClearedProfileRef.current = !nextValue;
                  onNetworkProfileIdChange(nextValue);
                }}
              >
                <option value="">
                  {tf("network.selectProfile", "请选择网络通道…", "Select a network profile...")}
                </option>
                {matchingProfiles.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </GlassSelect>
              {profileError ? (
                <p
                  role="alert"
                  className="text-[11px] font-medium text-red-700 dark:text-red-300"
                >
                  {profileError}
                </p>
              ) : (
                !networkProfileId && (
                  <p className="text-[11px] text-amber-800 dark:text-amber-300">
                    {tf(
                      "network.profileRequired",
                      "非直连模式必须选择一个网络通道 Profile",
                      "A network profile is required for non-direct network modes",
                    )}
                  </p>
                )
              )}
            </>
          ) : (
            <p
              role={profileError ? "alert" : undefined}
              className={
                profileError
                  ? "rounded-xl border border-dashed border-red-500/50 bg-red-500/10 px-3 py-2 text-[11px] font-medium text-red-700 dark:border-red-400/50 dark:bg-red-500/15 dark:text-red-300"
                  : "rounded-xl border border-dashed border-[var(--glass-border)] bg-[var(--glass-input-bg)] px-3 py-2 text-[11px] text-[var(--color-muted-foreground)]"
              }
            >
              {loading
                ? tf("network.loading", "正在加载网络通道…", "Loading network profiles...")
                : tf(
                    "network.noMatchingProfiles",
                    "暂无该类型的网络通道，请先前往「设置 → 网络通道」新建。",
                    "No profiles of this type yet. Create one in Settings → Network first.",
                  )}
            </p>
          )}
        </div>
      )}

      {showTailscaleSwitch && (
        <div className="flex items-start justify-between gap-3 rounded-xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] px-3 py-2.5">
          <div className="min-w-0">
            <Label
              htmlFor={`${idPrefix}-tailscale-ssh`}
              className="text-xs font-medium text-[var(--color-foreground)]"
            >
              {tf(
                "network.tailscaleSsh",
                "启用 Tailscale SSH 无密认证",
                "Enable Tailscale SSH (Passwordless)",
              )}
            </Label>
            <p className="mt-0.5 text-[11px] text-[var(--color-muted-foreground)]">
              {tf(
                "network.tailscaleSshHint",
                "开启后将通过 Tailscale SSH none 认证登录，无需填写 SSH 密码或私钥。",
                'Authenticates via Tailscale SSH "none" method without requiring an SSH password or private key.',
              )}
            </p>
          </div>
          <GlassSwitch
            id={`${idPrefix}-tailscale-ssh`}
            size="sm"
            checked={tailscaleSsh}
            onChange={onTailscaleSshChange}
            aria-label={tf(
              "network.tailscaleSsh",
              "启用 Tailscale SSH 无密认证",
              "Enable Tailscale SSH (Passwordless)",
            )}
          />
        </div>
      )}

      <div className="grid gap-1.5">
        <Label htmlFor={`${idPrefix}-jump-server`}>
          {tf("network.jumpServer", "跳板机 (ProxyJump)", "Jump Host (ProxyJump)")}
        </Label>
        <GlassSelect
          id={`${idPrefix}-jump-server`}
          value={jumpServerId}
          onChange={(event) => onJumpServerIdChange(event.target.value)}
        >
          <option value="">
            {tf("network.noJumpServer", "不使用跳板机", "No Jump Host")}
          </option>
          {jumpCandidates.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.username}@{item.host}:{item.port})
            </option>
          ))}
        </GlassSelect>
      </div>
    </div>
  );
}
