import { newId } from "./id";
import { redactValue, safeLogError } from "./redact";

export interface AuditLogInput {
  userId: string;
  requestId?: string;
  actorType?: "human" | "mcp_token" | "system";
  actorId?: string;
  action: string;
  targetType?: string;
  targetId?: string;
  riskLevel?: "low" | "medium" | "high" | "critical";
  result: "success" | "denied" | "error";
  metadata?: Record<string, unknown>;
  ip?: string | null;
}

const MAX_METADATA_JSON_LENGTH = 8192;

function serializeMetadata(
  metadata?: Record<string, unknown>,
): string | null {
  if (!metadata) return null;
  try {
    const redacted = redactValue(metadata);
    const json = JSON.stringify(redacted);
    if (!json) return null;
    if (json.length <= MAX_METADATA_JSON_LENGTH) {
      return json;
    }
    return JSON.stringify({
      truncated: true,
      preview: json.slice(0, MAX_METADATA_JSON_LENGTH - 64),
    });
  } catch {
    return null;
  }
}

export async function writeAuditLog(
  db: D1Database,
  input: AuditLogInput,
): Promise<void> {
  try {
    const id = newId();
    const metadataJson = serializeMetadata(input.metadata);
    await db
      .prepare(
        `INSERT INTO audit_logs (
           id, user_id, request_id, actor_type, actor_id,
           action, target_type, target_id, risk_level, result,
           metadata_json, ip
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        input.userId,
        input.requestId ?? null,
        input.actorType ?? "human",
        input.actorId ?? input.userId,
        input.action,
        input.targetType ?? null,
        input.targetId ?? null,
        input.riskLevel ?? "low",
        input.result,
        metadataJson,
        input.ip ?? null,
      )
      .run();
  } catch (error) {
    safeLogError("audit log write failed", error, {
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId,
    });
  }
}
