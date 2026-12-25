import { useCallback, useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { GlassSelect } from "@/components/ui/glass-select";
import { Input } from "@/components/ui/input";
import { useI18n } from "@/i18n";
import {
  listAuditLogs,
  type AuditLogRecord,
  type AuditResult,
  type AuditRiskLevel,
} from "@/lib/audit-logs";
import { useViewport } from "@/lib/use-viewport";
import { cn } from "@/lib/utils";

const PAGE_SIZE = 50;

function interpolate(
  template: string,
  params?: Record<string, string | number>,
): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_, name: string) =>
    params[name] !== undefined ? String(params[name]) : `{${name}}`,
  );
}

function riskBadgeClass(level: string): string {
  switch (level) {
    case "critical":
      return "border-red-500/45 bg-red-500/14 text-red-700 dark:border-red-400/45 dark:bg-red-500/20 dark:text-red-300";
    case "high":
      return "border-orange-500/45 bg-orange-500/14 text-orange-700 dark:border-orange-400/45 dark:bg-orange-500/20 dark:text-orange-300";
    case "medium":
      return "border-amber-500/45 bg-amber-500/14 text-amber-800 dark:border-amber-400/45 dark:bg-amber-500/20 dark:text-amber-200";
    default:
      return "text-[var(--color-muted-foreground)]";
  }
}

function resultBadgeClass(result: string): string {
  switch (result) {
    case "success":
      return "border-emerald-500/40 bg-emerald-500/14 text-emerald-800 dark:border-emerald-400/40 dark:bg-emerald-500/20 dark:text-emerald-300";
    case "denied":
      return "border-amber-500/45 bg-amber-500/14 text-amber-800 dark:border-amber-400/45 dark:bg-amber-500/20 dark:text-amber-200";
    case "error":
      return "border-red-500/45 bg-red-500/14 text-red-700 dark:border-red-400/45 dark:bg-red-500/20 dark:text-red-300";
    default:
      return "text-[var(--color-muted-foreground)]";
  }
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString();
}

