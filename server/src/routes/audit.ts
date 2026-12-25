import { Hono } from "hono";
import { jsonError } from "../lib/http";
import type { Variables } from "../types";

export const auditRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

const VALID_RISK_LEVELS = new Set(["low", "medium", "high", "critical"]);
const VALID_RESULTS = new Set(["success", "denied", "error"]);

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

interface AuditLogRow {
  id: string;
  request_id: string | null;
  actor_type: string;
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  risk_level: string;
  result: string;
  metadata_json: string | null;
  ip: string | null;
  created_at: string;
}

function parseLimit(raw: string | undefined): number {
  if (!raw) return DEFAULT_LIMIT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_LIMIT;
  return Math.min(parsed, MAX_LIMIT);
}

function parseOffset(raw: string | undefined): number {
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return parsed;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function parseMetadata(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return null;
  }
}

auditRoutes.get("/", async (c) => {
  const user = c.get("user");

  const action = c.req.query("action")?.trim() || "";
  const riskLevel = c.req.query("riskLevel")?.trim().toLowerCase() || "";
  const result = c.req.query("result")?.trim().toLowerCase() || "";
  const q = c.req.query("q")?.trim() || "";
  const limit = parseLimit(c.req.query("limit"));
  const offset = parseOffset(c.req.query("offset"));

  const whereClauses: string[] = ["user_id = ?"];
  const bindings: unknown[] = [user.id];

  if (action) {
    whereClauses.push("action = ?");
    bindings.push(action);
  }

  if (riskLevel) {
    if (!VALID_RISK_LEVELS.has(riskLevel)) {
      return jsonError(
        c,
        400,
        "riskLevel must be one of: low, medium, high, critical",
      );
    }
    whereClauses.push("risk_level = ?");
    bindings.push(riskLevel);
  }

  if (result) {
    if (!VALID_RESULTS.has(result)) {
      return jsonError(
        c,
        400,
        "result must be one of: success, denied, error",
      );
    }
    whereClauses.push("result = ?");
    bindings.push(result);
  }

  if (q) {
    const pattern = `%${escapeLikePattern(q)}%`;
    whereClauses.push(
      `(action LIKE ? ESCAPE '\\' OR COALESCE(actor_id, '') LIKE ? ESCAPE '\\' OR COALESCE(target_type, '') LIKE ? ESCAPE '\\' OR COALESCE(target_id, '') LIKE ? ESCAPE '\\' OR COALESCE(metadata_json, '') LIKE ? ESCAPE '\\' OR COALESCE(ip, '') LIKE ? ESCAPE '\\' OR COALESCE(request_id, '') LIKE ? ESCAPE '\\')`,
    );
    bindings.push(
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
      pattern,
    );
  }

  const whereSql = whereClauses.join(" AND ");

  const [countRow, rowsResult] = await Promise.all([
    c.env.DB.prepare(`SELECT COUNT(*) AS total FROM audit_logs WHERE ${whereSql}`)
      .bind(...bindings)
      .first<{ total: number }>(),
    c.env.DB.prepare(
      `SELECT id, request_id, actor_type, actor_id, action, target_type,
              target_id, risk_level, result, metadata_json, ip, created_at
       FROM audit_logs
       WHERE ${whereSql}
       ORDER BY created_at DESC, rowid DESC
       LIMIT ? OFFSET ?`,
    )
      .bind(...bindings, limit, offset)
      .all<AuditLogRow>(),
  ]);

  const logs = (rowsResult.results ?? []).map((row) => ({
    id: row.id,
    requestId: row.request_id,
    actorType: row.actor_type,
    actorId: row.actor_id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    riskLevel: row.risk_level,
    result: row.result,
    metadata: parseMetadata(row.metadata_json),
    ip: row.ip,
    createdAt: row.created_at,
  }));

  return c.json({
    logs,
    total: Number(countRow?.total ?? 0),
  });
});
