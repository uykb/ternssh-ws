import {
  decryptSecret,
  encryptSecret,
  maskSecretPreview,
} from "../lib/crypto-envelope";
import { AiCommandError, validateApiBaseUrl } from "../lib/ai-command";
import { newId } from "../lib/id";
import {
  DEFAULT_USER_AI_SETTINGS,
  getUserAiSettings,
} from "./user-ai-settings";

export const LEGACY_PROFILE_ID = "legacy";

export interface UserAiProfileRecord {
  id: string;
  user_id: string;
  name: string;
  provider: string;
  api_base_url: string;
  api_key: string;
  model: string;
  is_default: number;
  created_at: string;
  updated_at: string;
}

export interface UserAiProfilePublic {
  id: string;
  name: string;
  provider: string;
  apiBaseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  isDefault: boolean;
  isLegacyFallback?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ResolvedAiProfile {
  id: string | null;
  name: string;
  provider: string;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  isDefault: boolean;
}

export interface CreateAiProfileInput {
  name: string;
  provider?: string;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  isDefault?: boolean;
}

export interface UpdateAiProfileInput {
  name?: string;
  provider?: string;
  apiBaseUrl?: string;
  apiKey?: string;
  model?: string;
  isDefault?: boolean;
}

const VALID_PROVIDERS = new Set([
  "openai_compatible",
  "openai",
  "anthropic_compatible",
  "deepseek",
  "openrouter",
  "ollama",
  "custom",
]);

function normalizeProvider(provider: string | undefined): string {
  const cleaned = (provider ?? "").trim().toLowerCase();
  if (cleaned && VALID_PROVIDERS.has(cleaned)) {
    return cleaned;
  }
  return "openai_compatible";
}

function allowLocalAiUrl(env: Env): boolean {
  return (
    (env as unknown as Record<string, unknown>).ALLOW_LOCAL_AI_URL === "true"
  );
}

async function decryptProfileRecord(
  env: Env,
  record: UserAiProfileRecord,
): Promise<ResolvedAiProfile> {
  const apiKey = record.api_key
    ? await decryptSecret(env, record.api_key, {
        table: "user_ai_profiles",
        userId: record.user_id,
        recordId: record.id,
      })
    : "";

  return {
    id: record.id,
    name: record.name,
    provider: record.provider || "openai_compatible",
    apiBaseUrl: record.api_base_url,
    apiKey,
    model: record.model,
    isDefault: record.is_default === 1,
  };
}

async function toPublicProfile(
  env: Env,
  record: UserAiProfileRecord,
): Promise<UserAiProfilePublic> {
  const resolved = await decryptProfileRecord(env, record);
  const hasApiKey = Boolean(resolved.apiKey.trim());
  return {
    id: record.id,
    name: record.name,
    provider: resolved.provider,
    apiBaseUrl: resolved.apiBaseUrl,
    model: resolved.model,
    hasApiKey,
    apiKeyMasked: hasApiKey ? maskSecretPreview(resolved.apiKey) : "",
    isDefault: resolved.isDefault,
    createdAt: record.created_at,
    updatedAt: record.updated_at,
  };
}

export async function listUserAiProfiles(
  env: Env,
  userId: string,
): Promise<UserAiProfilePublic[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, user_id, name, provider, api_base_url, api_key, model, is_default, created_at, updated_at
     FROM user_ai_profiles
     WHERE user_id = ?
     ORDER BY is_default DESC, created_at ASC`,
  )
    .bind(userId)
    .all<UserAiProfileRecord>();

  if (results.length > 0) {
    return Promise.all(results.map((row) => toPublicProfile(env, row)));
  }

  // Backward-compatible fallback to legacy user_ai_settings when no profiles exist
  const legacy = await getUserAiSettings(env.DB, userId, env);
  const hasApiKey = Boolean(legacy.apiKey.trim());
  if (!hasApiKey) {
    return [];
  }

  return [
    {
      id: LEGACY_PROFILE_ID,
      name: "Default",
      provider: "openai_compatible",
      apiBaseUrl: legacy.apiBaseUrl,
      model: legacy.model,
      hasApiKey: true,
      apiKeyMasked: maskSecretPreview(legacy.apiKey),
      isDefault: true,
      isLegacyFallback: true,
      createdAt: "",
      updatedAt: "",
    },
  ];
}

export async function getDecryptedAiProfileById(
  env: Env,
  userId: string,
  profileId: string,
): Promise<ResolvedAiProfile | null> {
  if (profileId === LEGACY_PROFILE_ID) {
    const legacy = await getUserAiSettings(env.DB, userId, env);
    return {
      id: LEGACY_PROFILE_ID,
      name: "Default",
      provider: "openai_compatible",
      apiBaseUrl: legacy.apiBaseUrl,
      apiKey: legacy.apiKey,
      model: legacy.model,
      isDefault: true,
    };
  }

  const row = await env.DB.prepare(
    `SELECT id, user_id, name, provider, api_base_url, api_key, model, is_default, created_at, updated_at
     FROM user_ai_profiles
     WHERE id = ? AND user_id = ?`,
  )
    .bind(profileId, userId)
    .first<UserAiProfileRecord>();

  if (!row) return null;
  return decryptProfileRecord(env, row);
}

export async function resolveUserAiProfile(
  env: Env,
  userId: string,
  profileId?: string | null,
): Promise<ResolvedAiProfile> {
  const trimmedId = typeof profileId === "string" ? profileId.trim() : "";

  if (trimmedId && trimmedId !== LEGACY_PROFILE_ID) {
    const found = await getDecryptedAiProfileById(env, userId, trimmedId);
    if (!found) {
      throw new AiCommandError("AI profile not found");
    }
    return found;
  }

  if (trimmedId !== LEGACY_PROFILE_ID) {
    const defaultRow = await env.DB.prepare(
      `SELECT id, user_id, name, provider, api_base_url, api_key, model, is_default, created_at, updated_at
       FROM user_ai_profiles
       WHERE user_id = ?
       ORDER BY is_default DESC, created_at ASC
       LIMIT 1`,
    )
      .bind(userId)
      .first<UserAiProfileRecord>();

    if (defaultRow) {
      return decryptProfileRecord(env, defaultRow);
    }
  }

  const legacy = await getUserAiSettings(env.DB, userId, env);
  return {
    id: null,
    name: "Default",
    provider: "openai_compatible",
    apiBaseUrl: legacy.apiBaseUrl,
    apiKey: legacy.apiKey,
    model: legacy.model,
    isDefault: true,
  };
}

export async function createUserAiProfile(
  env: Env,
  userId: string,
  input: CreateAiProfileInput,
): Promise<UserAiProfilePublic> {
  const name = input.name.trim();
  if (!name) {
    throw new AiCommandError("Profile name is required");
  }

  const apiBaseUrl = validateApiBaseUrl(
    input.apiBaseUrl || DEFAULT_USER_AI_SETTINGS.apiBaseUrl,
    { allowLocalhostHttp: allowLocalAiUrl(env) },
  );
  const model = input.model.trim();
  if (!model) {
    throw new AiCommandError("Model is required");
  }
  const plainApiKey = input.apiKey.trim();
  if (!plainApiKey) {
    throw new AiCommandError("API key is required");
  }

  const provider = normalizeProvider(input.provider);
  const id = newId();

  const existingCountRow = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM user_ai_profiles WHERE user_id = ?",
  )
    .bind(userId)
    .first<{ count: number }>();

  const shouldBeDefault =
    Boolean(input.isDefault) || (existingCountRow?.count ?? 0) === 0;

  if (shouldBeDefault) {
    await env.DB.prepare(
      "UPDATE user_ai_profiles SET is_default = 0 WHERE user_id = ?",
    )
      .bind(userId)
      .run();
  }

  const encryptedKey = await encryptSecret(env, plainApiKey, {
    table: "user_ai_profiles",
    userId,
    recordId: id,
  });

  await env.DB.prepare(
    `INSERT INTO user_ai_profiles (
       id, user_id, name, provider, api_base_url, api_key, model, is_default, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
  )
    .bind(
      id,
      userId,
      name,
      provider,
      apiBaseUrl,
      encryptedKey,
      model,
      shouldBeDefault ? 1 : 0,
    )
    .run();

  const created = await env.DB.prepare(
    `SELECT id, user_id, name, provider, api_base_url, api_key, model, is_default, created_at, updated_at
     FROM user_ai_profiles
     WHERE id = ? AND user_id = ?`,
  )
    .bind(id, userId)
    .first<UserAiProfileRecord>();

  if (!created) {
    throw new AiCommandError("Failed to load created AI profile");
  }

  return toPublicProfile(env, created);
}

export async function updateUserAiProfile(
  env: Env,
  userId: string,
  profileId: string,
  input: UpdateAiProfileInput,
): Promise<UserAiProfilePublic | null> {
  const existing = await env.DB.prepare(
    `SELECT id, user_id, name, provider, api_base_url, api_key, model, is_default, created_at, updated_at
     FROM user_ai_profiles
     WHERE id = ? AND user_id = ?`,
  )
    .bind(profileId, userId)
    .first<UserAiProfileRecord>();

  if (!existing) return null;

  const name =
    typeof input.name === "string" ? input.name.trim() : existing.name;
  if (!name) {
    throw new AiCommandError("Profile name is required");
  }

  const apiBaseUrl =
    typeof input.apiBaseUrl === "string"
      ? validateApiBaseUrl(input.apiBaseUrl, {
          allowLocalhostHttp: allowLocalAiUrl(env),
        })
      : existing.api_base_url;

  const model =
    typeof input.model === "string" ? input.model.trim() : existing.model;
  if (!model) {
    throw new AiCommandError("Model is required");
  }

  const provider =
    typeof input.provider === "string"
      ? normalizeProvider(input.provider)
      : existing.provider;

  let storedApiKey = existing.api_key;
  if (typeof input.apiKey === "string" && input.apiKey.trim()) {
    storedApiKey = await encryptSecret(env, input.apiKey.trim(), {
      table: "user_ai_profiles",
      userId,
      recordId: profileId,
    });
  }

  let isDefault = existing.is_default;
  if (input.isDefault === true) {
    await env.DB.prepare(
      "UPDATE user_ai_profiles SET is_default = 0 WHERE user_id = ?",
    )
      .bind(userId)
      .run();
    isDefault = 1;
  } else if (input.isDefault === false) {
    isDefault = 0;
  }

  await env.DB.prepare(
    `UPDATE user_ai_profiles
     SET name = ?, provider = ?, api_base_url = ?, api_key = ?, model = ?, is_default = ?, updated_at = datetime('now')
     WHERE id = ? AND user_id = ?`,
  )
    .bind(
      name,
      provider,
      apiBaseUrl,
      storedApiKey,
      model,
      isDefault,
      profileId,
      userId,
    )
    .run();

  const updated = await env.DB.prepare(
    `SELECT id, user_id, name, provider, api_base_url, api_key, model, is_default, created_at, updated_at
     FROM user_ai_profiles
     WHERE id = ? AND user_id = ?`,
  )
    .bind(profileId, userId)
    .first<UserAiProfileRecord>();

  if (!updated) return null;
  return toPublicProfile(env, updated);
}

export async function deleteUserAiProfile(
  env: Env,
  userId: string,
  profileId: string,
): Promise<boolean> {
  const existing = await env.DB.prepare(
    "SELECT id, is_default FROM user_ai_profiles WHERE id = ? AND user_id = ?",
  )
    .bind(profileId, userId)
    .first<{ id: string; is_default: number }>();

  if (!existing) return false;

  await env.DB.prepare(
    "DELETE FROM user_ai_profiles WHERE id = ? AND user_id = ?",
  )
    .bind(profileId, userId)
    .run();

  if (existing.is_default === 1) {
    const nextDefault = await env.DB.prepare(
      "SELECT id FROM user_ai_profiles WHERE user_id = ? ORDER BY created_at ASC LIMIT 1",
    )
      .bind(userId)
      .first<{ id: string }>();

    if (nextDefault) {
      await env.DB.prepare(
        "UPDATE user_ai_profiles SET is_default = 1 WHERE id = ? AND user_id = ?",
      )
        .bind(nextDefault.id, userId)
        .run();
    }
  }

  return true;
}
