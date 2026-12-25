export interface ComposeStackItem {
  name: string;
  status: string;
  configFiles: string[];
  workDir: string | null;
}

export interface DockerImageItem {
  id: string;
  repository: string;
  tag: string;
  size: string;
  createdSince: string;
}

export interface DockerVolumeItem {
  name: string;
  driver: string;
  mountpoint: string;
  scope: string;
}

export interface DockerNetworkItem {
  id: string;
  name: string;
  driver: string;
  scope: string;
}

export interface DockerOverview {
  composeStacks: ComposeStackItem[];
  images: DockerImageItem[];
  volumes: DockerVolumeItem[];
  networks: DockerNetworkItem[];
}

export interface ContainerInspectSummary {
  id: string;
  name: string;
  image: string;
  created: string;
  state: string;
  status: string;
  restartPolicy: string;
  ports: string[];
  mounts: Array<{ source: string; destination: string; mode: string; type: string }>;
  networks: string[];
  envKeys: Array<{ key: string; masked: string }>;
  health: string | null;
}

export interface DetachedJobStatus {
  jobId: string;
  state: "running" | "done" | "missing";
  exitCode: number | null;
  logTail: string;
}

export interface ComposePreset {
  id: string;
  name: string;
  category: "database" | "infra" | "app";
  description: string;
  composeYaml: string;
  defaultEnv: Record<string, string>;
}

export interface ComposeTemplate extends ComposePreset {
  createdAt: string;
  updatedAt: string;
}

export interface EnvSecretSetMeta {
  id: string;
  serverId: string | null;
  name: string;
  description: string;
  keys: string[];
  createdAt: string;
  updatedAt: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly requiresConfirmation?: boolean;

  constructor(message: string, status: number, requiresConfirmation?: boolean) {
    super(message);
    this.status = status;
    this.requiresConfirmation = requiresConfirmation;
  }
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
    | (T & { error?: string; requiresConfirmation?: boolean })
    | null;
  if (!res.ok) {
    throw new ApiError(
      data?.error ?? `Request failed (${res.status})`,
      res.status,
      data?.requiresConfirmation,
    );
  }
  return (data ?? {}) as T;
}

export function fetchDockerOverview(sessionId: string): Promise<DockerOverview> {
  return requestJson(`/api/v1/sessions/${encodeURIComponent(sessionId)}/docker/overview`);
}

export function fetchContainerInspect(
  sessionId: string,
  ref: string,
): Promise<ContainerInspectSummary> {
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/docker/containers/${encodeURIComponent(ref)}/inspect`,
  );
}

export function fetchContainerLogs(
  sessionId: string,
  ref: string,
  tail = 120,
): Promise<{ container: string; tail: number; logs: string; exitCode: number }> {
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/docker/containers/${encodeURIComponent(ref)}/logs?tail=${tail}`,
  );
}

export function runContainerAction(
  sessionId: string,
  ref: string,
  action: "start" | "stop" | "restart" | "pause" | "unpause" | "rm",
  opts?: { force?: boolean; confirmDestructive?: boolean },
): Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number }> {
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/docker/containers/${encodeURIComponent(ref)}/action`,
    {
      method: "POST",
      body: JSON.stringify({ action, ...opts }),
    },
  );
}

export function runComposeAction(
  sessionId: string,
  payload: {
    project?: string;
    workDir?: string;
    action: "up" | "down" | "down_volumes" | "restart" | "pull" | "stop";
    detached?: boolean;
    confirmDestructive?: boolean;
  },
): Promise<{
  ok: boolean;
  jobId: string | null;
  stdout: string;
  stderr: string;
  exitCode: number;
}> {
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/docker/compose/action`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function deployComposeStack(
  sessionId: string,
  payload: {
    workDir: string;
    project?: string;
    composeYaml: string;
    envSecretSetId?: string | null;
    inlineEnv?: Record<string, string>;
    start?: boolean;
  },
): Promise<{ ok: boolean; workDir: string; jobId: string | null }> {
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/docker/compose/deploy`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function fetchDockerJobStatus(
  sessionId: string,
  jobId: string,
): Promise<DetachedJobStatus> {
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/docker/jobs/${encodeURIComponent(jobId)}`,
  );
}

export function runImageAction(
  sessionId: string,
  image: string,
  action: "pull" | "rm",
  confirmDestructive?: boolean,
): Promise<{ ok: boolean; jobId: string | null; stdout: string; stderr: string; exitCode: number }> {
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/docker/images/action`,
    {
      method: "POST",
      body: JSON.stringify({ image, action, confirmDestructive }),
    },
  );
}

export function runVolumeRm(
  sessionId: string,
  volume: string,
  confirmDestructive?: boolean,
): Promise<{ ok: boolean; stdout: string; stderr: string; exitCode: number }> {
  return requestJson(
    `/api/v1/sessions/${encodeURIComponent(sessionId)}/docker/volumes/action`,
    {
      method: "POST",
      body: JSON.stringify({ volume, action: "rm", confirmDestructive }),
    },
  );
}

export function fetchComposePresets(): Promise<{
  presets: ComposePreset[];
  templates: ComposeTemplate[];
}> {
  return requestJson("/api/v1/docker/presets");
}

export function createComposeTemplate(payload: {
  name: string;
  category?: string;
  description?: string;
  composeYaml: string;
  defaultEnv?: Record<string, string>;
}): Promise<ComposeTemplate> {
  return requestJson("/api/v1/docker/templates", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function deleteComposeTemplate(id: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/v1/docker/templates/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function convertDockerRun(command: string): Promise<{
  serviceName: string;
  image: string;
  composeYaml: string;
  envKeys: string[];
  warnings: string[];
}> {
  return requestJson("/api/v1/docker/convert-run", {
    method: "POST",
    body: JSON.stringify({ command }),
  });
}

export function fetchEnvSecretSets(serverId?: string | null): Promise<{
  encryptionEnabled: boolean;
  items: EnvSecretSetMeta[];
}> {
  const qs = serverId ? `?serverId=${encodeURIComponent(serverId)}` : "";
  return requestJson(`/api/v1/docker/env-sets${qs}`);
}

export function createEnvSecretSet(payload: {
  name: string;
  description?: string;
  serverId?: string | null;
  entries: Record<string, string>;
}): Promise<EnvSecretSetMeta> {
  return requestJson("/api/v1/docker/env-sets", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateEnvSecretSet(
  id: string,
  payload: {
    name?: string;
    description?: string;
    serverId?: string | null;
    entries?: Record<string, string>;
  },
): Promise<EnvSecretSetMeta> {
  return requestJson(`/api/v1/docker/env-sets/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export function deleteEnvSecretSet(id: string): Promise<{ ok: boolean }> {
  return requestJson(`/api/v1/docker/env-sets/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}
