export interface AiSettings {
  apiBaseUrl: string;
  apiKey?: string;
  model: string;
  hasApiKey?: boolean;
  apiKeyMasked?: string;
}

export interface AiProfile {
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

export interface CreateAiProfilePayload {
  name: string;
  provider?: string;
  apiBaseUrl: string;
  apiKey: string;
  model: string;
  isDefault?: boolean;
}

export interface UpdateAiProfilePayload {
  name?: string;
  provider?: string;
  apiBaseUrl?: string;
  apiKey?: string;
  model?: string;
  isDefault?: boolean;
}

export interface TestAiProfilePayload {
  profileId?: string;
  apiBaseUrl?: string;
  apiKey?: string;
  model?: string;
}

export interface TestAiProfileResult {
  ok: boolean;
  latencyMs: number;
  model: string;
}

export interface AiProviderPreset {
  id: string;
  label: string;
  defaultBaseUrl: string;
  defaultModel: string;
}

export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: "openai_compatible",
    label: "OpenAI Compatible",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
  },
  {
    id: "openai",
    label: "OpenAI",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "anthropic/claude-sonnet-4",
  },
  {
    id: "anthropic_compatible",
    label: "Anthropic Proxy (OpenAI format)",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "claude-sonnet-4-20250514",
  },
  {
    id: "custom",
    label: "Custom Endpoint",
    defaultBaseUrl: "https://",
    defaultModel: "gpt-4o-mini",
  },
];

export const DEFAULT_AI_SETTINGS: AiSettings = {
  apiBaseUrl: "https://api.openai.com/v1",
  apiKey: "",
  model: "gpt-4o-mini",
};

export const AI_SETTINGS_CHANGED_EVENT = "ternssh:ai-settings-changed";
const SELECTED_PROFILE_STORAGE_KEY = "ternssh-ai-selected-profile";

export function dispatchAiSettingsChanged(): void {
  window.dispatchEvent(new CustomEvent(AI_SETTINGS_CHANGED_EVENT));
}

export function isAiConfigured(settings: AiSettings): boolean {
  return Boolean(
    settings.apiBaseUrl.trim() &&
      (settings.hasApiKey === true || Boolean(settings.apiKey?.trim())),
  );
}

export function isProfileConfigured(profile: AiProfile): boolean {
  return Boolean(profile.apiBaseUrl.trim() && profile.hasApiKey);
}

export function getSelectedAiProfileId(): string | null {
  try {
    return localStorage.getItem(SELECTED_PROFILE_STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

export function setSelectedAiProfileId(profileId: string | null): void {
  try {
    if (profileId) {
      localStorage.setItem(SELECTED_PROFILE_STORAGE_KEY, profileId);
    } else {
      localStorage.removeItem(SELECTED_PROFILE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

async function aiJsonRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? `Request failed (${response.status})`);
  }

  return response.json() as Promise<T>;
}

export async function listAiProfiles(): Promise<AiProfile[]> {
  const data = await aiJsonRequest<{ profiles: AiProfile[] }>(
    "/api/v1/ai/profiles",
  );
  return data.profiles;
}

export async function createAiProfile(
  payload: CreateAiProfilePayload,
): Promise<AiProfile> {
  const data = await aiJsonRequest<{ profile: AiProfile }>(
    "/api/v1/ai/profiles",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return data.profile;
}

export async function updateAiProfile(
  profileId: string,
  payload: UpdateAiProfilePayload,
): Promise<AiProfile> {
  const data = await aiJsonRequest<{ profile: AiProfile }>(
    `/api/v1/ai/profiles/${encodeURIComponent(profileId)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
  return data.profile;
}

export async function deleteAiProfile(profileId: string): Promise<void> {
  await aiJsonRequest<{ ok: boolean }>(
    `/api/v1/ai/profiles/${encodeURIComponent(profileId)}`,
    {
      method: "DELETE",
    },
  );
}

export async function testAiProfile(
  payload: TestAiProfilePayload,
): Promise<TestAiProfileResult> {
  return aiJsonRequest<TestAiProfileResult>("/api/v1/ai/profiles/test", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

/** @deprecated Legacy widget config_json — used for one-time migration only. */
export function parseLegacyWidgetAiConfig(
  configJson: string | null | undefined,
): AiSettings {
  if (!configJson) return { ...DEFAULT_AI_SETTINGS };
  try {
    const parsed = JSON.parse(configJson) as Partial<AiSettings>;
    return {
      apiBaseUrl:
        typeof parsed.apiBaseUrl === "string" && parsed.apiBaseUrl.trim()
          ? parsed.apiBaseUrl.trim().replace(/\/+$/, "")
          : DEFAULT_AI_SETTINGS.apiBaseUrl,
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
      model:
        typeof parsed.model === "string" && parsed.model.trim()
          ? parsed.model.trim()
          : DEFAULT_AI_SETTINGS.model,
    };
  } catch {
    return { ...DEFAULT_AI_SETTINGS };
  }
}

export function hasLegacyWidgetAiConfig(
  configJson: string | null | undefined,
): boolean {
  return isAiConfigured(parseLegacyWidgetAiConfig(configJson));
}
