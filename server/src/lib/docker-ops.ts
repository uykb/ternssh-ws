export type ContainerAction =
  | "start"
  | "stop"
  | "restart"
  | "pause"
  | "unpause"
  | "rm";

export type ComposeAction =
  | "up"
  | "down"
  | "down_volumes"
  | "restart"
  | "pull"
  | "stop";

export type ImageAction = "pull" | "rm";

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

const DOCKER_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const IMAGE_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.:/@-]{0,255}$/;
const JOB_ID_RE = /^[a-zA-Z0-9_-]{6,48}$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

const MARKER_COMPOSE = "__TERNSSH_COMPOSE__";
const MARKER_IMAGES = "__TERNSSH_IMAGES__";
const MARKER_VOLUMES = "__TERNSSH_VOLUMES__";
const MARKER_NETWORKS = "__TERNSSH_NETWORKS__";

export function shellQuote(value: string): string {
  return "'" + value.replace(/'/g, `'"'"'`) + "'";
}

export function validateDockerRef(ref: string): string {
  const trimmed = ref.trim();
  if (!DOCKER_REF_RE.test(trimmed)) {
    throw new Error(`Invalid Docker identifier: ${trimmed}`);
  }
  return trimmed;
}

export function validateImageRef(ref: string): string {
  const trimmed = ref.trim();
  if (!IMAGE_REF_RE.test(trimmed) || trimmed.includes("..")) {
    throw new Error(`Invalid Docker image reference: ${trimmed}`);
  }
  return trimmed;
}

export function validateComposeProject(name: string): string {
  const trimmed = name.trim();
  if (!DOCKER_REF_RE.test(trimmed)) {
    throw new Error(`Invalid Compose project name: ${trimmed}`);
  }
  return trimmed;
}

export function validateRemoteDir(dir: string): string {
  const trimmed = dir.trim();
  if (
    !trimmed ||
    trimmed.length > 256 ||
    !trimmed.startsWith("/") ||
    /[\x00-\x1f\x7f`$;&|<>(){}]/.test(trimmed)
  ) {
    throw new Error("Invalid remote directory path");
  }
  const segments = trimmed.split("/");
  if (segments.some((seg) => seg === "..")) {
    throw new Error("Path traversal ('..') is not allowed in remote directory");
  }
  return trimmed === "/" ? "/" : trimmed.replace(/\/+$/, "");
}

export function validateJobId(id: string): string {
  const trimmed = id.trim();
  if (!JOB_ID_RE.test(trimmed)) {
    throw new Error(`Invalid job id: ${trimmed}`);
  }
  return trimmed;
}

export function validateEnvKey(key: string): string {
  const trimmed = key.trim();
  if (!ENV_KEY_RE.test(trimmed)) {
    throw new Error(`Invalid environment variable key: ${trimmed}`);
  }
  return trimmed;
}

export function formatEnvFile(entries: Record<string, string>): string {
  const lines: string[] = [];
  for (const [rawKey, rawValue] of Object.entries(entries)) {
    const key = validateEnvKey(rawKey);
    const val = String(rawValue ?? "");
    if (val.includes("\0")) {
      throw new Error(`Invalid NUL byte in value for ${key}`);
    }
    const needsQuotes = /[\s#"'$`\\=]/.test(val) || val.includes("\n");
    if (!needsQuotes) {
      lines.push(`${key}=${val}`);
    } else {
      const escaped = val
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"')
        .replace(/\n/g, "\\n")
        .replace(/\$/g, "\\$");
      lines.push(`${key}="${escaped}"`);
    }
  }
  return lines.length > 0 ? lines.join("\n") + "\n" : "";
}

export function stringToBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function buildDockerOverviewCommand(): string {
  return [
    `echo ${MARKER_COMPOSE}`,
    `(docker compose ls --all --format json 2>/dev/null || echo '[]')`,
    `echo ${MARKER_IMAGES}`,
    `(docker images --format '{{json .}}' 2>/dev/null | head -n 100 || true)`,
    `echo ${MARKER_VOLUMES}`,
    `(docker volume ls --format '{{json .}}' 2>/dev/null | head -n 100 || true)`,
    `echo ${MARKER_NETWORKS}`,
    `(docker network ls --format '{{json .}}' 2>/dev/null | head -n 100 || true)`,
  ].join("; ");
}

function parseJsonOrNdjson(section: string): Array<Record<string, unknown>> {
  const trimmed = section.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed)
        ? (parsed.filter(
            (item) => item && typeof item === "object",
          ) as Array<Record<string, unknown>>)
        : [];
    } catch {
      return [];
    }
  }

  const out: Array<Record<string, unknown>> = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || !clean.startsWith("{")) continue;
    try {
      const parsed = JSON.parse(clean);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out.push(parsed as Record<string, unknown>);
      }
    } catch {
      // ignore malformed line
    }
  }
  return out;
}

