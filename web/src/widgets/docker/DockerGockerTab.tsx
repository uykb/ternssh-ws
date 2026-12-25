import { useEffect, useState } from "react";
import {
  CheckCircle2,
  Copy,
  Play,
  RefreshCw,
  RotateCw,
  Settings,
  Square,
  TerminalSquare,
  Undo2,
} from "lucide-react";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassSelect } from "@/components/ui/glass-select";
import { GlassSwitch } from "@/components/ui/glass-switch";
import { Input } from "@/components/ui/input";
import { useT } from "@/i18n";
import {
  fetchGockerApps,
  fetchGockerBootstrapPreview,
  fetchGockerConnection,
  runGockerAppAction,
  saveGockerConnection,
  testGockerConnection,
  type GockerAppSummary,
  type GockerConnection,
} from "@/lib/gocker-api";
import { listNetworkProfiles, type NetworkProfile } from "@/lib/network-profiles";

interface DockerGockerTabProps {
  serverId: string;
  sessionId: string | null;
  onFeedback: (kind: "info" | "error", text: string) => void;
}

export function DockerGockerTab({
  serverId,
  sessionId,
  onFeedback,
}: DockerGockerTabProps) {
  const t = useT();
  const [conn, setConn] = useState<GockerConnection | null>(null);
  const [encryptionEnabled, setEncryptionEnabled] = useState(true);
  const [profiles, setProfiles] = useState<NetworkProfile[]>([]);
  const [apps, setApps] = useState<GockerAppSummary[]>([]);
  const [loadingApps, setLoadingApps] = useState(false);

  // Config modal
  const [configOpen, setConfigOpen] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [mode, setMode] = useState<"cli" | "http">("cli");
  const [endpointUrl, setEndpointUrl] = useState("http://127.0.0.1:8080");
  const [apiToken, setApiToken] = useState("");
  const [networkProfileId, setNetworkProfileId] = useState("");
  const [saving, setSaving] = useState(false);

  // Bootstrap preview modal
  const [bootstrapOpen, setBootstrapOpen] = useState(false);
  const [bootstrapScript, setBootstrapScript] = useState("");
  const [bootstrapNotes, setBootstrapNotes] = useState<string[]>([]);

  const loadConnection = () => {
    void fetchGockerConnection(serverId)
      .then((res) => {
        setEncryptionEnabled(res.encryptionEnabled);
        setConn(res.connection);
        if (res.connection) {
          setEnabled(res.connection.enabled);
          setMode(res.connection.mode);
          setEndpointUrl(res.connection.endpointUrl);
          setNetworkProfileId(res.connection.networkProfileId ?? "");
        }
      })
      .catch((err) =>
        onFeedback("error", err instanceof Error ? err.message : String(err)),
      );
  };

  const loadApps = () => {
    if (!conn?.enabled) return;
    setLoadingApps(true);
    void fetchGockerApps(serverId, sessionId)
      .then((res) => setApps(res.apps))
      .catch((err) =>
        onFeedback("error", err instanceof Error ? err.message : String(err)),
      )
      .finally(() => setLoadingApps(false));
  };

  useEffect(() => {
    loadConnection();
    void listNetworkProfiles()
      .then((res) => setProfiles(res))
      .catch(() => setProfiles([]));
  }, [serverId]);

  useEffect(() => {
    if (conn?.enabled) {
      loadApps();
    } else {
      setApps([]);
    }
  }, [conn?.enabled, conn?.updatedAt, sessionId]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const saved = await saveGockerConnection(serverId, {
        enabled,
        mode,
        endpointUrl: endpointUrl.trim(),
        apiToken: apiToken.trim() || undefined,
        networkProfileId: networkProfileId || null,
      });
      setConn(saved);
      setApiToken("");
      setConfigOpen(false);
      onFeedback("info", t("gocker.saved"));
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    try {
      const res = await testGockerConnection(serverId, sessionId);
      onFeedback(
        "info",
        t("gocker.connectedOk", { version: res.version ?? "ok" }),
      );
      loadConnection();
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleAppAction = async (
    appId: string,
    action: "deploy" | "start" | "stop" | "restart" | "rollback",
  ) => {
    try {
      await runGockerAppAction(serverId, appId, { sessionId, action });
      onFeedback("info", `${appId}: ${action}`);
      loadApps();
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    }
  };

  const openBootstrap = async () => {
    setBootstrapOpen(true);
    try {
      const res = await fetchGockerBootstrapPreview();
      setBootstrapScript(res.script);
      setBootstrapNotes(res.securityNotes);
    } catch (err) {
      onFeedback("error", err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2">
        <div className="flex items-center gap-2 text-xs">
          <Badge>{conn?.enabled ? conn.mode.toUpperCase() : t("gocker.disabled")}</Badge>
          {conn?.lastSeenVersion && (
            <span className="font-mono text-[10px] text-[var(--color-muted-foreground)]">
              {conn.lastSeenVersion}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="secondary" onClick={() => void openBootstrap()}>
            <TerminalSquare className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("gocker.installScript")}</span>
          </Button>
          <Button size="sm" variant="secondary" onClick={() => setConfigOpen(true)}>
            <Settings className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{t("common.settings")}</span>
          </Button>
          {conn?.enabled && (
            <>
              <Button size="sm" variant="secondary" onClick={() => void handleTest()}>
                <CheckCircle2 className="h-3.5 w-3.5" />
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={loadingApps}
                onClick={loadApps}
              >
                <RefreshCw
                  className={loadingApps ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"}
                />
              </Button>
            </>
          )}
        </div>
      </div>

      {!conn?.enabled ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-6 text-center text-xs text-[var(--color-muted-foreground)]">
          <p className="max-w-sm leading-relaxed">{t("gocker.intro")}</p>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="secondary" onClick={() => setConfigOpen(true)}>
              <Settings className="h-3.5 w-3.5" />
              <span>{t("gocker.configure")}</span>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void openBootstrap()}>
              <span>{t("gocker.installScript")}</span>
            </Button>
          </div>
        </div>
      ) : apps.length === 0 ? (
        <div className="flex flex-1 items-center justify-center p-4 text-xs text-[var(--color-muted-foreground)]">
          {loadingApps ? t("status.collecting") : t("gocker.noApps")}
        </div>
      ) : (
        <div className="min-h-0 flex-1 space-y-2 overflow-auto p-2.5">
          {apps.map((app) => (
            <div
              key={app.id}
              className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-xs font-semibold">
                      {app.name}
                    </span>
                    <Badge>{app.status}</Badge>
                  </div>
                  {app.domain && (
                    <div className="mt-0.5 truncate font-mono text-[10px] text-[var(--color-muted-foreground)]">
                      {app.domain}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    size="icon-sm"
                    variant="secondary"
                    title="deploy"
                    onClick={() => void handleAppAction(app.id, "deploy")}
                  >
                    <Play className="h-3 w-3" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="secondary"
                    title="restart"
                    onClick={() => void handleAppAction(app.id, "restart")}
                  >
                    <RotateCw className="h-3 w-3" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="secondary"
                    title="stop"
                    onClick={() => void handleAppAction(app.id, "stop")}
                  >
                    <Square className="h-2.5 w-2.5 fill-current" />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="secondary"
                    title="rollback"
                    onClick={() => void handleAppAction(app.id, "rollback")}
                  >
                    <Undo2 className="h-3 w-3" />
                  </Button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal open={configOpen} onOpenChange={setConfigOpen}>
        <div className="space-y-3">
          <h3 className="text-base font-semibold">{t("gocker.configTitle")}</h3>
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium">{t("gocker.enableLabel")}</span>
            <GlassSwitch checked={enabled} onChange={setEnabled} />
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">{t("gocker.modeLabel")}</label>
            <GlassSelect
              value={mode}
              onChange={(e) => setMode(e.target.value as "cli" | "http")}
            >
              <option value="cli">CLI (SSH loopback curl, recommended)</option>
              <option value="http">HTTP (Private network / HTTPS)</option>
            </GlassSelect>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium">Endpoint URL</label>
            <Input
              value={endpointUrl}
              onChange={(e) => setEndpointUrl(e.target.value)}
              placeholder="http://127.0.0.1:8080"
              className="font-mono text-xs"
            />
          </div>
          {mode === "http" && (
            <div className="space-y-1">
              <label className="text-xs font-medium">
                {t("gocker.networkProfile")}
              </label>
              <GlassSelect
                value={networkProfileId}
                onChange={(e) => setNetworkProfileId(e.target.value)}
              >
                <option value="">Direct HTTPS</option>
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.type})
                  </option>
                ))}
              </GlassSelect>
            </div>
          )}
          <div className="space-y-1">
            <label className="text-xs font-medium">
              API Token (gkr_…)
              {conn?.hasApiToken && (
                <span className="ml-2 font-mono text-[10px] text-[var(--color-muted-foreground)]">
                  {conn.apiTokenMasked}
                </span>
              )}
            </label>
            <Input
              type="password"
              value={apiToken}
              onChange={(e) => setApiToken(e.target.value)}
              disabled={!encryptionEnabled}
              placeholder={
                encryptionEnabled
                  ? "gkr_..."
                  : t("docker.envMasterKeyRequired")
              }
              className="font-mono text-xs"
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfigOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button disabled={saving} onClick={() => void handleSave()}>
              {t("common.save")}
            </Button>
          </div>
        </div>
      </Modal>

      <Modal open={bootstrapOpen} onOpenChange={setBootstrapOpen}>
        <div className="max-h-[80vh] space-y-3 overflow-y-auto">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-semibold">{t("gocker.installScript")}</h3>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                void navigator.clipboard.writeText(bootstrapScript);
                onFeedback("info", t("gocker.scriptCopied"));
              }}
            >
              <Copy className="h-3.5 w-3.5" />
              <span>Copy</span>
            </Button>
          </div>
          <ul className="list-disc space-y-1 pl-4 text-[11px] text-[var(--color-muted-foreground)]">
            {bootstrapNotes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
          <pre className="overflow-auto rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-3 font-mono text-[10px] leading-relaxed">
            {bootstrapScript}
          </pre>
        </div>
      </Modal>
    </div>
  );
}
