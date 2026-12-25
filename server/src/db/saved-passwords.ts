import {
  computeDedupHmac,
  decryptSecret,
  encryptSecret,
  isEncryptedEnvelope,
  maskSecretPreview,
} from "../lib/crypto-envelope";
import { newId } from "../lib/id";

export interface SavedPasswordRecord {
  id: string;
  user_id: string;
  name: string;
  value: string;
  value_hmac?: string | null;
  created_at: string;
  updated_at: string;
}

export interface SavedPasswordPublic {
  id: string;
  name: string;
  maskedPreview: string;
  created_at: string;
  updated_at: string;
}

async function resolvePlaintext(
  record: SavedPasswordRecord,
  env?: Env,
): Promise<string> {
  if (env) {
    return decryptSecret(env, record.value, {
      table: "saved_passwords",
      userId: record.user_id,
      recordId: record.id,
    });
  }
  return record.value;
}

async function toPublic(
  record: SavedPasswordRecord,
  env?: Env,
  knownPlaintext?: string,
): Promise<SavedPasswordPublic> {
  let preview = "••••";
  if (knownPlaintext !== undefined) {
    preview = maskSecretPreview(knownPlaintext);
  } else if (env || !isEncryptedEnvelope(record.value)) {
    try {
      const plain = await resolvePlaintext(record, env);
      preview = maskSecretPreview(plain);
    } catch {
      preview = "••••";
    }
  }

  return {
    id: record.id,
    name: record.name,
    maskedPreview: preview,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

export async function listSavedPasswords(
  db: D1Database,
  userId: string,
  env?: Env,
): Promise<SavedPasswordPublic[]> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id, name, value, created_at, updated_at
       FROM saved_passwords
       WHERE user_id = ?
       ORDER BY updated_at DESC, created_at DESC`,
    )
    .bind(userId)
    .all<SavedPasswordRecord>();

  const rows = results ?? [];
  return Promise.all(rows.map((row) => toPublic(row, env)));
}

export async function getSavedPasswordValue(
  db: D1Database,
  userId: string,
  passwordId: string,
  env?: Env,
): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT id, user_id, name, value, created_at, updated_at
       FROM saved_passwords
       WHERE id = ? AND user_id = ?`,
    )
    .bind(passwordId, userId)
    .first<SavedPasswordRecord>();

  if (!row) return null;
  return resolvePlaintext(row, env);
}

export async function upsertSavedPassword(
  db: D1Database,
  userId: string,
  input: { name: string; value: string },
  env?: Env,
): Promise<SavedPasswordPublic> {
  const name = input.name.trim() || "Password";
  const value = input.value;
  const valueHmac = env ? await computeDedupHmac(env, userId, value) : null;

  let existing: SavedPasswordRecord | null = null;
  if (valueHmac) {
    existing = await db
      .prepare(
        `SELECT id, user_id, name, value, created_at, updated_at
         FROM saved_passwords
         WHERE user_id = ? AND value_hmac = ?`,
      )
      .bind(userId, valueHmac)
      .first<SavedPasswordRecord>();
  }

  if (!existing) {
    existing = await db
      .prepare(
        `SELECT id, user_id, name, value, created_at, updated_at
         FROM saved_passwords
         WHERE user_id = ? AND value_hmac IS NULL AND value = ?`,
      )
      .bind(userId, value)
      .first<SavedPasswordRecord>();
  }

  if (existing) {
    const storedValue = env
      ? await encryptSecret(env, value, {
          table: "saved_passwords",
          userId,
          recordId: existing.id,
        })
      : value;

    await db
      .prepare(
        `UPDATE saved_passwords
         SET name = ?, value = ?, value_hmac = ?, updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(name, storedValue, valueHmac, existing.id, userId)
      .run();

    const updated = await db
      .prepare(
        `SELECT id, user_id, name, value, created_at, updated_at
         FROM saved_passwords WHERE id = ? AND user_id = ?`,
      )
      .bind(existing.id, userId)
      .first<SavedPasswordRecord>();

    if (!updated) throw new Error("failed to update saved password");
    return toPublic(updated, env, value);
  }

  const id = newId();
  const storedValue = env
    ? await encryptSecret(env, value, {
        table: "saved_passwords",
        userId,
        recordId: id,
      })
    : value;

  await db
    .prepare(
      `INSERT INTO saved_passwords (id, user_id, name, value, value_hmac)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(id, userId, name, storedValue, valueHmac)
    .run();

  const created = await db
    .prepare(
      `SELECT id, user_id, name, value, created_at, updated_at
       FROM saved_passwords WHERE id = ? AND user_id = ?`,
    )
    .bind(id, userId)
    .first<SavedPasswordRecord>();

  if (!created) throw new Error("failed to create saved password");
  return toPublic(created, env, value);
}

export async function deleteSavedPassword(
  db: D1Database,
  userId: string,
  passwordId: string,
): Promise<boolean> {
  const result = await db
    .prepare("DELETE FROM saved_passwords WHERE id = ? AND user_id = ?")
    .bind(passwordId, userId)
    .run();

  return (result.meta.changes ?? 0) > 0;
}
