import { useEffect, useRef, useState } from "react";
import {
  Info,
  Play,
  RefreshCw,
  RotateCw,
  ScrollText,
  Square,
  Terminal as TerminalIcon,
  Trash2,
} from "lucide-react";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassTabs } from "@/components/ui/glass-tabs";
import { useT } from "@/i18n";
import { type Server, type TreeNode } from "@/lib/api";
import {
  fetchContainerInspect,
  fetchContainerLogs,
  fetchDockerOverview,
  runContainerAction,
  type ContainerInspectSummary,
  type DockerOverview,
} from "@/lib/docker-api";
import { formatBitrate, formatPercent, type ContainerMetrics } from "@/lib/server-status";
import {
  getPrimarySessionForServer,
  isSessionAlive,
  type ServerSession,
} from "@/lib/sessions";
import { formatPollIntervalLabel } from "@/lib/status-widget-config";
import { runTerminalCommand } from "@/lib/terminal-bridge";
import { setTerminalSessionMeta } from "@/lib/terminal-context-bridge";
import { useSessionStatus } from "@/lib/use-session-status";
import { cn } from "@/lib/utils";
import { DockerComposeTab } from "./docker/DockerComposeTab";
import { DockerEnvVaultTab } from "./docker/DockerEnvVaultTab";
import { DockerGockerTab } from "./docker/DockerGockerTab";
import { DockerResourcesTab } from "./docker/DockerResourcesTab";

export interface ContainerStatusWidgetProps {
  activeServerId: string | null;
  activeSessionId: string | null;
  sessions: Record<string, ServerSession>;
  tree: TreeNode[];
  pollIntervalMs: number;
}

type WidgetTab = "containers" | "compose" | "resources" | "vault" | "gocker";
type ContainerActionKind = "inspect" | "logs" | "shell" | "start" | "stop" | "restart" | "rm";

interface PendingContainerAction {
  container: ContainerMetrics;
  action: "stop" | "restart" | "rm";
}

function findServer(tree: TreeNode[], serverId: string): Server | null {
  for (const node of tree) {
    if (node.type === "server" && node.id === serverId) return node;
    if (node.type === "group") {
      const found = findServer(node.children, serverId);
      if (found) return found;
    }
  }
  return null;
}

function safeContainerRef(id: string): string {
  const shortId = id.slice(0, 12);
  return /^[a-zA-Z0-9_.-]+$/.test(shortId) ? shortId : "";
}

function containerStateClass(state: string): string {
  switch (state) {
    case "running":
      return "bg-[var(--color-success)]";
    case "restarting":
      return "bg-[var(--color-warning)] animate-pulse";
    case "paused":
      return "bg-[var(--color-warning)]";
    case "dead":
    case "exited":
      return "bg-[var(--color-muted-foreground)]";
    default:
      return "bg-[var(--color-muted-foreground)]/60";
  }
}

function containerStateLabel(state: string, t: (key: string) => string): string {
  const key = `container.state.${state}`;
  const translated = t(key);
  return translated === key ? state : translated;
}

