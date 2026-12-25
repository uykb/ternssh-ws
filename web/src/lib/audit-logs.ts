export type AuditRiskLevel = "low" | "medium" | "high" | "critical";
export type AuditResult = "success" | "denied" | "error";

export interface AuditLogRecord {
  id: string;
  requestId: string | null;
  actorType: string;
  actorId: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  riskLevel: AuditRiskLevel | string;
  result: AuditResult | string;
  metadata: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
}

export interface AuditLogQuery {
  action?: string;
  riskLevel?: AuditRiskLevel | "";
  result?: AuditResult | "";
  q?: string;
  limit?: number;
  offset?: number;
}

export interface AuditLogsResponse {
  logs: AuditLogRecord[];
  total: number;
}

export async function listAuditLogs(
  query: AuditLogQuery = {},
): Promise<AuditLogsResponse> {
  const params = new URLSearchParams();
  if (query.action?.trim()) params.set("action", query.action.trim());
  if (query.riskLevel) params.set("riskLevel", query.riskLevel);
  if (query.result) params.set("result", query.result);
  if (query.q?.trim()) params.set("q", query.q.trim());
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  if (query.offset !== undefined) params.set("offset", String(query.offset));

  const qs = params.toString();
  const response = await fetch(`/api/v1/audit-logs${qs ? `?${qs}` : ""}`, {
    headers: {
      "Content-Type": "application/json",
    },
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? `Request failed (${response.status})`);
  }

  const data = (await response.json()) as Partial<AuditLogsResponse>;
  return {
    logs: data.logs ?? [],
    total: typeof data.total === "number" ? data.total : (data.logs?.length ?? 0),
  };
}
