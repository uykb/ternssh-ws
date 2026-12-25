import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { getBasicAuthClientKey } from "../db/basic-auth-lockout";
import { resolveEnvSecretSetValues } from "../db/docker-templates";
import { writeAuditLog } from "../lib/audit";
import { assessCommandRisk } from "../lib/command-risk";
import {
  buildComposeActionCommand,
  buildComposeDeployCommand,
  buildContainerActionCommand,
  buildContainerInspectSummary,
  buildDetachedJobCommand,
  buildDockerOverviewCommand,
  buildJobStatusCommand,
  formatEnvFile,
  parseDockerOverviewOutput,
  parseJobStatusOutput,
  shellQuote,
  stringToBase64,
  validateComposeProject,
  validateDockerRef,
  validateImageRef,
  validateJobId,
  validateRemoteDir,
  type ComposeAction,
  type ContainerAction,
  type ImageAction,
} from "../lib/docker-ops";
import { jsonError } from "../lib/http";
import { newId } from "../lib/id";
import type { AuthPrincipal, User, Variables } from "../types";

export const dockerSessionRoutes = new Hono<{
  Bindings: Env;
  Variables: Variables;
}>();

const CONTAINER_ACTIONS = new Set<ContainerAction>([
  "start",
  "stop",
  "restart",
  "pause",
  "unpause",
  "rm",
]);

const COMPOSE_ACTIONS = new Set<ComposeAction>([
  "up",
  "down",
  "down_volumes",
  "restart",
  "pull",
  "stop",
]);

function resolveActorId(
  principal: AuthPrincipal | undefined,
  user: User,
): string {
  return principal?.email ?? principal?.actorUserId ?? user.id;
}

export async function execOnSession(
  env: Env,
  userId: string,
  sessionId: string,
  command: string,
  timeoutMs = 15_000,
): Promise<
  | { ok: true; stdout: string; stderr: string; exitCode: number; serverId: string }
  | { ok: false; status: number; error: string }
> {
  const session = await env.DB.prepare(
    "SELECT id, user_id, server_id, status FROM sessions WHERE id = ? AND user_id = ?",
  )
    .bind(sessionId, userId)
    .first<{ id: string; user_id: string; server_id: string; status: string }>();

  if (!session) {
    return { ok: false, status: 404, error: "Session not found" };
  }

  const doId = env.SSH_SESSION.idFromName(`${userId}:${sessionId}`);
  const stub = env.SSH_SESSION.get(doId);
  const res = await stub.fetch(
    new Request(`https://do.internal/sessions/${sessionId}/exec`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command, timeoutMs }),
    }),
  );

  const data = (await res.json().catch(() => null)) as {
    stdout?: string;
    stderr?: string;
    exitCode?: number;
    error?: string;
  } | null;

  if (!res.ok) {
    return {
      ok: false,
      status: res.status >= 400 && res.status <= 599 ? res.status : 502,
      error: data?.error ?? `Remote exec failed (${res.status})`,
    };
  }

  return {
    ok: true,
    stdout: data?.stdout ?? "",
    stderr: data?.stderr ?? "",
    exitCode: typeof data?.exitCode === "number" ? data.exitCode : 0,
    serverId: session.server_id,
  };
}

function toStatusCode(status: number): ContentfulStatusCode {
  return (status >= 400 && status <= 599 ? status : 500) as ContentfulStatusCode;
}

function mapRiskToAuditLevel(level: string): "low" | "medium" | "high" | "critical" {
  if (level === "destructive") return "high";
  if (level === "mutate") return "medium";
  return "low";
}

dockerSessionRoutes.get("/:id/docker/overview", async (c) => {
  const user = c.get("user");
  const sessionId = c.req.param("id");
  const exec = await execOnSession(
    c.env,
    user.id,
    sessionId,
    buildDockerOverviewCommand(),
    15_000,
  );
  if (!exec.ok) {
    return jsonError(c, toStatusCode(exec.status), exec.error);
  }
  return c.json(parseDockerOverviewOutput(exec.stdout));
});

dockerSessionRoutes.get("/:id/docker/containers/:ref/inspect", async (c) => {
  const user = c.get("user");
  let ref: string;
  try {
    ref = validateDockerRef(c.req.param("ref"));
  } catch (err) {
    return jsonError(c, 400, err instanceof Error ? err.message : "Invalid ref");
  }

  const exec = await execOnSession(
    c.env,
    user.id,
    c.req.param("id"),
    `docker inspect ${shellQuote(ref)}`,
    12_000,
  );
  if (!exec.ok) return jsonError(c, toStatusCode(exec.status), exec.error);
  if (exec.exitCode !== 0) {
    return jsonError(c, 400, exec.stderr.trim() || exec.stdout.trim() || "docker inspect failed");
  }
  try {
    return c.json(buildContainerInspectSummary(exec.stdout));
  } catch (err) {
    return jsonError(
      c,
      500,
      err instanceof Error ? err.message : "Failed to parse inspect output",
    );
  }
});