function ContainerRow({
  container,
  busy,
  t,
  onAction,
}: {
  container: ContainerMetrics;
  busy: boolean;
  t: (key: string) => string;
  onAction: (container: ContainerMetrics, action: ContainerActionKind) => void;
}) {
  const isRunning = container.state === "running";
  const actionBtnClass =
    "glass-pill inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[var(--color-foreground)] transition-colors hover:bg-[var(--glass-pill-hover-bg)] disabled:pointer-events-none disabled:opacity-35";

  return (
    <tr className="border-b border-[var(--color-border)]/60 last:border-b-0">
      <td className="px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={cn(
              "h-1.5 w-1.5 shrink-0 rounded-full",
              containerStateClass(container.state),
            )}
            title={containerStateLabel(container.state, t)}
          />
          <span className="truncate font-medium" title={container.name}>
            {container.name}
          </span>
        </div>
      </td>
      <td
        className="max-w-0 truncate px-2 py-1.5 text-[var(--color-muted-foreground)]"
        title={container.image}
      >
        {container.image}
      </td>
      <td className="px-2 py-1.5 text-right tabular-nums">
        {container.cpuPercent !== null ? formatPercent(container.cpuPercent) : "-"}
      </td>
      <td
        className="max-w-0 truncate px-2 py-1.5 text-right tabular-nums text-[var(--color-muted-foreground)]"
        title={`↓ ${formatBitrate(container.netRxRate)} · ↑ ${formatBitrate(container.netTxRate)}`}
      >
        {container.netRxRate !== null && container.netTxRate !== null ? (
          <>
            ↓ {formatBitrate(container.netRxRate)}
            <br />↑ {formatBitrate(container.netTxRate)}
          </>
        ) : (
          "-"
        )}
      </td>
      <td
        className="max-w-0 truncate px-2 py-1.5 text-[var(--color-muted-foreground)]"
        title={container.status}
      >
        {container.status}
      </td>
      <td className="px-2 py-1.5">
        <div className="flex items-center justify-end gap-1">
          <button
            type="button"
            className={actionBtnClass}
            disabled={busy}
            title="Inspect"
            aria-label="Inspect"
            onClick={() => onAction(container, "inspect")}
          >
            <Info className="h-3 w-3" />
          </button>
          <button
            type="button"
            className={actionBtnClass}
            disabled={busy}
            title={t("container.actionLogs")}
            aria-label={t("container.actionLogs")}
            onClick={() => onAction(container, "logs")}
          >
            <ScrollText className="h-3 w-3" />
          </button>
          <button
            type="button"
            className={actionBtnClass}
            disabled={!isRunning || busy}
            title={t("container.actionShell")}
            aria-label={t("container.actionShell")}
            onClick={() => onAction(container, "shell")}
          >
            <TerminalIcon className="h-3 w-3" />
          </button>
          {isRunning ? (
            <button
              type="button"
              className={cn(actionBtnClass, "hover:text-[var(--color-destructive)]")}
              disabled={busy}
              title={t("container.actionStop")}
              aria-label={t("container.actionStop")}
              onClick={() => onAction(container, "stop")}
            >
              <Square className="h-2.5 w-2.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              className={cn(actionBtnClass, "hover:text-[var(--color-success)]")}
              disabled={busy}
              title={t("container.actionStart")}
              aria-label={t("container.actionStart")}
              onClick={() => onAction(container, "start")}
            >
              <Play className="h-3 w-3 fill-current" />
            </button>
          )}
          <button
            type="button"
            className={actionBtnClass}
            disabled={busy}
            title={t("container.actionRestart")}
            aria-label={t("container.actionRestart")}
            onClick={() => onAction(container, "restart")}
          >
            <RotateCw className="h-3 w-3" />
          </button>
          <button
            type="button"
            className={cn(actionBtnClass, "hover:text-[var(--color-destructive)]")}
            disabled={busy}
            title={t("common.delete")}
            aria-label={t("common.delete")}
            onClick={() => onAction(container, "rm")}
          >
            <Trash2 className="h-3 w-3" />
          </button>
        </div>
      </td>
    </tr>
  );
}

