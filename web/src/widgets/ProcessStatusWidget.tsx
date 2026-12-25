import { useEffect, useMemo, useRef, useState } from "react";
import { OctagonX, RefreshCw, Search, X } from "lucide-react";
import { Modal } from "@/components/Modal";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassTabs } from "@/components/ui/glass-tabs";
import { Input } from "@/components/ui/input";
import { useT } from "@/i18n";
import { type Server, type TreeNode } from "@/lib/api";
import {
  formatBytes,
  formatPercent,
  normalizeProcessCpuPercent,
  type ProcessMetrics,
} from "@/lib/server-status";
import {
  getPrimarySessionForServer,
  isSessionAlive,
  type ServerSession,
} from "@/lib/sessions";
import { formatPollIntervalLabel } from "@/lib/status-widget-config";
import { runTerminalCommand } from "@/lib/terminal-bridge";
import { useSessionStatus } from "@/lib/use-session-status";
import { cn } from "@/lib/utils";

export interface ProcessStatusWidgetProps {
  activeServerId: string | null;
  activeSessionId: string | null;
  sessions: Record<string, ServerSession>;
  tree: TreeNode[];
  pollIntervalMs: number;
  processLimit: number;
}

type ProcessSortKey = "cpu" | "mem";
type KillSignal = "15" | "9";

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

function ProcessRow({
  process,
  cpuCount,
  t,
  onKill,
}: {
  process: ProcessMetrics;
  cpuCount: number | null;
  t: (key: string) => string;
  onKill: (process: ProcessMetrics) => void;
}) {
  const cpuPercent = normalizeProcessCpuPercent(process.cpuPercent, cpuCount);
  return (
    <tr className="border-b border-[var(--color-border)]/60 last:border-b-0">
      <td className="px-2 py-1.5 tabular-nums">{process.pid}</td>
      <td className="max-w-[72px] truncate px-2 py-1.5" title={process.user}>
        {process.user}
      </td>
      <td className="px-2 py-1.5 text-right tabular-nums">
        {formatPercent(cpuPercent)}
      </td>
      <td className="px-2 py-1.5 text-right tabular-nums">
        {formatPercent(process.memPercent)}
      </td>
      <td className="px-2 py-1.5 text-right tabular-nums">
        {formatBytes(process.rssKb * 1024)}
      </td>
      <td className="px-2 py-1.5">{process.stat}</td>
      <td className="max-w-0 truncate px-2 py-1.5" title={process.command}>
        {process.command}
      </td>
      <td className="px-2 py-1.5 text-right">
        <button
          type="button"
          className="glass-pill inline-flex h-6 cursor-pointer items-center gap-1 rounded-full px-2 text-[10px] font-medium text-[var(--color-destructive)] transition-colors hover:bg-[var(--color-destructive)]/14"
          title={t("process.killAction")}
          onClick={() => onKill(process)}
        >
          <OctagonX className="h-3 w-3" />
          <span>{t("process.kill")}</span>
        </button>
      </td>
    </tr>
  );
}