dockerSessionRoutes.get("/:id/docker/containers/:ref/logs", async (c) => {
  const user = c.get("user");
  let ref: string;
  try {
    ref = validateDockerRef(c.req.param("ref"));
  } catch (err) {
    return jsonError(c, 400, err instanceof Error ? err.message : "Invalid ref");
  }

  const rawTail = Number.parseInt(c.req.query("tail") ?? "100", 10);
  const tail = Number.isFinite(rawTail)
    ? Math.max(10, Math.min(500, rawTail))
    : 100;

  const exec = await execOnSession(
    c.env,
    user.id,
    c.req.param("id"),
    `docker logs --tail ${tail} ${shellQuote(ref)} 2>&1 | tail -c 32768`,
    15_000,
  );
  if (!exec.ok) return jsonError(c, toStatusCode(exec.status), exec.error);
  return c.json({
    container: ref,
    tail,
    logs: exec.stdout || exec.stderr,
    exitCode: exec.exitCode,
  });
});

dockerSessionRoutes.get("/:id/docker/jobs/:jobId", async (c) => {
  const user = c.get("user");
  let jobId: string;
  try {
    jobId = validateJobId(c.req.param("jobId"));
  } catch (err) {
    return jsonError(c, 400, err instanceof Error ? err.message : "Invalid jobId");
  }

  const exec = await execOnSession(
    c.env,
    user.id,
    c.req.param("id"),
    buildJobStatusCommand(jobId),
    10_000,
  );
  if (!exec.ok) return jsonError(c, toStatusCode(exec.status), exec.error);
  return c.json(parseJobStatusOutput(jobId, exec.stdout));
});

dockerSessionRoutes.post("/:id/docker/containers/:ref/action", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const sessionId = c.req.param("id");
  const body = await c.req
    .json<{ action?: string; force?: boolean; confirmDestructive?: boolean }>()
    .catch(() => ({} as { action?: string; force?: boolean; confirmDestructive?: boolean }));

  if (!body.action || !CONTAINER_ACTIONS.has(body.action as ContainerAction)) {
    return jsonError(c, 400, "Invalid container action");
  }

  const action = body.action as ContainerAction;
  let command: string;
  let ref: string;
  try {
    ref = validateDockerRef(c.req.param("ref"));
    command = buildContainerActionCommand(ref, action, body.force === true);
  } catch (err) {
    return jsonError(c, 400, err instanceof Error ? err.message : "Invalid input");
  }

  const risk = assessCommandRisk(command);
  const requestId = c.res.headers.get("X-Request-Id") ?? undefined;
  const ip = getBasicAuthClientKey(c.req.raw, c.env);
  const actorId = resolveActorId(principal, user);

  if (risk.riskLevel === "destructive" && body.confirmDestructive !== true) {
    return c.json(
      {
        error: "Confirmation required for destructive container action",
        requiresConfirmation: true,
        riskLevel: risk.riskLevel,
        reasons: risk.reasons,
      },
      409,
    );
  }

  const exec = await execOnSession(c.env, user.id, sessionId, command, 20_000);
  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId,
    requestId,
    action: `docker.container.${action}`,
    targetType: "container",
    targetId: ref,
    riskLevel: mapRiskToAuditLevel(risk.riskLevel),
    result: exec.ok && exec.exitCode === 0 ? "success" : "error",
    metadata: {
      sessionId,
      command,
      exitCode: exec.ok ? exec.exitCode : null,
      error: exec.ok ? (exec.exitCode !== 0 ? exec.stderr.slice(0, 500) : undefined) : exec.error,
    },
    ip,
  });

  if (!exec.ok) return jsonError(c, toStatusCode(exec.status), exec.error);
  return c.json({
    ok: exec.exitCode === 0,
    stdout: exec.stdout,
    stderr: exec.stderr,
    exitCode: exec.exitCode,
  });
});