function dirnamePosix(filePath: string): string | null {
  const idx = filePath.lastIndexOf("/");
  if (idx < 0) return null;
  if (idx === 0) return "/";
  return filePath.slice(0, idx);
}

function extractSections(stdout: string): Record<string, string> {
  const markers = [
    MARKER_COMPOSE,
    MARKER_IMAGES,
    MARKER_VOLUMES,
    MARKER_NETWORKS,
  ];
  const positions: Array<{ marker: string; start: number; end: number }> = [];

  for (const marker of markers) {
    const idx = stdout.indexOf(marker);
    if (idx !== -1) {
      positions.push({ marker, start: idx, end: idx + marker.length });
    }
  }
  positions.sort((a, b) => a.start - b.start);

  const sections: Record<string, string> = {};
  for (let i = 0; i < positions.length; i++) {
    const cur = positions[i];
    const nextStart =
      i + 1 < positions.length ? positions[i + 1].start : stdout.length;
    sections[cur.marker] = stdout.slice(cur.end, nextStart);
  }
  return sections;
}

export function parseDockerOverviewOutput(stdout: string): DockerOverview {
  const sections = extractSections(stdout);

  const composeStacks: ComposeStackItem[] = parseJsonOrNdjson(
    sections[MARKER_COMPOSE] ?? "",
  )
    .map((item) => {
      const name = String(item.Name ?? item.name ?? "").trim();
      const status = String(item.Status ?? item.status ?? "").trim();
      const rawFiles = String(
        item.ConfigFiles ?? item.configFiles ?? "",
      ).trim();
      const configFiles = rawFiles
        ? rawFiles
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const workDir = configFiles[0] ? dirnamePosix(configFiles[0]) : null;
      return { name, status, configFiles, workDir };
    })
    .filter((s) => s.name.length > 0);

  const images: DockerImageItem[] = parseJsonOrNdjson(
    sections[MARKER_IMAGES] ?? "",
  )
    .map((item) => ({
      id: String(item.ID ?? item.id ?? "").trim(),
      repository: String(item.Repository ?? item.repository ?? "<none>").trim(),
      tag: String(item.Tag ?? item.tag ?? "<none>").trim(),
      size: String(item.Size ?? item.size ?? "").trim(),
      createdSince: String(
        item.CreatedSince ?? item.createdSince ?? "",
      ).trim(),
    }))
    .filter((img) => img.id.length > 0);

  const volumes: DockerVolumeItem[] = parseJsonOrNdjson(
    sections[MARKER_VOLUMES] ?? "",
  )
    .map((item) => ({
      name: String(item.Name ?? item.name ?? "").trim(),
      driver: String(item.Driver ?? item.driver ?? "").trim(),
      mountpoint: String(item.Mountpoint ?? item.mountpoint ?? "").trim(),
      scope: String(item.Scope ?? item.scope ?? "").trim(),
    }))
    .filter((v) => v.name.length > 0);

  const networks: DockerNetworkItem[] = parseJsonOrNdjson(
    sections[MARKER_NETWORKS] ?? "",
  )
    .map((item) => ({
      id: String(item.ID ?? item.id ?? "").trim(),
      name: String(item.Name ?? item.name ?? "").trim(),
      driver: String(item.Driver ?? item.driver ?? "").trim(),
      scope: String(item.Scope ?? item.scope ?? "").trim(),
    }))
    .filter((n) => n.name.length > 0);

  return { composeStacks, images, volumes, networks };
}

