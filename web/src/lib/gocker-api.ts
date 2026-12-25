export interface GockerConnection {
  id: string;
  serverId: string;
  enabled: boolean;
  mode: "cli" | "http";
  endpointUrl: string;
  hasApiToken: boolean;
  apiTokenMasked: string;
  networkProfileId: string | null;
  lastSeenVersion: string | null;
  lastCheckedAt: string | null;
  updatedAt: string;
}

export interface GockerAppSummary {
  id: string;
  name: string;
  status: string;
  domain: string | null;
  image: string | null;
  updatedAt: string | null;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const data = (await res.json().catch(() => null)) as
    | (T & { error?: string })
    | null;
  if (!res.ok) {
    throw new Error(data?.error ?? `Request failed (${res.status})`);
  }
  return (data ?? {}) as T;
}

export function fetchGockerConnection(serverId: string): Promise<{
  encryptionEnabled: boolean;
  connection: GockerConnection | null;
}> {
  return requestJson(`/api/v1/gocker/connections/${encodeURIComponent(serverId)}`);
}

export function saveGockerConnection(
  serverId: string,
  payload: {
    enabled: boolean;
    mode: "cli" | "http";
    endpointUrl: string;
    apiToken?: string | null;
    clearApiToken?: boolean;
    networkProfileId?: string | null;
  },
): Promise<GockerConnection> {
  return requestJson(`/api/v1/gocker/connections/${encodeURIComponent(serverId)}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export function deleteGockerConnection(serverId: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/v1/gocker/connections/${encodeURIComponent(serverId)}`, {
    method: "DELETE",
  });
}

export function testGockerConnection(
  serverId: string,
  sessionId?: string | null,
): Promise<{ ok: boolean; status: number; version: string | null; health?: string; error?: string }> {
  return requestJson(
    `/api/v1/gocker/connections/${encodeURIComponent(serverId)}/test`,
    {
      method: "POST",
      body: JSON.stringify({ sessionId: sessionId ?? undefined }),
    },
  );
}

export function fetchGockerApps(
  serverId: string,
  sessionId?: string | null,
): Promise<{ apps: GockerAppSummary[] }> {
  const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
  return requestJson(
    `/api/v1/gocker/connections/${encodeURIComponent(serverId)}/apps${qs}`,
  );
}

export function runGockerAppAction(
  serverId: string,
  appId: string,
  payload: {
    sessionId?: string | null;
    action: "deploy" | "start" | "stop" | "restart" | "rollback";
    versionId?: string;
  },
): Promise<{ ok: boolean; status: number; body: string }> {
  return requestJson(
    `/api/v1/gocker/connections/${encodeURIComponent(serverId)}/apps/${encodeURIComponent(appId)}/action`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchGockerBootstrapPreview(): Promise<{
  version: string;
  license: string;
  script: string;
  securityNotes: string[];
}> {
  return requestJson("/api/v1/gocker/bootstrap-preview");
}