dockerSessionRoutes.post("/:id/docker/compose/action", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const sessionId = c.req.param("id");
  const body = await c.req
    .json<{
      project?: string;
      workDir?: string;
      action?: string;
      detached?: boolean;
      confirmDestructive?: boolean;
    }>()
    .catch(() => ({} as Record<string, any>));

  if (!body.action || !COMPOSE_ACTIONS.has(body.action as ComposeAction)) {
    return jsonError(c, 400, "Invalid compose action");
  }
  const action = body.action as ComposeAction;
  let command: string;
  try {
    command = buildComposeActionCommand({
      project: body.project,
      workDir: body.workDir,
      action,
    });
  } catch (err) {
    return jsonError(c, 400, err instanceof Error ? err.message : "Invalid input");
  }

  const risk = assessCommandRisk(command);
  const requestId = c.res.headers.get("X-Request-Id") ?? undefined;
  const ip = getBasicAuthClientKey(c.req.raw, c.env);
  const actorId = resolveActorId(principal, user);

  if (risk.riskLevel === "destructive" && body.confirmDestructive !== true) {
    return c.json(
      {
        error: "Confirmation required for destructive compose action",
        requiresConfirmation: true,
        riskLevel: risk.riskLevel,
        reasons: risk.reasons,
      },
      409,
    );
  }

  const useDetached = body.detached === true && (action === "up" || action === "pull");
  const jobId = useDetached ? newId().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) : null;
  const finalCmd = jobId ? buildDetachedJobCommand(jobId, command) : command;

  const exec = await execOnSession(
    c.env,
    user.id,
    sessionId,
    finalCmd,
    useDetached ? 10_000 : 25_000,
  );
  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId,
    requestId,
    action: `docker.compose.${action}`,
    targetType: "compose",
    targetId: body.project ?? body.workDir ?? "unknown",
    riskLevel: mapRiskToAuditLevel(risk.riskLevel),
    result: exec.ok && exec.exitCode === 0 ? "success" : "error",
    metadata: {
      sessionId,
      detached: Boolean(jobId),
      jobId,
      exitCode: exec.ok ? exec.exitCode : null,
    },
    ip,
  });

  if (!exec.ok) return jsonError(c, toStatusCode(exec.status), exec.error);
  return c.json({
    ok: exec.exitCode === 0,
    jobId,
    stdout: exec.stdout,
    stderr: exec.stderr,
    exitCode: exec.exitCode,
  });
});

dockerSessionRoutes.post("/:id/docker/images/action", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const sessionId = c.req.param("id");
  const body = await c.req
    .json<{ image?: string; action?: string; confirmDestructive?: boolean }>()
    .catch(() => ({} as { image?: string; action?: string; confirmDestructive?: boolean }));

  if (body.action !== "pull" && body.action !== "rm") {
    return jsonError(c, 400, "Invalid image action");
  }
  const action = body.action as ImageAction;
  let imageRef: string;
  try {
    imageRef = validateImageRef(body.image ?? "");
  } catch (err) {
    return jsonError(c, 400, err instanceof Error ? err.message : "Invalid image");
  }

  const command =
    action === "pull"
      ? `docker pull ${shellQuote(imageRef)}`
      : `docker rmi ${shellQuote(imageRef)}`;

  const risk = assessCommandRisk(command);
  if ((action === "rm" || risk.riskLevel === "destructive") && body.confirmDestructive !== true) {
    return c.json(
      {
        error: "Confirmation required to remove Docker image",
        requiresConfirmation: true,
        riskLevel: "high",
      },
      409,
    );
  }

  const useDetached = action === "pull";
  const jobId = useDetached ? newId().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24) : null;
  const finalCmd = jobId ? buildDetachedJobCommand(jobId, command) : command;
  const exec = await execOnSession(c.env, user.id, sessionId, finalCmd, 15_000);

  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId: resolveActorId(principal, user),
    requestId: c.res.headers.get("X-Request-Id") ?? undefined,
    action: `docker.image.${action}`,
    targetType: "image",
    targetId: imageRef,
    riskLevel: action === "rm" ? "high" : "medium",
    result: exec.ok && exec.exitCode === 0 ? "success" : "error",
    metadata: { sessionId, jobId, exitCode: exec.ok ? exec.exitCode : null },
    ip: getBasicAuthClientKey(c.req.raw, c.env),
  });

  if (!exec.ok) return jsonError(c, toStatusCode(exec.status), exec.error);
  return c.json({
    ok: exec.exitCode === 0,
    jobId,
    stdout: exec.stdout,
    stderr: exec.stderr,
    exitCode: exec.exitCode,
  });
});