export function ContainerStatusWidget({
  activeServerId,
  activeSessionId,
  sessions,
  tree,
  pollIntervalMs,
}: ContainerStatusWidgetProps) {
  const t = useT();
  const session = activeServerId
    ? getPrimarySessionForServer(sessions, activeServerId, activeSessionId)
    : null;
  const server = activeServerId ? findServer(tree, activeServerId) : null;
  const { metrics, updatedAt, error, loading, refresh } = useSessionStatus({
    session,
    pollIntervalMs,
  });

  const [activeTab, setActiveTab] = useState<WidgetTab>("containers");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingAction, setPendingAction] =
    useState<PendingContainerAction | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    kind: "info" | "error";
    text: string;
  } | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

  // Overview state (lazy loaded when switching to Compose / Resources)
  const [overview, setOverview] = useState<DockerOverview>({
    composeStacks: [],
    images: [],
    volumes: [],
    networks: [],
  });
  const [overviewLoading, setOverviewLoading] = useState(false);

  // Inspect & Logs modals
  const [inspectData, setInspectData] = useState<ContainerInspectSummary | null>(
    null,
  );
  const [logsModal, setLogsModal] = useState<{
    container: ContainerMetrics;
    logs: string;
    loading: boolean;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  const showFeedback = (kind: "info" | "error", text: string) => {
    setActionFeedback({ kind, text });
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setActionFeedback(null);
      feedbackTimerRef.current = null;
    }, 3500);
  };

  const sessionAlive = session ? isSessionAlive(session.status) : false;

  const refreshOverview = () => {
    if (!session || !sessionAlive) return;
    setOverviewLoading(true);
    void fetchDockerOverview(session.sessionId)
      .then((res) => setOverview(res))
      .catch((err) =>
        showFeedback("error", err instanceof Error ? err.message : String(err)),
      )
      .finally(() => setOverviewLoading(false));
  };

  useEffect(() => {
    if (
      sessionAlive &&
      session &&
      (activeTab === "compose" || activeTab === "resources")
    ) {
      refreshOverview();
    }
  }, [activeTab, session?.sessionId, sessionAlive]);

  const executeAuditedAction = async (
    container: ContainerMetrics,
    action: "start" | "stop" | "restart" | "rm",
    confirmDestructive = false,
  ) => {
    if (!session) return;
    const ref = safeContainerRef(container.id);
    if (!ref) return;
    setBusyId(container.id);
    try {
      const res = await runContainerAction(session.sessionId, ref, action, {
        force: action === "rm",
        confirmDestructive,
      });
      showFeedback(
        res.ok ? "info" : "error",
        res.ok
          ? `${container.name}: ${action}`
          : res.stderr.trim() || `Exit ${res.exitCode}`,
      );
      window.setTimeout(refresh, 800);
    } catch (err) {
      showFeedback("error", err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleContainerAction = (
    container: ContainerMetrics,
    action: ContainerActionKind,
  ) => {
    if (!session) return;
    const ref = safeContainerRef(container.id);
    if (!ref) return;

    if (action === "shell") {
      const sent = runTerminalCommand(
        session.sessionId,
        `docker exec -it ${ref} sh`,
      );
      showFeedback(
        sent ? "info" : "error",
        sent
          ? t("container.commandSent", { command: `docker exec -it ${ref} sh` })
          : t("container.sendFailed"),
      );
      return;
    }

    if (action === "inspect") {
      setBusyId(container.id);
      void fetchContainerInspect(session.sessionId, ref)
        .then((data) => setInspectData(data))
        .catch((err) =>
          showFeedback("error", err instanceof Error ? err.message : String(err)),
        )
        .finally(() => setBusyId(null));
      return;
    }

    if (action === "logs") {
      setLogsModal({ container, logs: "", loading: true });
      void fetchContainerLogs(session.sessionId, ref, 120)
        .then((res) => {
          setLogsModal({ container, logs: res.logs, loading: false });
          if (res.logs.trim()) {
            setTerminalSessionMeta(session.sessionId, {
              lastError: res.logs.trim().slice(-600),
            });
          }
        })
        .catch((err) => {
          setLogsModal({
            container,
            logs: err instanceof Error ? err.message : String(err),
            loading: false,
          });
        });
      return;
    }

    if (action === "stop" || action === "restart" || action === "rm") {
      setPendingAction({ container, action });
      return;
    }

    void executeAuditedAction(container, action);
  };

  if (!activeServerId) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-sm text-[var(--color-muted-foreground)]">
        {t("container.selectServer")}
      </div>
    );
  }

  const containers = metrics?.containers ?? [];
  const hasContainers = containers.length > 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] px-3 py-2">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">
            {server?.name ?? t("common.unknownServer")}
          </div>
          <div className="truncate text-[10px] text-[var(--color-muted-foreground)]">
            {server ? `${server.username}@${server.host}:${server.port}` : "-"}
            {session ? ` · ${t(`session.${session.status}`)}` : ""}
          </div>
        </div>
        {activeTab === "containers" && (
          <Button
            size="sm"
            variant="secondary"
            disabled={loading || !sessionAlive}
            onClick={refresh}
            title={t("common.refresh")}
          >
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
          </Button>
        )}
      </div>

      <div className="overflow-x-auto border-b border-[var(--color-border)] px-2.5 py-1.5 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        <GlassTabs<WidgetTab>
          size="sm"
          value={activeTab}
          onChange={setActiveTab}
          options={[
            { value: "containers", label: t("docker.tabContainers") },
            { value: "compose", label: "Compose" },
            { value: "resources", label: t("docker.tabResources") },
            { value: "vault", label: t("docker.tabVault") },
            { value: "gocker", label: "Gocker" },
          ]}
        />
      </div>

      {actionFeedback && (
        <div
          className={cn(
            "border-b border-[var(--color-border)] px-3 py-1.5 text-xs",
            actionFeedback.kind === "error"
              ? "alert-destructive"
              : "bg-[var(--color-primary)]/10 text-[var(--color-foreground)]",
          )}
        >
          {actionFeedback.text}
        </div>
      )}

      {activeTab === "vault" && (
        <DockerEnvVaultTab serverId={activeServerId} onFeedback={showFeedback} />
      )}

      {activeTab === "gocker" && (
        <DockerGockerTab
          serverId={activeServerId}
          sessionId={sessionAlive && session ? session.sessionId : null}
          onFeedback={showFeedback}
        />
      )}

      {activeTab === "compose" &&
        (!sessionAlive || !session ? (
          <div className="flex flex-1 items-center justify-center p-4 text-sm text-[var(--color-muted-foreground)]">
            {t("container.connectFirst")}
          </div>
        ) : (
          <DockerComposeTab
            sessionId={session.sessionId}
            serverId={activeServerId}
            stacks={overview.composeStacks}
            loading={overviewLoading}
            onRefresh={refreshOverview}
            onFeedback={showFeedback}
          />
        ))}

      {activeTab === "resources" &&
        (!sessionAlive || !session ? (
          <div className="flex flex-1 items-center justify-center p-4 text-sm text-[var(--color-muted-foreground)]">
            {t("container.connectFirst")}
          </div>
        ) : (
          <DockerResourcesTab
            sessionId={session.sessionId}
            images={overview.images}
            volumes={overview.volumes}
            loading={overviewLoading}
            onRefresh={refreshOverview}
            onFeedback={showFeedback}
          />
        ))}

      {activeTab === "containers" && (
        <>
          {!sessionAlive && (
            <div className="flex flex-1 items-center justify-center p-4 text-sm text-[var(--color-muted-foreground)]">
              {t("container.connectFirst")}
            </div>
          )}

          {sessionAlive && error && (
            <div className="alert-destructive px-3 py-2 text-xs">{error}</div>
          )}

          {sessionAlive && hasContainers && (
            <div className="min-h-0 flex-1 overflow-auto p-2">
              <table className="w-full min-w-[660px] table-fixed text-[11px]">
                <thead className="sticky top-0 z-10 bg-[var(--color-card)] text-[var(--color-muted-foreground)]">
                  <tr className="border-b border-[var(--color-border)]">
                    <th className="w-[21%] px-2 py-1.5 text-left font-medium">
                      {t("container.name")}
                    </th>
                    <th className="w-[18%] px-2 py-1.5 text-left font-medium">
                      {t("container.image")}
                    </th>
                    <th className="w-[8%] px-2 py-1.5 text-right font-medium">
                      {t("container.cpu")}
                    </th>
                    <th className="w-[14%] px-2 py-1.5 text-right font-medium">
                      {t("container.network")}
                    </th>
                    <th className="w-[16%] px-2 py-1.5 text-left font-medium">
                      {t("container.status")}
                    </th>
                    <th className="w-[23%] px-2 py-1.5 text-right font-medium">
                      {t("container.actions")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {containers.map((container) => (
                    <ContainerRow
                      key={container.id}
                      container={container}
                      busy={busyId === container.id}
                      t={t}
                      onAction={handleContainerAction}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {sessionAlive && metrics && !hasContainers && !error && (
            <div className="flex flex-1 items-center justify-center p-4 text-sm text-[var(--color-muted-foreground)]">
              {metrics.dockerAvailable
                ? t("container.empty")
                : t("container.unavailable")}
            </div>
          )}

          {sessionAlive && loading && !metrics && !error && (
            <div className="flex flex-1 items-center justify-center p-4 text-sm text-[var(--color-muted-foreground)]">
              {t("status.collecting")}
            </div>
          )}

          <div className="border-t border-[var(--color-border)] px-3 py-1.5 text-[11px] text-[var(--color-muted-foreground)]">
            {updatedAt
              ? t("status.updatedAt", {
                  time: new Date(updatedAt).toLocaleTimeString(),
                  interval: formatPollIntervalLabel(pollIntervalMs, t),
                })
              : t("status.waiting", {
                  interval: formatPollIntervalLabel(pollIntervalMs, t),
                })}
          </div>
        </>
      )}

      <Modal
        open={Boolean(pendingAction)}
        onOpenChange={(open) => {
          if (!open) setPendingAction(null);
        }}
      >
        {pendingAction && (
          <div className="space-y-4">
            <div>
              <h3 className="text-base font-semibold">
                {pendingAction.action === "rm"
                  ? t("docker.confirmRemoveContainerTitle")
                  : pendingAction.action === "stop"
                    ? t("container.confirmStopTitle")
                    : t("container.confirmRestartTitle")}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--color-muted-foreground)]">
                {pendingAction.action === "rm"
                  ? t("docker.confirmRemoveContainerMsg", {
                      name: pendingAction.container.name,
                    })
                  : pendingAction.action === "stop"
                    ? t("container.confirmStopMessage", {
                        name: pendingAction.container.name,
                      })
                    : t("container.confirmRestartMessage", {
                        name: pendingAction.container.name,
                      })}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setPendingAction(null)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant={
                  pendingAction.action === "stop" || pendingAction.action === "rm"
                    ? "destructive"
                    : "default"
                }
                onClick={() => {
                  const target = pendingAction;
                  setPendingAction(null);
                  void executeAuditedAction(
                    target.container,
                    target.action,
                    target.action === "rm",
                  );
                }}
              >
                {pendingAction.action === "rm"
                  ? t("common.delete")
                  : pendingAction.action === "stop"
                    ? t("container.actionStop")
                    : t("container.actionRestart")}
              </Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(inspectData)}
        onOpenChange={(open) => {
          if (!open) setInspectData(null);
        }}
      >
        {inspectData && (
          <div className="max-h-[80vh] space-y-3 overflow-y-auto text-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-semibold">{inspectData.name}</h3>
              <Badge>{inspectData.health ?? inspectData.state}</Badge>
            </div>
            <div className="grid grid-cols-1 gap-1.5 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-3 font-mono text-[11px]">
              <div>ID: {inspectData.id}</div>
              <div>Image: {inspectData.image}</div>
              <div>Restart: {inspectData.restartPolicy || "-"}</div>
              <div>Networks: {inspectData.networks.join(", ") || "-"}</div>
              <div>Ports: {inspectData.ports.join(", ") || "-"}</div>
            </div>
            <div>
              <div className="mb-1 font-medium">Mounts</div>
              <div className="space-y-1">
                {inspectData.mounts.map((m, idx) => (
                  <div
                    key={idx}
                    className="rounded-xl border border-[var(--glass-border)] px-2 py-1 font-mono text-[10px]"
                  >
                    {m.source} → {m.destination} ({m.mode || "rw"})
                  </div>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-1 font-medium">Env (masked)</div>
              <div className="flex flex-wrap gap-1">
                {inspectData.envKeys.map((e) => (
                  <Badge key={e.key} className="font-mono text-[10px]">
                    {e.key}={e.masked}
                  </Badge>
                ))}
              </div>
            </div>
          </div>
        )}
      </Modal>

      <Modal
        open={Boolean(logsModal)}
        onOpenChange={(open) => {
          if (!open) setLogsModal(null);
        }}
      >
        {logsModal && (
          <div className="max-h-[82vh] space-y-3 overflow-y-auto">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold">
                {logsModal.container.name}
              </h3>
              {session && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    const ref = safeContainerRef(logsModal.container.id);
                    if (ref) {
                      runTerminalCommand(
                        session.sessionId,
                        `docker logs -f --tail 100 ${ref}`,
                      );
                      setLogsModal(null);
                    }
                  }}
                >
                  <TerminalIcon className="h-3.5 w-3.5" />
                  <span>{t("docker.followLogsPty")}</span>
                </Button>
              )}
            </div>
            <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-3 font-mono text-[10px] leading-relaxed">
              {logsModal.loading ? t("status.collecting") : logsModal.logs || "-"}
            </pre>
          </div>
        )}
      </Modal>
    </div>
  );
}
