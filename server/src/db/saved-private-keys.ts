import {
  computeDedupHmac,
  decryptSecret,
  encryptSecret,
  isEncryptedEnvelope,
  maskSecretPreview,
} from "../lib/crypto-envelope";
import { newId } from "../lib/id";
import { isEncryptedOpenSSHPrivateKey } from "../lib/private-key-credential";

export interface SavedPrivateKeyRecord {
  id: string;
  user_id: string;
  name: string;
  value: string;
  value_hmac?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SavedPrivateKeyPublic {
  id: string;
  name: string;
  maskedPreview: string;
  encrypted: boolean;
  created_at: string;
  updated_at: string;
}

function detectEncryptedPrivateKey(privateKey: string): boolean {
  if (isEncryptedOpenSSHPrivateKey(privateKey)) return true;
  if (privateKey.includes("BEGIN ENCRYPTED PRIVATE KEY")) return true;
  if (privateKey.includes("Proc-Type: 4,ENCRYPTED")) return true;
  return false;
}

async function resolvePlaintext(
  record: SavedPrivateKeyRecord,
  env?: Env,
): Promise<string> {
  if (env) {
    return decryptSecret(env, record.value, {
      table: "saved_private_keys",
      userId: record.user_id,
      recordId: record.id,
    });
  }
  return record.value;
}

async function toPublic(
  record: SavedPrivateKeyRecord,
  env?: Env,
  knownPlaintext?: string,
): Promise<SavedPrivateKeyPublic> {
  let preview = "Private Key ••••";
  let encrypted = false;

  if (knownPlaintext !== undefined) {
    preview = maskSecretPreview(knownPlaintext);
    encrypted = detectEncryptedPrivateKey(knownPlaintext);
  } else if (env || !isEncryptedEnvelope(record.value)) {
    try {
      const plain = await resolvePlaintext(record, env);
      preview = maskSecretPreview(plain);
      encrypted = detectEncryptedPrivateKey(plain);
    } catch {
      preview = "Private Key ••••";
    }
  }

  return {
    id: record.id,
    name: record.name,
    maskedPreview: preview,
    encrypted,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

export async function listSavedPrivateKeys(
  db: D1Database,
  userId: string,
  env?: Env,
): Promise<SavedPrivateKeyPublic[]> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id, name, value, created_at, updated_at
       FROM saved_private_keys
       WHERE user_id = ?
       ORDER BY updated_at DESC, created_at DESC`,
    )
    .bind(userId)
    .all<SavedPrivateKeyRecord>();

  const rows = results ?? [];
  return Promise.all(rows.map((row) => toPublic(row, env)));
}

export async function getSavedPrivateKeyValue(
  db: D1Database,
  userId: string,
  keyId: string,
  env?: Env,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT id, user_id, name, value, created_at, updated_at
       FROM saved_private_keys
       WHERE id = ? AND user_id = ?`,
    )
    .bind(keyId, userId)
    .first<SavedPrivateKeyRecord>();

  if (!row) return null;
  return resolvePlaintext(row, env);
}

export async function upsertSavedPrivateKey(
  db: D1Database,
  userId: string,
  input: { name: string; value: string },
  env?: Env,
): Promise<SavedPrivateKeyPublic> {
  const name = input.name.trim() || "Private key";
  const value = input.value.trim();
  const valueHmac = env ? await computeDedupHmac(env, userId, value) : null;

  let existing: SavedPrivateKeyRecord | null = null;
  if (valueHmac) {
    existing = await db
      .prepare(
        `SELECT id, user_id, name, value, created_at, updated_at
         FROM saved_private_keys
         WHERE user_id = ? AND value_hmac = ?`,
      )
      .bind(userId, valueHmac)
      .first<SavedPrivateKeyRecord>();
  }

  if (!existing) {
    existing = await db
      .prepare(
        `SELECT id, user_id, name, value, created_at, updated_at
         FROM saved_private_keys
         WHERE user_id = ? AND value_hmac IS NULL AND value = ?`,
      )
      .bind(userId, value)
      .first<SavedPrivateKeyRecord>();
  }

  if (existing) {
    const storedValue = env
      ? await encryptSecret(env, value, {
          table: "saved_private_keys",
          userId,
          recordId: existing.id,
        })
      : value;

    await db
      .prepare(
        `UPDATE saved_private_keys
         SET name = ?, value = ?, value_hmac = ?, updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(name, storedValue, valueHmac, existing.id, userId)
      .run();

    const updated = await db
      .prepare(
        `SELECT id, user_id, name, value, created_at, updated_at
         FROM saved_private_keys WHERE id = ? AND user_id = ?`,
      )
      .bind(existing.id, userId)
      .first<SavedPrivateKeyRecord>();

    if (!updated) throw new Error("failed to update saved private key");
    return toPublic(updated, env, value);
  }

  const id = newId();
  const storedValue = env
    ? await encryptSecret(env, value, {
        table: "saved_private_keys",
        userId,
        recordId: id,
      })
    : value;

  await db
    .prepare(
      `INSERT INTO saved_private_keys (id, user_id, name, value, value_hmac)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(id, userId, name, storedValue, valueHmac)
    .run();

  const created = await db
    .prepare(
      `SELECT id, user_id, name, value, created_at, updated_at
       FROM saved_private_keys WHERE id = ? AND user_id = ?`,
    )
    .bind(id, userId)
    .first<SavedPrivateKeyRecord>();

  if (!created) throw new Error("failed to create saved private key");
  return toPublic(created, env, value);
}

export async function deleteSavedPrivateKey(
  db: D1Database,
  userId: string,
  keyId: string,
): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM saved_private_keys WHERE id = ? AND user_id = ?")
    .bind(keyId, userId)
    .run();

  return (result.meta.changes ?? 0) > 0;
}