dockerSessionRoutes.post("/:id/docker/volumes/action", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const sessionId = c.req.param("id");
  const body = await c.req
    .json<{ volume?: string; action?: string; confirmDestructive?: boolean }>()
    .catch(() => ({} as { volume?: string; action?: string; confirmDestructive?: boolean }));

  if (body.action !== "rm") {
    return jsonError(c, 400, "Invalid volume action");
  }
  let volumeName: string;
  try {
    volumeName = validateDockerRef(body.volume ?? "");
  } catch (err) {
    return jsonError(c, 400, err instanceof Error ? err.message : "Invalid volume");
  }

  if (body.confirmDestructive !== true) {
    return c.json(
      {
        error: "Confirmation required to delete Docker volume",
        requiresConfirmation: true,
        riskLevel: "high",
      },
      409,
    );
  }

  const exec = await execOnSession(
    c.env,
    user.id,
    sessionId,
    `docker volume rm ${shellQuote(volumeName)}`,
    15_000,
  );

  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId: resolveActorId(principal, user),
    requestId: c.res.headers.get("X-Request-Id") ?? undefined,
    action: "docker.volume.rm",
    targetType: "volume",
    targetId: volumeName,
    riskLevel: "high",
    result: exec.ok && exec.exitCode === 0 ? "success" : "error",
    metadata: { sessionId, exitCode: exec.ok ? exec.exitCode : null },
    ip: getBasicAuthClientKey(c.req.raw, c.env),
  });

  if (!exec.ok) return jsonError(c, toStatusCode(exec.status), exec.error);
  return c.json({
    ok: exec.exitCode === 0,
    stdout: exec.stdout,
    stderr: exec.stderr,
    exitCode: exec.exitCode,
  });
});

dockerSessionRoutes.post("/:id/docker/compose/deploy", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const sessionId = c.req.param("id");
  const body = await c.req
    .json<{
      workDir?: string;
      project?: string;
      composeYaml?: string;
      envSecretSetId?: string | null;
      inlineEnv?: Record<string, string>;
      start?: boolean;
    }>()
    .catch(() => ({} as Record<string, any>));

  let workDir: string;
  let project: string | undefined;
  try {
    workDir = validateRemoteDir(body.workDir ?? "");
    if (body.project?.trim()) {
      project = validateComposeProject(body.project);
    }
  } catch (err) {
    return jsonError(c, 400, err instanceof Error ? err.message : "Invalid path");
  }

  const composeYaml = typeof body.composeYaml === "string" ? body.composeYaml : "";
  if (!composeYaml.trim() || composeYaml.length > 256 * 1024) {
    return jsonError(c, 400, "composeYaml is required (max 256 KB)");
  }

  const mergedEnv: Record<string, string> = {};
  let envSetName: string | null = null;
  if (body.envSecretSetId) {
    const resolved = await resolveEnvSecretSetValues(
      c.env.DB,
      c.env,
      user.id,
      body.envSecretSetId,
    );
    if (!resolved) {
      return jsonError(c, 404, "Selected env secret set not found");
    }
    envSetName = resolved.name;
    Object.assign(mergedEnv, resolved.entries);
  }
  if (body.inlineEnv && typeof body.inlineEnv === "object") {
    Object.assign(mergedEnv, body.inlineEnv);
  }

  let envFileB64: string | undefined;
  if (Object.keys(mergedEnv).length > 0) {
    try {
      const envText = formatEnvFile(mergedEnv);
      envFileB64 = stringToBase64(envText);
    } catch (err) {
      return jsonError(c, 400, err instanceof Error ? err.message : "Invalid env entries");
    }
  }

  const deployCmd = buildComposeDeployCommand({
    workDir,
    composeYamlB64: stringToBase64(composeYaml),
    envFileB64,
  });

  const writeRes = await execOnSession(c.env, user.id, sessionId, deployCmd, 15_000);
  if (!writeRes.ok) return jsonError(c, toStatusCode(writeRes.status), writeRes.error);
  if (writeRes.exitCode !== 0) {
    return jsonError(
      c,
      500,
      writeRes.stderr.trim() || "Failed to write compose.yaml / .env",
    );
  }

  let jobId: string | null = null;
  if (body.start !== false) {
    const upCmd = buildComposeActionCommand({
      workDir,
      project,
      action: "up",
    });
    jobId = newId().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
    const launchRes = await execOnSession(
      c.env,
      user.id,
      sessionId,
      buildDetachedJobCommand(jobId, upCmd),
      10_000,
    );
    if (!launchRes.ok || launchRes.exitCode !== 0) {
      return jsonError(
        c,
        500,
        launchRes.ok ? launchRes.stderr || "Failed to launch compose up" : launchRes.error,
      );
    }
  }

  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId: resolveActorId(principal, user),
    requestId: c.res.headers.get("X-Request-Id") ?? undefined,
    action: "docker.compose.deploy",
    targetType: "compose",
    targetId: project ?? workDir,
    riskLevel: "medium",
    result: "success",
    metadata: {
      sessionId,
      workDir,
      project: project ?? null,
      envSetName,
      envKeyCount: Object.keys(mergedEnv).length,
      started: body.start !== false,
      jobId,
    },
    ip: getBasicAuthClientKey(c.req.raw, c.env),
  });

  return c.json({
    ok: true,
    workDir,
    jobId,
  });
});
