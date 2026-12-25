import {
  decryptSecret,
  encryptSecret,
  maskSecretPreview,
} from "../lib/crypto-envelope";

export interface UserAiSettingsRecord {
  user_id: string;
  api_base_url: string;
  api_key: string;
  model: string;
  updated_at: string;
}

export interface UserAiSettings {
  apiBaseUrl: string;
  apiKey: string;
  model: string;
}

export interface UserAiSettingsPublic {
  apiBaseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
}

export const DEFAULT_USER_AI_SETTINGS: UserAiSettings = {
  apiBaseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
};

function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "") || DEFAULT_USER_AI_SETTINGS.apiBaseUrl;
}

export function toPublicUserAiSettings(
  settings: UserAiSettings,
): UserAiSettingsPublic {
  const hasApiKey = Boolean(settings.apiKey.trim());
  return {
    apiBaseUrl: settings.apiBaseUrl,
    model: settings.model,
    hasApiKey,
    apiKeyMasked: hasApiKey ? maskSecretPreview(settings.apiKey) : "",
  };
}

async function toSettings(
  record: UserAiSettingsRecord | null,
  userId: string,
  env?: Env,
): Promise<UserAiSettings> {
  if (!record) return { ...DEFAULT_USER_AI_SETTINGS };

  let apiKey = record.api_key ?? "";
  if (apiKey && env) {
    apiKey = await decryptSecret(env, apiKey, {
      table: "user_ai_settings",
      userId,
      recordId: userId,
    });
  }

  return {
    apiBaseUrl: normalizeBaseUrl(record.api_base_url),
    apiKey,
    model: record.model.trim() || DEFAULT_USER_AI_SETTINGS.model,
  };
}

export async function getUserAiSettings(
  db: D1Database,
  userId: string,
  env?: Env,
): Promise<UserAiSettings> {
  const row = await db
    .prepare(
      `SELECT user_id, api_base_url, api_key, model, updated_at
       FROM user_ai_settings
       WHERE user_id = ?`,
    )
    .bind(userId)
    .first<UserAiSettingsRecord>();

  return toSettings(row, userId, env);
}

export async function updateUserAiSettings(
  db: D1Database,
  userId: string,
  input: {
    apiBaseUrl: string;
    apiKey?: string;
    model: string;
  },
  env?: Env,
): Promise<UserAiSettings> {
  const apiBaseUrl = normalizeBaseUrl(input.apiBaseUrl);
  const model = input.model.trim() || DEFAULT_USER_AI_SETTINGS.model;

  let plainApiKey = typeof input.apiKey === "string" ? input.apiKey : "";
  if (!plainApiKey.trim()) {
    const existing = await getUserAiSettings(db, userId, env);
    if (existing.apiKey) {
      plainApiKey = existing.apiKey;
    }
  }

  const storedApiKey =
    plainApiKey && env
      ? await encryptSecret(env, plainApiKey, {
          table: "user_ai_settings",
          userId,
          recordId: userId,
        })
      : plainApiKey;

  await db
    .prepare(
      `INSERT INTO user_ai_settings (user_id, api_base_url, api_key, model, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         api_base_url = excluded.api_base_url,
         api_key = excluded.api_key,
         model = excluded.model,
         updated_at = datetime('now')`,
    )
    .bind(userId, apiBaseUrl, storedApiKey, model)
    .run();

  return getUserAiSettings(db, userId, env);
}

export async function deleteUserAiSettings(
  db: D1Database,
  userId: string,
): Promise<void> {
  await db
    .prepare("DELETE FROM user_ai_settings WHERE user_id = ?")
    .bind(userId)
    .run();
}
