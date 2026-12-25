import { useEffect, useRef, useState } from "react";
import {
  Play,
  RefreshCw,
  RotateCw,
  ScrollText,
  Square,
  Terminal as TerminalIcon,
} from "lucide-react";
import { Modal } from "@/components/Modal";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { type Server, type TreeNode } from "@/lib/api";
import { formatBitrate, formatPercent, type ContainerMetrics } from "@/lib/server-status";
import {
  getPrimarySessionForServer,
  isSessionAlive,
  type ServerSession,
} from "@/lib/sessions";
import { formatPollIntervalLabel } from "@/lib/status-widget-config";
import { runTerminalCommand } from "@/lib/terminal-bridge";
import { useSessionStatus } from "@/lib/use-session-status";
import { cn } from "@/lib/utils";

export interface ContainerStatusWidgetProps {
  activeServerId: string | null;
  activeSessionId: string | null;
  sessions: Record<string, ServerSession>;
  tree: TreeNode[];
  pollIntervalMs: number;
}

type ContainerActionKind = "logs" | "shell" | "start" | "stop" | "restart";

interface PendingContainerAction {
  container: ContainerMetrics;
  action: "stop" | "restart";
  command: string;
}

function findServer(tree: TreeNode[], serverId: string): Server | null {
  for (const node of tree) {
    if (node.type === "server" && node.id === serverId) {
      return node;
    }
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

function buildContainerCommand(
  action: ContainerActionKind,
  containerId: string,
): string | null {
  const ref = safeContainerRef(containerId);
  if (!ref) return null;
  switch (action) {
    case "logs":
      return `docker logs -f --tail 100 ${ref}`;
    case "shell":
      return `docker exec -it ${ref} sh`;
    case "start":
      return `docker start ${ref}`;
    case "stop":
      return `docker stop ${ref}`;
    case "restart":
      return `docker restart ${ref}`;
  }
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

function containerStateLabel(
  state: string,
  t: (key: string) => string,
): string {
  const key = `container.state.${state}`;
  const translated = t(key);
  return translated === key ? state : translated;
}

function ContainerRow({
  container,
  t,
  onAction,
}: {
  container: ContainerMetrics;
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
        {container.cpuPercent !== null
          ? formatPercent(container.cpuPercent)
          : "-"}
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
      <td className="px-2 py-1.5 font-mono text-[10px] text-[var(--color-muted-foreground)]">
        {container.id.slice(0, 12)}
      </td>
      <td className="px-2 py-1.5">
        <div className="flex items-center justify-end gap-1">
          <button
            type="button"
            className={actionBtnClass}
            title={t("container.actionLogs")}
            aria-label={t("container.actionLogs")}
            onClick={() => onAction(container, "logs")}
          >
            <ScrollText className="h-3 w-3" />
          </button>
          <button
            type="button"
            className={actionBtnClass}
            disabled={!isRunning}
            title={t("container.actionShell")}
            aria-label={t("container.actionShell")}
            onClick={() => onAction(container, "shell")}
          >
            <TerminalIcon className="h-3 w-3" />
          </button>
          {isRunning ? (
            <button
              type="button"
              className={cn(
                actionBtnClass,
                "hover:text-[var(--color-destructive)]",
              )}
              title={t("container.actionStop")}
              aria-label={t("container.actionStop")}
              onClick={() => onAction(container, "stop")}
            >
              <Square className="h-2.5 w-2.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              className={cn(
                actionBtnClass,
                "hover:text-[var(--color-success)]",
              )}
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
            title={t("container.actionRestart")}
            aria-label={t("container.actionRestart")}
            onClick={() => onAction(container, "restart")}
          >
            <RotateCw className="h-3 w-3" />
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

  const [pendingAction, setPendingAction] =
    useState<PendingContainerAction | null>(null);
  const [actionFeedback, setActionFeedback] = useState<{
    kind: "info" | "error";
    text: string;
  } | null>(null);
  const feedbackTimerRef = useRef<number | null>(null);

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
    }, 3000);
  };

  const executeContainerCommand = (
    command: string,
    shouldRefreshAfter: boolean,
  ) => {
    if (!session) return;
    const sent = runTerminalCommand(session.sessionId, command);
    if (!sent) {
      showFeedback("error", t("container.sendFailed"));
      return;
    }
    showFeedback("info", t("container.commandSent", { command }));
    if (shouldRefreshAfter) {
      window.setTimeout(() => {
        refresh();
      }, 1500);
    }
  };

  const handleContainerAction = (
    container: ContainerMetrics,
    action: ContainerActionKind,
  ) => {
    const command = buildContainerCommand(action, container.id);
    if (!command) return;
    if (action === "stop" || action === "restart") {
      setPendingAction({ container, action, command });
      return;
    }
    executeContainerCommand(command, action === "start");
  };

  if (!session) {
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
      <div className="flex items-start justify-between gap-2 border-b border-[var(--color-border)] p-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">
            {server?.name ?? t("common.unknownServer")}
          </div>
          <div className="truncate text-[11px] text-[var(--color-muted-foreground)]">
            {server ? `${server.username}@${server.host}:${server.port}` : "-"}
          </div>
          <div className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
            {t("status.sessionStatus", {
              label: t("session.label"),
              status: t(`session.${session.status}`),
            })}
          </div>
          {hasContainers && (
            <div className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
              {t("container.count", { count: containers.length })}
            </div>
          )}
        </div>
        <Button
          size="sm"
          variant="secondary"
          disabled={loading || !isSessionAlive(session.status)}
          onClick={refresh}
          title={t("common.refresh")}
        >
          <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
        </Button>
      </div>

      {!isSessionAlive(session.status) && (
        <div className="flex flex-1 items-center justify-center p-4 text-sm text-[var(--color-muted-foreground)]">
          {t("container.connectFirst")}
        </div>
      )}

      {isSessionAlive(session.status) && error && (
        <div className="alert-destructive px-3 py-2 text-xs">{error}</div>
      )}

      {isSessionAlive(session.status) && actionFeedback && (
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

      {isSessionAlive(session.status) && hasContainers && (
        <div className="min-h-0 flex-1 overflow-auto p-2">
          <table className="w-full min-w-[660px] table-fixed text-[11px]">
            <thead className="sticky top-0 z-10 bg-[var(--color-card)] text-[var(--color-muted-foreground)]">
              <tr className="border-b border-[var(--color-border)]">
                <th className="w-[21%] px-2 py-1.5 text-left font-medium">
                  {t("container.name")}
                </th>
                <th className="w-[17%] px-2 py-1.5 text-left font-medium">
                  {t("container.image")}
                </th>
                <th className="w-[8%] px-2 py-1.5 text-right font-medium">
                  {t("container.cpu")}
                </th>
                <th className="w-[14%] px-2 py-1.5 text-right font-medium">
                  {t("container.network")}
                </th>
                <th className="w-[15%] px-2 py-1.5 text-left font-medium">
                  {t("container.status")}
                </th>
                <th className="w-[10%] px-2 py-1.5 text-left font-medium">
                  {t("container.id")}
                </th>
                <th className="w-[15%] px-2 py-1.5 text-right font-medium">
                  {t("container.actions")}
                </th>
              </tr>
            </thead>
            <tbody>
              {containers.map((container) => (
                <ContainerRow
                  key={container.id}
                  container={container}
                  t={t}
                  onAction={handleContainerAction}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {isSessionAlive(session.status) &&
        metrics &&
        !hasContainers &&
        !error && (
          <div className="flex flex-1 items-center justify-center p-4 text-sm text-[var(--color-muted-foreground)]">
            {metrics.dockerAvailable
              ? t("container.empty")
              : t("container.unavailable")}
          </div>
        )}

      {isSessionAlive(session.status) && loading && !metrics && !error && (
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
                {pendingAction.action === "stop"
                  ? t("container.confirmStopTitle")
                  : t("container.confirmRestartTitle")}
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-[var(--color-muted-foreground)]">
                {pendingAction.action === "stop"
                  ? t("container.confirmStopMessage", {
                      name: pendingAction.container.name,
                    })
                  : t("container.confirmRestartMessage", {
                      name: pendingAction.container.name,
                    })}
              </p>
            </div>
            <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] px-3 py-2 font-mono text-xs text-[var(--color-foreground)]">
              {pendingAction.command}
            </div>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setPendingAction(null)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                variant={
                  pendingAction.action === "stop" ? "destructive" : "default"
                }
                onClick={() => {
                  const { command } = pendingAction;
                  setPendingAction(null);
                  executeContainerCommand(command, true);
                }}
              >
                {pendingAction.action === "stop"
                  ? t("container.actionStop")
                  : t("container.actionRestart")}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