export function AuditLogsSection() {
  const { t, locale } = useI18n();
  const { isMobile } = useViewport();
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

  const [queryInput, setQueryInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [riskLevel, setRiskLevel] = useState<AuditRiskLevel | "">("");
  const [resultFilter, setResultFilter] = useState<AuditResult | "">("");
  const [page, setPage] = useState(0);
  const [logs, setLogs] = useState<AuditLogRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(queryInput.trim());
      setPage(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  const fetchLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listAuditLogs({
        q: debouncedQuery || undefined,
        riskLevel: riskLevel || undefined,
        result: resultFilter || undefined,
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
      });
      setLogs(res.logs);
      setTotal(res.total);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : tf("audit.loadFailed", "加载审计日志失败", "Failed to load audit logs"),
      );
    } finally {
      setLoading(false);
    }
  }, [debouncedQuery, page, resultFilter, riskLevel, tf]);

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  const riskLabel = (level: string) => {
    switch (level) {
      case "low":
        return tf("audit.risk.low", "Low", "Low");
      case "medium":
        return tf("audit.risk.medium", "Medium", "Medium");
      case "high":
        return tf("audit.risk.high", "High", "High");
      case "critical":
        return tf("audit.risk.critical", "Critical", "Critical");
      default:
        return level;
    }
  };

  const resultLabel = (res: string) => {
    switch (res) {
      case "success":
        return tf("audit.result.success", "成功", "Success");
      case "denied":
        return tf("audit.result.denied", "拒绝", "Denied");
      case "error":
        return tf("audit.result.error", "错误", "Error");
      default:
        return res;
    }
  };

  const renderDetails = (record: AuditLogRecord) => (
    <div className="mt-2.5 min-w-0 space-y-2 overflow-hidden rounded-xl border border-[var(--glass-border)] bg-[var(--glass-input-bg)] p-3 text-xs">
      <div className="grid grid-cols-1 gap-1.5 text-[11px] sm:grid-cols-2">
        <div className="min-w-0">
          <span className="text-[var(--color-muted-foreground)]">
            {tf("audit.target", "目标", "Target")}:{" "}
          </span>
          <span className="font-mono break-all text-[var(--color-foreground)]">
            {[record.targetType, record.targetId].filter(Boolean).join(":") || "—"}
          </span>
        </div>
        <div className="min-w-0">
          <span className="text-[var(--color-muted-foreground)]">
            {tf("audit.ip", "来源 IP", "Source IP")}:{" "}
          </span>
          <span className="font-mono break-all text-[var(--color-foreground)]">
            {record.ip || "—"}
          </span>
        </div>
        {record.requestId && (
          <div className="min-w-0 sm:col-span-2">
            <span className="text-[var(--color-muted-foreground)]">
              {tf("audit.requestId", "请求 ID", "Request ID")}:{" "}
            </span>
            <span className="font-mono break-all text-[var(--color-foreground)]">
              {record.requestId}
            </span>
          </div>
        )}
      </div>

      <div className="min-w-0 space-y-1">
        <div className="text-[11px] font-medium text-[var(--color-muted-foreground)]">
          {tf("audit.metadataTitle", "脱敏详情 (Metadata)", "Redacted Details (Metadata)")}
        </div>
        {record.metadata && Object.keys(record.metadata).length > 0 ? (
          <pre className="max-h-48 max-w-full overflow-auto rounded-lg border border-[var(--glass-border)] bg-[var(--color-background)]/40 p-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap break-all text-[var(--color-foreground)] sm:whitespace-pre sm:break-normal">
            {JSON.stringify(record.metadata, null, 2)}
          </pre>
        ) : (
          <p className="text-[11px] text-[var(--color-muted-foreground)]">
            {tf("audit.noMetadata", "无附加元数据", "No metadata recorded")}
          </p>
        )}
      </div>
    </div>
  );

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold">
            {tf("header.settingsAudit", "审计日志", "Audit Logs")}
          </h3>
          <p className="mt-1 text-[11px] text-[var(--color-muted-foreground)]">
            {tf(
              "header.settingsAuditHint",
              "查看关键安全操作、权限变更与风险审计记录",
              "Review security-sensitive actions, permission changes, and risk audit events",
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge>
            {tf("audit.totalCount", "共 {total} 条记录", "{total} events", {
              total,
            })}
          </Badge>
          <Button
            type="button"
            variant="secondary"
            size="icon-sm"
            aria-label={t("common.refresh")}
            disabled={loading}
            onClick={() => void fetchLogs()}
          >
            <RefreshCw
              className={loading ? "h-3.5 w-3.5 animate-spin" : "h-3.5 w-3.5"}
            />
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto]">
        <div className="relative min-w-0">
          <Search className="pointer-events-none absolute top-1/2 left-3.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--color-muted-foreground)]" />
          <Input
            value={queryInput}
            placeholder={tf(
              "audit.searchPlaceholder",
              "搜索操作、目标、操作者或 IP…",
              "Search action, target, actor, or IP...",
            )}
            className="h-9 pl-9 pr-8 text-[16px] sm:text-xs"
            onChange={(event) => setQueryInput(event.target.value)}
          />
          {queryInput && (
            <button
              type="button"
              aria-label={t("common.close")}
              className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer text-[var(--color-muted-foreground)] hover:text-[var(--color-foreground)]"
              onClick={() => setQueryInput("")}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 sm:contents">
          <GlassSelect
            size="sm"
            wrapperClassName="w-full sm:w-auto"
            className="h-9 w-full sm:w-auto"
            aria-label={tf("audit.colRisk", "风险", "Risk")}
            value={riskLevel}
            onChange={(event) => {
              setRiskLevel(event.target.value as AuditRiskLevel | "");
              setPage(0);
            }}
          >
            <option value="">{tf("audit.riskAll", "全部风险", "All Risks")}</option>
            <option value="low">{riskLabel("low")}</option>
            <option value="medium">{riskLabel("medium")}</option>
            <option value="high">{riskLabel("high")}</option>
            <option value="critical">{riskLabel("critical")}</option>
          </GlassSelect>

          <GlassSelect
            size="sm"
            wrapperClassName="w-full sm:w-auto"
            className="h-9 w-full sm:w-auto"
            aria-label={tf("audit.colResult", "结果", "Result")}
            value={resultFilter}
            onChange={(event) => {
              setResultFilter(event.target.value as AuditResult | "");
              setPage(0);
            }}
          >
            <option value="">{tf("audit.resultAll", "全部结果", "All Results")}</option>
            <option value="success">{resultLabel("success")}</option>
            <option value="denied">{resultLabel("denied")}</option>
            <option value="error">{resultLabel("error")}</option>
          </GlassSelect>
        </div>
      </div>

      {error && (
        <p className="text-xs text-[var(--color-destructive)]">{error}</p>
      )}

      {loading ? (
        <p className="py-4 text-sm text-[var(--color-muted-foreground)]">
          {tf("audit.loading", "正在加载审计日志…", "Loading audit logs...")}
        </p>
      ) : logs.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-[var(--glass-border)] bg-[var(--glass-pill-bg)]/50 px-4 py-6 text-center text-xs text-[var(--color-muted-foreground)]">
          {tf(
            "audit.empty",
            "没有符合条件的审计日志记录。",
            "No audit logs match the current filters.",
          )}
        </div>
      ) : isMobile ? (
        <div className="min-w-0 space-y-2">
          {logs.map((record) => {
            const expanded = expandedId === record.id;
            return (
              <div
                key={record.id}
                className="min-w-0 overflow-hidden rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-pill-bg)] p-3"
              >
                <button
                  type="button"
                  className="w-full min-w-0 cursor-pointer text-left"
                  onClick={() => setExpandedId(expanded ? null : record.id)}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="min-w-0 font-mono text-xs font-semibold break-all text-[var(--color-foreground)]">
                      {record.action}
                    </span>
                    <ChevronDown
                      className={cn(
                        "mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--color-muted-foreground)] transition-transform",
                        expanded && "rotate-180",
                      )}
                    />
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <Badge className={riskBadgeClass(record.riskLevel)}>
                      {riskLabel(record.riskLevel)}
                    </Badge>
                    <Badge className={resultBadgeClass(record.result)}>
                      {resultLabel(record.result)}
                    </Badge>
                    <span className="max-w-full break-all text-[11px] text-[var(--color-muted-foreground)]">
                      {record.actorId || record.actorType}
                    </span>
                  </div>
                  <div className="mt-1 text-[10px] text-[var(--color-muted-foreground)]">
                    {formatTimestamp(record.createdAt)}
                  </div>
                </button>
                {expanded && renderDetails(record)}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-[var(--glass-border)] bg-[var(--glass-pill-bg)]">
          <div className="grid grid-cols-[1.2fr_1fr_1.3fr_auto_auto_20px] items-center gap-2 border-b border-[var(--glass-border)] px-3.5 py-2 text-[11px] font-medium text-[var(--color-muted-foreground)]">
            <span>{tf("audit.colTime", "时间", "Time")}</span>
            <span>{tf("audit.colActor", "操作者", "Actor")}</span>
            <span>{tf("audit.colAction", "操作", "Action")}</span>
            <span>{tf("audit.colRisk", "风险", "Risk")}</span>
            <span>{tf("audit.colResult", "结果", "Result")}</span>
            <span />
          </div>
          <div className="divide-y divide-[var(--glass-border)]">
            {logs.map((record) => {
              const expanded = expandedId === record.id;
              return (
                <div key={record.id} className="px-3.5 py-2.5">
                  <button
                    type="button"
                    className="grid w-full cursor-pointer grid-cols-[1.2fr_1fr_1.3fr_auto_auto_20px] items-center gap-2 text-left text-xs"
                    onClick={() => setExpandedId(expanded ? null : record.id)}
                  >
                    <span className="truncate text-[11px] tabular-nums text-[var(--color-muted-foreground)]">
                      {formatTimestamp(record.createdAt)}
                    </span>
                    <span className="truncate text-[11px] text-[var(--color-foreground)]">
                      {record.actorId || record.actorType}
                    </span>
                    <span className="truncate font-mono text-[11px] font-medium text-[var(--color-foreground)]">
                      {record.action}
                    </span>
                    <Badge className={riskBadgeClass(record.riskLevel)}>
                      {riskLabel(record.riskLevel)}
                    </Badge>
                    <Badge className={resultBadgeClass(record.result)}>
                      {resultLabel(record.result)}
                    </Badge>
                    <ChevronDown
                      className={cn(
                        "h-3.5 w-3.5 justify-self-end text-[var(--color-muted-foreground)] transition-transform",
                        expanded && "rotate-180",
                      )}
                    />
                  </button>
                  {expanded && renderDetails(record)}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Pagination */}
      {total > PAGE_SIZE && (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={page === 0 || loading}
            onClick={() => setPage((p) => Math.max(0, p - 1))}
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            {tf("audit.prevPage", "上一页", "Previous")}
          </Button>
          <span className="text-xs tabular-nums text-[var(--color-muted-foreground)]">
            {tf("audit.pageInfo", "第 {page} / {totalPages} 页", "Page {page} of {totalPages}", {
              page: page + 1,
              totalPages,
            })}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={page + 1 >= totalPages || loading}
            onClick={() => setPage((p) => p + 1)}
          >
            {tf("audit.nextPage", "下一页", "Next")}
            <ChevronRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      )}
    </section>
  );
}