export function buildContainerActionCommand(
  ref: string,
  action: ContainerAction,
  force = false,
): string {
  const safeRef = validateDockerRef(ref);
  const quoted = shellQuote(safeRef);
  switch (action) {
    case "start":
      return `docker start ${quoted}`;
    case "stop":
      return `docker stop ${quoted}`;
    case "restart":
      return `docker restart ${quoted}`;
    case "pause":
      return `docker pause ${quoted}`;
    case "unpause":
      return `docker unpause ${quoted}`;
    case "rm":
      return force ? `docker rm -f ${quoted}` : `docker rm ${quoted}`;
  }
}

export function buildComposeActionCommand(opts: {
  project?: string;
  workDir?: string;
  action: ComposeAction;
}): string {
  const prefixParts: string[] = ["docker compose"];
  if (opts.workDir?.trim()) {
    const safeDir = validateRemoteDir(opts.workDir);
    prefixParts.push(`--project-directory ${shellQuote(safeDir)}`);
  }
  if (opts.project?.trim()) {
    const safeProject = validateComposeProject(opts.project);
    prefixParts.push(`-p ${shellQuote(safeProject)}`);
  }
  const prefix = prefixParts.join(" ");

  switch (opts.action) {
    case "up":
      return `${prefix} up -d`;
    case "down":
      return `${prefix} down`;
    case "down_volumes":
      return `${prefix} down -v`;
    case "restart":
      return `${prefix} restart`;
    case "pull":
      return `${prefix} pull`;
    case "stop":
      return `${prefix} stop`;
  }
}

export function buildComposeDeployCommand(opts: {
  workDir: string;
  composeYamlB64: string;
  envFileB64?: string;
}): string {
  const safeDir = validateRemoteDir(opts.workDir);
  const dirQuoted = shellQuote(safeDir);
  const yamlPath = shellQuote(`${safeDir}/compose.yaml`);
  const parts: string[] = [
    `mkdir -p ${dirQuoted}`,
    `printf '%s' ${shellQuote(opts.composeYamlB64)} | base64 -d > ${yamlPath}`,
    `chmod 644 ${yamlPath}`,
  ];
  if (opts.envFileB64) {
    const envPath = shellQuote(`${safeDir}/.env`);
    parts.push(
      `(umask 077 && printf '%s' ${shellQuote(opts.envFileB64)} | base64 -d > ${envPath})`,
      `chmod 600 ${envPath}`,
    );
  }
  return parts.join(" && ");
}

export function buildDetachedJobCommand(
  jobId: string,
  innerCommand: string,
): string {
  const safeId = validateJobId(jobId);
  const logFile = `/tmp/ternssh-job-${safeId}.log`;
  const exitFile = `/tmp/ternssh-job-${safeId}.exit`;
  const wrapped = `${innerCommand}; echo $? > ${shellQuote(exitFile)}`;
  return `rm -f ${shellQuote(exitFile)} ${shellQuote(logFile)} && nohup sh -c ${shellQuote(wrapped)} > ${shellQuote(logFile)} 2>&1 </dev/null & echo $!`;
}

