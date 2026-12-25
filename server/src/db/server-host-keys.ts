import { newId } from "../lib/id";

export interface ServerHostKeyRecord {
  id: string;
  user_id: string;
  server_id: string;
  host: string;
  port: number;
  key_type: string;
  fingerprint_sha256: string;
  public_key_b64: string;
  trust_source: string;
  created_at: string;
  updated_at: string;
}

export interface ServerHostKeyPublic {
  id: string;
  keyType: string;
  fingerprint: string;
  trustSource: string;
  updatedAt: string;
}

function toPublic(record: ServerHostKeyRecord): ServerHostKeyPublic {
  return {
    id: record.id,
    keyType: record.key_type,
    fingerprint: record.fingerprint_sha256,
    trustSource: record.trust_source,
    updatedAt: record.updated_at,
  };
}

export async function listServerHostKeyRecords(
  db: D1Database,
  userId: string,
  serverId: string,
): Promise<ServerHostKeyRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id, server_id, host, port, key_type, fingerprint_sha256,
              public_key_b64, trust_source, created_at, updated_at
       FROM server_host_keys
       WHERE user_id = ? AND server_id = ?
       ORDER BY updated_at DESC, created_at DESC`,
    )
    .bind(userId, serverId)
    .all<ServerHostKeyRecord>();

  return results ?? [];
}

export async function listServerHostKeys(
  db: D1Database,
  userId: string,
  serverId: string,
): Promise<ServerHostKeyPublic[]> {
  const records = await listServerHostKeyRecords(db, userId, serverId);
  return records.map(toPublic);
}

export async function getServerHostKey(
  db: D1Database,
  userId: string,
  serverId: string,
  keyType: string,
): Promise<ServerHostKeyRecord | null> {
  return db
    .prepare(
      `SELECT id, user_id, server_id, host, port, key_type, fingerprint_sha256,
              public_key_b64, trust_source, created_at, updated_at
       FROM server_host_keys
       WHERE user_id = ? AND server_id = ? AND key_type = ?`,
    )
    .bind(userId, serverId, keyType)
    .first<ServerHostKeyRecord>();
}

export async function upsertServerHostKey(
  db: D1Database,
  input: {
    userId: string;
    serverId: string;
    host: string;
    port: number;
    keyType: string;
    fingerprintSha256: string;
    publicKeyB64: string;
    trustSource?: string;
  },
): Promise<ServerHostKeyRecord> {
  const id = newId();
  const trustSource = input.trustSource ?? "tofu";

  await db
    .prepare(
      `INSERT INTO server_host_keys (
         id, user_id, server_id, host, port, key_type,
         fingerprint_sha256, public_key_b64, trust_source, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(server_id, key_type) DO UPDATE SET
         host = excluded.host,
         port = excluded.port,
         fingerprint_sha256 = excluded.fingerprint_sha256,
         public_key_b64 = excluded.public_key_b64,
         trust_source = excluded.trust_source,
         updated_at = datetime('now')`,
    )
    .bind(
      id,
      input.userId,
      input.serverId,
      input.host,
      input.port,
      input.keyType,
      input.fingerprintSha256,
      input.publicKeyB64,
      trustSource,
    )
    .run();

  const saved = await getServerHostKey(
    db,
    input.userId,
    input.serverId,
    input.keyType,
  );
  if (!saved) {
    throw new Error("Failed to save server host key");
  }
  return saved;
}

export async function deleteServerHostKeys(
  db: D1Database,
  userId: string,
  serverId: string,
): Promise<number> {
  const result = await db
    .prepare(
      "DELETE FROM server_host_keys WHERE user_id = ? AND server_id = ?",
    )
    .bind(userId, serverId)
    .run();

  return result.meta.changes ?? 0;
}