export function ProcessStatusWidget({
  activeServerId,
  activeSessionId,
  sessions,
  tree,
  pollIntervalMs,
  processLimit,
}: ProcessStatusWidgetProps) {
  const t = useT();
  const session = activeServerId
    ? getPrimarySessionForServer(sessions, activeServerId, activeSessionId)
    : null;
  const server = activeServerId ? findServer(tree, activeServerId) : null;
  const { metrics, updatedAt, error, loading, refresh } = useSessionStatus({
    session,
    pollIntervalMs,
    processLimit,
  });

  const [query, setQuery] = useState("");
  const [sortBy, setSortBy] = useState<ProcessSortKey>("cpu");
  const [killTarget, setKillTarget] = useState<ProcessMetrics | null>(null);
  const [killSignal, setKillSignal] = useState<KillSignal>("15");
  const [feedback, setFeedback] = useState<{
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
    setFeedback({ kind, text });
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 3000);
  };

  const processes = metrics?.topProcesses ?? [];
  const cpuCount = metrics?.cpuCount ?? null;

  const visibleProcesses = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    const filtered = normalizedQuery
      ? processes.filter(
          (proc) =>
            String(proc.pid).includes(normalizedQuery) ||
            proc.user.toLowerCase().includes(normalizedQuery) ||
            proc.command.toLowerCase().includes(normalizedQuery),
        )
      : processes;

    return [...filtered].sort((a, b) => {
      if (sortBy === "mem") {
        if (b.memPercent !== a.memPercent) return b.memPercent - a.memPercent;
        return b.rssKb - a.rssKb;
      }
      const cpuA = normalizeProcessCpuPercent(a.cpuPercent, cpuCount);
      const cpuB = normalizeProcessCpuPercent(b.cpuPercent, cpuCount);
      if (cpuB !== cpuA) return cpuB - cpuA;
      return b.memPercent - a.memPercent;
    });
  }, [processes, query, sortBy, cpuCount]);

  const handleConfirmKill = () => {
    if (!session || !killTarget) return;
    const pid = Math.trunc(killTarget.pid);
    if (!Number.isFinite(pid) || pid <= 0) return;
    const command = `kill -${killSignal} ${pid}`;
    const sent = runTerminalCommand(session.sessionId, command);
    setKillTarget(null);
    if (!sent) {
      showFeedback("error", t("process.sendFailed"));
      return;
    }
    showFeedback("info", t("process.killSent", { command }));
    window.setTimeout(() => {
      refresh();
    }, 1200);
  };

  if (!session) {
    return (
      <div className="flex h-full items-center justify-center p-4 text-sm text-[var(--color-muted-foreground)]">
        {t("process.selectServer")}
      </div>
    );
  }

  const hasData = processes.length > 0;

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
          {metrics?.processCount !== null && metrics?.processCount !== undefined && (
            <div className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
              {t("process.processCount", { count: metrics.processCount })}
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
          {t("process.connectFirst")}
        </div>
      )}

      {isSessionAlive(session.status) && error && (
        <div className="alert-destructive px-3 py-2 text-xs">{error}</div>
      )}

      {isSessionAlive(session.status) && feedback && (
        <div
          className={cn(
            "border-b border-[var(--color-border)] px-3 py-1.5 text-xs",
            feedback.kind === "error"
              ? "alert-destructive"
              : "bg-[var(--color-primary)]/10 text-[var(--color-foreground)]",
          )}
        >
          {feedback.text}
        </div>
      )}

      {isSessionAlive(session.status) && hasData && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)]/70 px-3 py-2">
            <div className="relative min-w-[140px] flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--color-muted-foreground)]" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("process.searchPlaceholder")}
                className="h-8 pr-7 pl-8 text-xs sm:text-xs"
              />
              {query && (
                <button
                  type="button"
                  aria-label={t("serverList.clearSearch")}
                  className="absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer rounded-full p-0.5 text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]"
                  onClick={() => setQuery("")}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <GlassTabs<ProcessSortKey>
              size="sm"
              value={sortBy}
              onChange={setSortBy}
              aria-label={t("process.sortBy")}
              options={[
                { value: "cpu", label: t("process.cpu") },
                { value: "mem", label: t("process.mem") },
              ]}
            />
          </div>

          <div className="min-h-0 flex-1 overflow-auto p-2">
            <div className="mb-2 text-[10px] text-[var(--color-muted-foreground)]">
              {sortBy === "cpu"
                ? t("process.topByCpu", { count: processLimit })
                : t("process.topByMem", { count: processLimit })}
            </div>
            {visibleProcesses.length === 0 ? (
              <div className="flex items-center justify-center py-8 text-xs text-[var(--color-muted-foreground)]">
                {t("process.noSearchResults")}
              </div>
            ) : (
              <table className="w-full min-w-[580px] table-fixed text-[11px]">
                <thead className="sticky top-0 z-10 bg-[var(--color-card)] text-[var(--color-muted-foreground)]">
                  <tr className="border-b border-[var(--color-border)]">
                    <th className="w-14 px-2 py-1.5 text-left font-medium">
                      {t("process.pid")}
                    </th>
                    <th className="w-[72px] px-2 py-1.5 text-left font-medium">
                      {t("process.user")}
                    </th>
                    <th className="w-14 px-2 py-1.5 text-right font-medium">
                      {t("process.cpu")}
                    </th>
                    <th className="w-14 px-2 py-1.5 text-right font-medium">
                      {t("process.mem")}
                    </th>
                    <th className="w-16 px-2 py-1.5 text-right font-medium">
                      {t("process.rss")}
                    </th>
                    <th className="w-10 px-2 py-1.5 text-left font-medium">
                      {t("process.stat")}
                    </th>
                    <th className="px-2 py-1.5 text-left font-medium">
                      {t("process.command")}
                    </th>
                    <th className="w-16 px-2 py-1.5 text-right font-medium">
                      {t("process.actions")}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleProcesses.map((process) => (
                    <ProcessRow
                      key={process.pid}
                      process={process}
                      cpuCount={cpuCount}
                      t={t}
                      onKill={(proc) => {
                        setKillSignal("15");
                        setKillTarget(proc);
                      }}
                    />
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {isSessionAlive(session.status) && metrics && !hasData && !error && (
        <div className="flex flex-1 items-center justify-center p-4 text-sm text-[var(--color-muted-foreground)]">
          {t("process.empty")}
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
        open={Boolean(killTarget)}
        onOpenChange={(open) => {
          if (!open) setKillTarget(null);
        }}
      >
        {killTarget && (
          <div className="space-y-4">
            <div>
              <h3 className="text-base font-semibold text-[var(--color-destructive)]">
                {t("process.killModalTitle")}
              </h3>
              <p className="mt-1 text-xs text-[var(--color-muted-foreground)]">
                {t("process.killModalDescription")}
              </p>
            </div>

            <div className="space-y-1.5 rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-pill-bg)] p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <Badge>PID {killTarget.pid}</Badge>
                <Badge>{killTarget.user}</Badge>
              </div>
              <div className="font-mono text-[11px] break-all text-[var(--color-foreground)]">
                {killTarget.command}
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium">
                {t("process.killSignalLabel")}
              </div>
              <GlassTabs<KillSignal>
                fullWidth
                size="sm"
                value={killSignal}
                onChange={setKillSignal}
                aria-label={t("process.killSignalLabel")}
                options={[
                  { value: "15", label: "SIGTERM (-15)" },
                  { value: "9", label: "SIGKILL (-9)" },
                ]}
              />
              <p
                className={cn(
                  "text-[11px]",
                  killSignal === "9"
                    ? "text-[var(--color-destructive)]"
                    : "text-[var(--color-muted-foreground)]",
                )}
              >
                {killSignal === "9"
                  ? t("process.sigkillHint")
                  : t("process.sigtermHint")}
              </p>
            </div>

            <div className="rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] px-3 py-2 font-mono text-xs text-[var(--color-foreground)]">
              kill -{killSignal} {killTarget.pid}
            </div>

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setKillTarget(null)}
              >
                {t("common.cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                onClick={handleConfirmKill}
              >
                {t("process.confirmKill")}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