export function buildJobStatusCommand(jobId: string): string {
  const safeId = validateJobId(jobId);
  const logFile = shellQuote(`/tmp/ternssh-job-${safeId}.log`);
  const exitFile = shellQuote(`/tmp/ternssh-job-${safeId}.exit`);
  return [
    `if [ -f ${exitFile} ]; then echo "EXIT:$(cat ${exitFile})";`,
    `elif [ -f ${logFile} ]; then echo "EXIT:RUNNING";`,
    `else echo "EXIT:MISSING"; fi;`,
    `echo "__LOG__";`,
    `[ -f ${logFile} ] && tail -c 16384 ${logFile} || true`,
  ].join(" ");
}

export function parseJobStatusOutput(
  jobId: string,
  stdout: string,
): DetachedJobStatus {
  const splitIdx = stdout.indexOf("__LOG__");
  const header = (splitIdx >= 0 ? stdout.slice(0, splitIdx) : stdout).trim();
  const logTail = splitIdx >= 0 ? stdout.slice(splitIdx + 7).replace(/^\r?\n/, "") : "";

  const match = header.match(/EXIT:(\S+)/);
  const token = match?.[1] ?? "MISSING";
  if (token === "RUNNING") {
    return { jobId, state: "running", exitCode: null, logTail };
  }
  if (token === "MISSING") {
    return { jobId, state: "missing", exitCode: null, logTail };
  }
  const parsed = Number.parseInt(token, 10);
  return {
    jobId,
    state: "done",
    exitCode: Number.isFinite(parsed) ? parsed : 1,
    logTail,
  };
}

export function buildContainerInspectSummary(
  rawJson: string,
): ContainerInspectSummary {
  const parsed = JSON.parse(rawJson);
  const item = Array.isArray(parsed) ? parsed[0] : parsed;
  if (!item || typeof item !== "object") {
    throw new Error("Empty docker inspect output");
  }
  const obj = item as Record<string, any>;
  const config = (obj.Config ?? {}) as Record<string, any>;
  const state = (obj.State ?? {}) as Record<string, any>;
  const hostConfig = (obj.HostConfig ?? {}) as Record<string, any>;
  const networkSettings = (obj.NetworkSettings ?? {}) as Record<string, any>;

  const envList = Array.isArray(config.Env) ? config.Env : [];
  const envKeys = envList.map((line) => {
    const str = String(line ?? "");
    const eq = str.indexOf("=");
    const key = eq >= 0 ? str.slice(0, eq) : str;
    return { key, masked: "***" };
  });

  const portsObj = (networkSettings.Ports ?? {}) as Record<string, any>;
  const ports: string[] = [];
  for (const [containerPort, bindings] of Object.entries(portsObj)) {
    if (Array.isArray(bindings) && bindings.length > 0) {
      for (const b of bindings) {
        const hostIp = b?.HostIp ? `${b.HostIp}:` : "";
        const hostPort = b?.HostPort ?? "";
        ports.push(`${hostIp}${hostPort}->${containerPort}`);
      }
    } else {
      ports.push(containerPort);
    }
  }

  const mountsRaw = Array.isArray(obj.Mounts) ? obj.Mounts : [];
  const mounts = mountsRaw.map((m: Record<string, any>) => ({
    source: String(m.Source ?? m.Name ?? ""),
    destination: String(m.Destination ?? ""),
    mode: String(m.Mode ?? ""),
    type: String(m.Type ?? ""),
  }));

  const networks = Object.keys(
    (networkSettings.Networks ?? {}) as Record<string, unknown>,
  );

  const rawName = String(obj.Name ?? "").replace(/^\/+/, "");
  const health =
    typeof state.Health?.Status === "string" ? state.Health.Status : null;

  return {
    id: String(obj.Id ?? "").slice(0, 12),
    name: rawName,
    image: String(config.Image ?? ""),
    created: String(obj.Created ?? ""),
    state: String(state.Status ?? ""),
    status: state.Running ? "running" : String(state.Status ?? "stopped"),
    restartPolicy: String(hostConfig.RestartPolicy?.Name ?? ""),
    ports,
    mounts,
    networks,
    envKeys,
    health,
  };
}
