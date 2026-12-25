import { newId } from "../lib/id";
import { DEFAULT_SITE_NAME, normalizeSiteName } from "./site-name";
import type { User } from "../types";

const USER_SELECT_COLUMNS =
  "id, email, display_name, site_name, access_sub, created_at, updated_at";

export async function getUserById(db: D1Database, id: string): Promise<User | null> {
  return db
    .prepare(`SELECT ${USER_SELECT_COLUMNS} FROM users WHERE id = ?`)
    .bind(id)
    .first<User>();
}

export async function getUserByAccessSub(
  db: D1Database,
  accessSub: string,
): Promise<User | null> {
  const normalized = accessSub.trim();
  if (!normalized) return null;
  return db
    .prepare(`SELECT ${USER_SELECT_COLUMNS} FROM users WHERE access_sub = ?`)
    .bind(normalized)
    .first<User>();
}

export async function getUserByEmail(
  db: D1Database,
  email: string,
): Promise<User | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return null;
  return db
    .prepare(
      `SELECT ${USER_SELECT_COLUMNS} FROM users WHERE LOWER(email) = ? LIMIT 1`,
    )
    .bind(normalized)
    .first<User>();
}

function deriveDisplayName(email: string, displayName?: string | null): string {
  const trimmed = displayName?.trim();
  if (trimmed) return trimmed;
  const localPart = email.split("@")[0]?.trim();
  return localPart || email;
}

export async function upsertAccessUser(
  db: D1Database,
  input: {
    sub: string | null;
    email: string;
    displayName?: string | null;
  },
): Promise<User> {
  const email = input.email.trim().toLowerCase();
  const accessSub = input.sub?.trim() || null;
  const displayName = deriveDisplayName(email, input.displayName);

  const bySub = accessSub ? await getUserByAccessSub(db, accessSub) : null;
  if (bySub) {
    const nextDisplayName = input.displayName?.trim() || bySub.display_name || displayName;
    if (bySub.email !== email || bySub.display_name !== nextDisplayName) {
      await db
        .prepare(
          `UPDATE users
           SET email = ?, display_name = ?, updated_at = datetime('now')
           WHERE id = ?`,
        )
        .bind(email, nextDisplayName, bySub.id)
        .run();
    }
    const updated = await getUserById(db, bySub.id);
    if (!updated) throw new Error("Failed to load Access user");
    return updated;
  }

  const byEmail = await getUserByEmail(db, email);
  if (byEmail) {
    const nextDisplayName = input.displayName?.trim() || byEmail.display_name || displayName;
    await db
      .prepare(
        `UPDATE users
         SET access_sub = COALESCE(?, access_sub),
             email = ?,
             display_name = ?,
             updated_at = datetime('now')
         WHERE id = ?`,
      )
      .bind(accessSub, email, nextDisplayName, byEmail.id)
      .run();
    const updated = await getUserById(db, byEmail.id);
    if (!updated) throw new Error("Failed to load Access user");
    return updated;
  }

  const id = newId();
  try {
    await db
      .prepare(
        `INSERT INTO users (id, email, display_name, site_name, access_sub)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(id, email, displayName, DEFAULT_SITE_NAME, accessSub)
      .run();
  } catch (error) {
    const raced =
      (accessSub ? await getUserByAccessSub(db, accessSub) : null) ??
      (await getUserByEmail(db, email));
    if (raced) return raced;
    throw error;
  }

  const created = await getUserById(db, id);
  if (!created) throw new Error("Failed to create Access user");
  return created;
}

export async function updateUserSiteName(
  db: D1Database,
  userId: string,
  siteName: string,
): Promise<User> {
  const normalized = normalizeSiteName(siteName);

  await db
    .prepare(
      "UPDATE users SET site_name = ?, updated_at = datetime('now') WHERE id = ?",
    )
    .bind(normalized, userId)
    .run();

  const user = await getUserById(db, userId);
  if (!user) throw new Error("User not found");
  return user;
}

export async function resetUserSiteName(
  db: D1Database,
  userId: string,
): Promise<void> {
  await db
    .prepare(
      "UPDATE users SET site_name = ?, updated_at = datetime('now') WHERE id = ?",
    )
    .bind(DEFAULT_SITE_NAME, userId)
    .run();
}

export async function ensureDefaultUser(db: D1Database): Promise<User> {
  const existing = await getUserById(db, "default");
  if (existing) return existing;

  await db
    .prepare(
      "INSERT OR IGNORE INTO users (id, email, display_name, site_name) VALUES ('default', NULL, 'Default', ?)",
    )
    .bind(DEFAULT_SITE_NAME)
    .run();

  const user = await getUserById(db, "default");
  if (!user) throw new Error("Failed to create default user");
  return user;
}
