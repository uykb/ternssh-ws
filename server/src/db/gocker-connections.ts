import {
  decryptSecret,
  encryptSecretStrict,
  maskSecretPreview,
} from "../lib/crypto-envelope";
import { newId } from "../lib/id";

export type GockerMode = "cli" | "http";

export interface GockerConnectionRecord {
  id: string;
  user_id: string;
  server_id: string;
  enabled: number;
  mode: GockerMode;
  endpoint_url: string;
  api_token_enc: string | null;
  network_profile_id: string | null;
  last_seen_version: string | null;
  last_checked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface GockerConnectionPublic {
  id: string;
  serverId: string;
  enabled: boolean;
  mode: GockerMode;
  endpointUrl: string;
  hasApiToken: boolean;
  apiTokenMasked: string;
  networkProfileId: string | null;
  lastSeenVersion: string | null;
  lastCheckedAt: string | null;
  updatedAt: string;
}

export function serializeGockerConnection(
  row: GockerConnectionRecord,
): GockerConnectionPublic {
  return {
    id: row.id,
    serverId: row.server_id,
    enabled: row.enabled === 1,
    mode: row.mode === "http" ? "http" : "cli",
    endpointUrl: row.endpoint_url,
    hasApiToken: Boolean(row.api_token_enc),
    apiTokenMasked: row.api_token_enc ? maskSecretPreview("gkr_********") : "",
    networkProfileId: row.network_profile_id,
    lastSeenVersion: row.last_seen_version,
    lastCheckedAt: row.last_checked_at,
    updatedAt: row.updated_at,
  };
}

export async function getGockerConnection(
  db: D1Database,
  userId: string,
  serverId: string,
): Promise<GockerConnectionRecord | null> {
  return db
    .prepare(
      "SELECT * FROM gocker_connections WHERE user_id = ? AND server_id = ?",
    )
    .bind(userId, serverId)
    .first<GockerConnectionRecord>();
}

export async function upsertGockerConnection(
  db: D1Database,
  env: Env,
  userId: string,
  serverId: string,
  input: {
    enabled: boolean;
    mode: GockerMode;
    endpointUrl: string;
    apiToken?: string | null;
    clearApiToken?: boolean;
    networkProfileId?: string | null;
  },
): Promise<GockerConnectionPublic> {
  const existing = await getGockerConnection(db, userId, serverId);
  const id = existing?.id ?? newId();

  let apiTokenEnc = existing?.api_token_enc ?? null;
  if (input.clearApiToken) {
    apiTokenEnc = null;
  } else if (typeof input.apiToken === "string" && input.apiToken.trim()) {
    apiTokenEnc = await encryptSecretStrict(env, input.apiToken.trim(), {
      table: "gocker_connections",
      userId,
      recordId: id,
    });
  }

  const endpointUrl = input.endpointUrl.trim().replace(/\/+$/, "");
  const networkProfileId = input.networkProfileId?.trim() || null;

  if (existing) {
    await db
      .prepare(
        `UPDATE gocker_connections
         SET enabled = ?, mode = ?, endpoint_url = ?, api_token_enc = ?, network_profile_id = ?, updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(
        input.enabled ? 1 : 0,
        input.mode,
        endpointUrl,
        apiTokenEnc,
        networkProfileId,
        id,
        userId,
      )
      .run();
  } else {
    await db
      .prepare(
        `INSERT INTO gocker_connections (id, user_id, server_id, enabled, mode, endpoint_url, api_token_enc, network_profile_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        userId,
        serverId,
        input.enabled ? 1 : 0,
        input.mode,
        endpointUrl,
        apiTokenEnc,
        networkProfileId,
      )
      .run();
  }

  const saved = await getGockerConnection(db, userId, serverId);
  if (!saved) throw new Error("Failed to read saved Gocker connection");
  return serializeGockerConnection(saved);
}

export async function updateGockerHealthStatus(
  db: D1Database,
  userId: string,
  serverId: string,
  version: string | null,
): Promise<void> {
  await db
    .prepare(
      `UPDATE gocker_connections
       SET last_seen_version = ?, last_checked_at = datetime('now'), updated_at = datetime('now')
       WHERE user_id = ? AND server_id = ?`,
    )
    .bind(version, userId, serverId)
    .run();
}

export async function deleteGockerConnection(
  db: D1Database,
  userId: string,
  serverId: string,
): Promise<boolean> {
  const res = await db
    .prepare(
      "DELETE FROM gocker_connections WHERE user_id = ? AND server_id = ?",
    )
    .bind(userId, serverId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function decryptGockerApiToken(
  env: Env,
  record: GockerConnectionRecord,
): Promise<string | null> {
  if (!record.api_token_enc) return null;
  return decryptSecret(env, record.api_token_enc, {
    table: "gocker_connections",
    userId: record.user_id,
    recordId: record.id,
  });
}
