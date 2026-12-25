import {
  decryptSecret,
  encryptSecretStrict,
} from "../lib/crypto-envelope";
import { validateEnvKey } from "../lib/docker-ops";
import { newId } from "../lib/id";

export interface ComposeTemplateRecord {
  id: string;
  user_id: string;
  name: string;
  category: string;
  description: string;
  compose_yaml: string;
  default_env_json: string;
  created_at: string;
  updated_at: string;
}

export interface ComposeTemplatePublic {
  id: string;
  name: string;
  category: string;
  description: string;
  composeYaml: string;
  defaultEnv: Record<string, string>;
  createdAt: string;
  updatedAt: string;
}

export interface EnvSecretSetRecord {
  id: string;
  user_id: string;
  server_id: string | null;
  name: string;
  description: string;
  encrypted_payload: string;
  keys_json: string;
  created_at: string;
  updated_at: string;
}

export interface EnvSecretSetPublic {
  id: string;
  serverId: string | null;
  name: string;
  description: string;
  keys: string[];
  createdAt: string;
  updatedAt: string;
}

function parseJsonObject(raw: string): Record<string, string> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        out[k] = String(v ?? "");
      }
      return out;
    }
  } catch {
    // ignore
  }
  return {};
}

function parseStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((v): v is string => typeof v === "string");
    }
  } catch {
    // ignore
  }
  return [];
}

function serializeTemplate(row: ComposeTemplateRecord): ComposeTemplatePublic {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    description: row.description,
    composeYaml: row.compose_yaml,
    defaultEnv: parseJsonObject(row.default_env_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function serializeEnvSet(row: EnvSecretSetRecord): EnvSecretSetPublic {
  return {
    id: row.id,
    serverId: row.server_id,
    name: row.name,
    description: row.description,
    keys: parseStringArray(row.keys_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function normalizeEnvEntries(
  raw: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(raw)) {
    const key = validateEnvKey(rawKey);
    out[key] = String(rawVal ?? "");
  }
  return out;
}

export async function listComposeTemplates(
  db: D1Database,
  userId: string,
): Promise<ComposeTemplatePublic[]> {
  const res = await db
    .prepare(
      "SELECT * FROM compose_templates WHERE user_id = ? ORDER BY updated_at DESC",
    )
    .bind(userId)
    .all<ComposeTemplateRecord>();
  return (res.results ?? []).map(serializeTemplate);
}

export async function createComposeTemplate(
  db: D1Database,
  userId: string,
  input: {
    name: string;
    category?: string;
    description?: string;
    composeYaml: string;
    defaultEnv?: Record<string, string>;
  },
): Promise<ComposeTemplatePublic> {
  const id = newId();
  const category =
    input.category === "database" || input.category === "infra"
      ? input.category
      : "app";
  const defaultEnvJson = JSON.stringify(input.defaultEnv ?? {});
  await db
    .prepare(
      `INSERT INTO compose_templates (id, user_id, name, category, description, compose_yaml, default_env_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      userId,
      input.name.trim(),
      category,
      (input.description ?? "").trim(),
      input.composeYaml,
      defaultEnvJson,
    )
    .run();

  const created = await db
    .prepare("SELECT * FROM compose_templates WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<ComposeTemplateRecord>();
  if (!created) throw new Error("Failed to read created template");
  return serializeTemplate(created);
}

export async function deleteComposeTemplate(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const res = await db
    .prepare("DELETE FROM compose_templates WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function listEnvSecretSets(
  db: D1Database,
  userId: string,
  serverId?: string | null,
): Promise<EnvSecretSetPublic[]> {
  if (serverId) {
    const res = await db
      .prepare(
        "SELECT * FROM env_secret_sets WHERE user_id = ? AND (server_id IS NULL OR server_id = ?) ORDER BY updated_at DESC",
      )
      .bind(userId, serverId)
      .all<EnvSecretSetRecord>();
    return (res.results ?? []).map(serializeEnvSet);
  }
  const res = await db
    .prepare(
      "SELECT * FROM env_secret_sets WHERE user_id = ? ORDER BY updated_at DESC",
    )
    .bind(userId)
    .all<EnvSecretSetRecord>();
  return (res.results ?? []).map(serializeEnvSet);
}

export async function createEnvSecretSet(
  db: D1Database,
  env: Env,
  userId: string,
  input: {
    name: string;
    description?: string;
    serverId?: string | null;
    entries: Record<string, string>;
  },
): Promise<EnvSecretSetPublic> {
  const id = newId();
  const normalized = normalizeEnvEntries(input.entries);
  const keys = Object.keys(normalized);
  const encrypted = await encryptSecretStrict(env, JSON.stringify(normalized), {
    table: "env_secret_sets",
    userId,
    recordId: id,
  });

  await db
    .prepare(
      `INSERT INTO env_secret_sets (id, user_id, server_id, name, description, encrypted_payload, keys_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      userId,
      input.serverId?.trim() || null,
      input.name.trim(),
      (input.description ?? "").trim(),
      encrypted,
      JSON.stringify(keys),
    )
    .run();

  const row = await db
    .prepare("SELECT * FROM env_secret_sets WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<EnvSecretSetRecord>();
  if (!row) throw new Error("Failed to read created env secret set");
  return serializeEnvSet(row);
}

export async function updateEnvSecretSet(
  db: D1Database,
  env: Env,
  userId: string,
  id: string,
  input: {
    name?: string;
    description?: string;
    serverId?: string | null;
    entries?: Record<string, string>;
  },
): Promise<EnvSecretSetPublic | null> {
  const existing = await db
    .prepare("SELECT * FROM env_secret_sets WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<EnvSecretSetRecord>();
  if (!existing) return null;

  let encryptedPayload = existing.encrypted_payload;
  let keysJson = existing.keys_json;
  if (input.entries) {
    const normalized = normalizeEnvEntries(input.entries);
    encryptedPayload = await encryptSecretStrict(
      env,
      JSON.stringify(normalized),
      {
        table: "env_secret_sets",
        userId,
        recordId: id,
      },
    );
    keysJson = JSON.stringify(Object.keys(normalized));
  }

  const nextName = input.name !== undefined ? input.name.trim() : existing.name;
  const nextDesc =
    input.description !== undefined
      ? input.description.trim()
      : existing.description;
  const nextServerId =
    input.serverId !== undefined
      ? input.serverId?.trim() || null
      : existing.server_id;

  await db
    .prepare(
      `UPDATE env_secret_sets
       SET name = ?, description = ?, server_id = ?, encrypted_payload = ?, keys_json = ?, updated_at = datetime('now')
       WHERE id = ? AND user_id = ?`,
    )
    .bind(nextName, nextDesc, nextServerId, encryptedPayload, keysJson, id, userId)
    .run();

  const updated = await db
    .prepare("SELECT * FROM env_secret_sets WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<EnvSecretSetRecord>();
  return updated ? serializeEnvSet(updated) : null;
}

export async function deleteEnvSecretSet(
  db: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const res = await db
    .prepare("DELETE FROM env_secret_sets WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function resolveEnvSecretSetValues(
  db: D1Database,
  env: Env,
  userId: string,
  id: string,
): Promise<{ name: string; entries: Record<string, string> } | null> {
  const row = await db
    .prepare("SELECT * FROM env_secret_sets WHERE id = ? AND user_id = ?")
    .bind(id, userId)
    .first<EnvSecretSetRecord>();
  if (!row) return null;
  const plaintext = await decryptSecret(env, row.encrypted_payload, {
    table: "env_secret_sets",
    userId,
    recordId: row.id,
  });
  return { name: row.name, entries: parseJsonObject(plaintext) };
}
