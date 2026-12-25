import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { getBasicAuthClientKey } from "../db/basic-auth-lockout";
import {
  decryptGockerApiToken,
  deleteGockerConnection,
  getGockerConnection,
  serializeGockerConnection,
  updateGockerHealthStatus,
  upsertGockerConnection,
  type GockerConnectionRecord,
  type GockerMode,
} from "../db/gocker-connections";
import { getNetworkProfileWithSecret } from "../db/network-profiles";
import { getServer } from "../db/servers";
import { writeAuditLog } from "../lib/audit";
import {
  EnvelopeEncryptionRequiredError,
  isEnvelopeEncryptionEnabled,
} from "../lib/crypto-envelope";
import {
  buildGockerBootstrapScript,
  buildLoopbackCurlCommand,
  isLoopbackUrl,
  normalizeGockerAppsPayload,
  parseLoopbackCurlOutput,
  requestOverDuplexStream,
  validateGockerRemoteUrl,
} from "../lib/gocker-client";
import { jsonError } from "../lib/http";
import { dialServerTransport } from "../ssh/transports";
import { execOnSession } from "./docker";
import type { AuthPrincipal, User, Variables } from "../types";

export const gockerRoutes = new Hono<{
  Bindings: Env;
  Variables: Variables;
}>();

const GOCKER_APP_ACTIONS = new Set([
  "deploy",
  "start",
  "stop",
  "restart",
  "rollback",
]);

function resolveActorId(
  principal: AuthPrincipal | undefined,
  user: User,
): string {
  return principal?.email ?? principal?.actorUserId ?? user.id;
}

async function callGocker(opts: {
  env: Env;
  userId: string;
  conn: GockerConnectionRecord;
  sessionId?: string | null;
  method: string;
  path: string;
  body?: unknown;
}): Promise<{ status: number; body: string }> {
  const token = await decryptGockerApiToken(opts.env, opts.conn);

  if (opts.conn.mode === "cli") {
    if (!opts.sessionId) {
      throw new Error("An active SSH session is required for Gocker CLI mode");
    }
    const cmd = buildLoopbackCurlCommand({
      endpointUrl: opts.conn.endpoint_url,
      method: opts.method,
      path: opts.path,
      token,
      body: opts.body,
    });
    const exec = await execOnSession(opts.env, opts.userId, opts.sessionId, cmd, 15_000);
    if (!exec.ok) {
      throw new Error(exec.error);
    }
    return parseLoopbackCurlOutput(exec.stdout);
  }

  // HTTP mode
  const parsedUrl = new URL(opts.conn.endpoint_url);
  const fullPath = `${parsedUrl.pathname.replace(/\/+$/, "")}${opts.path}`;
  const headers: Record<string, string> = {
    "X-Gocker": "1",
    Accept: "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const bodyStr = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  if (bodyStr !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  if (opts.conn.network_profile_id) {
    const profile = await getNetworkProfileWithSecret(
      opts.env.DB,
      opts.userId,
      opts.conn.network_profile_id,
      opts.env,
    );
    if (!profile) {
      throw new Error("Linked network profile not found");
    }
    if (
      profile.record.type === "cf_vpc" ||
      profile.record.type === "socks5" ||
      profile.record.type === "tailscale_gateway"
    ) {
      const port = parsedUrl.port
        ? Number.parseInt(parsedUrl.port, 10)
        : parsedUrl.protocol === "https:"
          ? 443
          : 80;
      const stream = await dialServerTransport({
        env: opts.env,
        db: opts.env.DB,
        userId: opts.userId,
        serverId: opts.conn.server_id,
        host: parsedUrl.hostname,
        port,
        networkMode: profile.record.type,
        networkProfileId: profile.record.id,
        channel: "status",
      });
      return requestOverDuplexStream(stream, {
        method: opts.method,
        path: fullPath,
        hostHeader: parsedUrl.host,
        headers,
        body: bodyStr,
      });
    }
  }

  // Public HTTPS endpoint via Worker fetch
  validateGockerRemoteUrl(opts.conn.endpoint_url);
  if (isLoopbackUrl(opts.conn.endpoint_url)) {
    throw new Error(
      "Use CLI mode (or attach a private network profile) to reach 127.0.0.1 Gocker",
    );
  }
  const res = await fetch(`${opts.conn.endpoint_url.replace(/\/+$/, "")}${opts.path}`, {
    method: opts.method,
    headers,
    body: bodyStr,
    signal: AbortSignal.timeout(12_000),
  });
  return { status: res.status, body: await res.text() };
}

gockerRoutes.get("/bootstrap-preview", async (c) => {
  return c.json({
    version: "v0.3.3",
    license: "Apache-2.0",
    script: buildGockerBootstrapScript({ version: "v0.3.3" }),
    securityNotes: [
      "Pinned version with mandatory SHA-256 checksum verification (no raw curl | sh).",
      "Bound to 127.0.0.1:8080 by default; reach via TernSSH CLI mode or a private network profile.",
      "Keep Git webhooks terminated directly on the Gocker VPS outside TernSSH Cloudflare Access.",
    ],
  });
});

gockerRoutes.get("/connections/:serverId", async (c) => {
  const user = c.get("user");
  const serverId = c.req.param("serverId");
  const conn = await getGockerConnection(c.env.DB, user.id, serverId);
  return c.json({
    encryptionEnabled: isEnvelopeEncryptionEnabled(c.env),
    connection: conn ? serializeGockerConnection(conn) : null,
  });
});

gockerRoutes.put("/connections/:serverId", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const serverId = c.req.param("serverId");
  const server = await getServer(c.env.DB, user.id, serverId);
  if (!server) return jsonError(c, 404, "Server not found");

  const body = await c.req
    .json<{
      enabled?: boolean;
      mode?: string;
      endpointUrl?: string;
      apiToken?: string | null;
      clearApiToken?: boolean;
      networkProfileId?: string | null;
    }>()
    .catch(() => ({} as Record<string, any>));

  const mode: GockerMode = body.mode === "http" ? "http" : "cli";
  const endpointUrl =
    typeof body.endpointUrl === "string" && body.endpointUrl.trim()
      ? body.endpointUrl.trim()
      : "http://127.0.0.1:8080";

  try {
    if (mode === "cli" && !isLoopbackUrl(endpointUrl)) {
      return jsonError(
        c,
        400,
        "CLI mode requires a loopback endpoint (e.g. http://127.0.0.1:8080)",
      );
    }
    if (mode === "http" && !body.networkProfileId) {
      validateGockerRemoteUrl(endpointUrl);
    }
    const saved = await upsertGockerConnection(c.env.DB, c.env, user.id, serverId, {
      enabled: body.enabled === true,
      mode,
      endpointUrl,
      apiToken: body.apiToken,
      clearApiToken: body.clearApiToken === true,
      networkProfileId: body.networkProfileId,
    });

    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: resolveActorId(principal, user),
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "gocker.connection.upsert",
      targetType: "server",
      targetId: serverId,
      riskLevel: "medium",
      result: "success",
      metadata: {
        enabled: saved.enabled,
        mode: saved.mode,
        hasApiToken: saved.hasApiToken,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });

    return c.json(saved);
  } catch (err) {
    if (err instanceof EnvelopeEncryptionRequiredError) {
      return jsonError(c, 412, err.message);
    }
    return jsonError(
      c,
      400,
      err instanceof Error ? err.message : "Invalid Gocker connection config",
    );
  }
});

gockerRoutes.delete("/connections/:serverId", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const serverId = c.req.param("serverId");
  const deleted = await deleteGockerConnection(c.env.DB, user.id, serverId);
  if (!deleted) return jsonError(c, 404, "Connection not found");

  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId: resolveActorId(principal, user),
    requestId: c.res.headers.get("X-Request-Id") ?? undefined,
    action: "gocker.connection.delete",
    targetType: "server",
    targetId: serverId,
    riskLevel: "medium",
    result: "success",
    ip: getBasicAuthClientKey(c.req.raw, c.env),
  });
  return c.json({ ok: true });
});

gockerRoutes.post("/connections/:serverId/test", async (c) => {
  const user = c.get("user");
  const serverId = c.req.param("serverId");
  const conn = await getGockerConnection(c.env.DB, user.id, serverId);
  if (!conn) return jsonError(c, 404, "Gocker connection not configured");

  const body = await c.req
    .json<{ sessionId?: string }>()
    .catch(() => ({} as { sessionId?: string }));

  try {
    const health = await callGocker({
      env: c.env,
      userId: user.id,
      conn,
      sessionId: body.sessionId,
      method: "GET",
      path: "/healthz",
    });

    let version: string | null = null;
    if (conn.mode === "cli" && body.sessionId) {
      const verRes = await execOnSession(
        c.env,
        user.id,
        body.sessionId,
        "(gocker version 2>/dev/null || echo '')",
        8_000,
      );
      if (verRes.ok && verRes.stdout.trim()) {
        version = verRes.stdout.trim().split(/\r?\n/)[0].slice(0, 64);
      }
    }

    if (health.status >= 200 && health.status < 300) {
      await updateGockerHealthStatus(c.env.DB, user.id, serverId, version);
      return c.json({ ok: true, status: health.status, version, health: health.body });
    }
    return c.json(
      { ok: false, status: health.status, error: health.body || "Health check failed" },
      502,
    );
  } catch (err) {
    return jsonError(
      c,
      502,
      err instanceof Error ? err.message : "Failed to reach Gocker daemon",
    );
  }
});

gockerRoutes.get("/connections/:serverId/apps", async (c) => {
  const user = c.get("user");
  const serverId = c.req.param("serverId");
  const sessionId = c.req.query("sessionId") || null;
  const conn = await getGockerConnection(c.env.DB, user.id, serverId);
  if (!conn || !conn.enabled) {
    return jsonError(c, 404, "Gocker connection is not enabled for this server");
  }

  try {
    const res = await callGocker({
      env: c.env,
      userId: user.id,
      conn,
      sessionId,
      method: "GET",
      path: "/api/v1/apps",
    });
    if (res.status < 200 || res.status >= 300) {
      return jsonError(
        c,
        (res.status >= 400 && res.status <= 599 ? res.status : 502) as ContentfulStatusCode,
        res.body || `Gocker returned HTTP ${res.status}`,
      );
    }
    const parsed = res.body ? JSON.parse(res.body) : [];
    return c.json({ apps: normalizeGockerAppsPayload(parsed) });
  } catch (err) {
    return jsonError(
      c,
      502,
      err instanceof Error ? err.message : "Failed to query Gocker apps",
    );
  }
});

gockerRoutes.post("/connections/:serverId/apps/:appId/action", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const serverId = c.req.param("serverId");
  const appId = c.req.param("appId").trim();
  if (!/^[a-zA-Z0-9_.-]{1,128}$/.test(appId)) {
    return jsonError(c, 400, "Invalid Gocker app id");
  }

  const conn = await getGockerConnection(c.env.DB, user.id, serverId);
  if (!conn || !conn.enabled) {
    return jsonError(c, 404, "Gocker connection is not enabled for this server");
  }

  const body = await c.req
    .json<{ sessionId?: string; action?: string; versionId?: string }>()
    .catch(() => ({} as { sessionId?: string; action?: string; versionId?: string }));

  if (!body.action || !GOCKER_APP_ACTIONS.has(body.action)) {
    return jsonError(c, 400, "Invalid Gocker app action");
  }

  const path =
    body.action === "rollback" && body.versionId
      ? `/api/v1/apps/${encodeURIComponent(appId)}/rollback`
      : `/api/v1/apps/${encodeURIComponent(appId)}/${body.action}`;

  try {
    const res = await callGocker({
      env: c.env,
      userId: user.id,
      conn,
      sessionId: body.sessionId,
      method: "POST",
      path,
      body:
        body.action === "rollback" && body.versionId
          ? { versionId: body.versionId }
          : {},
    });

    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: resolveActorId(principal, user),
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: `gocker.app.${body.action}`,
      targetType: "gocker_app",
      targetId: appId,
      riskLevel: body.action === "stop" || body.action === "rollback" ? "high" : "medium",
      result: res.status >= 200 && res.status < 300 ? "success" : "error",
      metadata: { serverId, httpStatus: res.status },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });

    if (res.status < 200 || res.status >= 300) {
      return jsonError(
        c,
        (res.status >= 400 && res.status <= 599 ? res.status : 502) as ContentfulStatusCode,
        res.body || `Gocker returned HTTP ${res.status}`,
      );
    }
    return c.json({ ok: true, status: res.status, body: res.body });
  } catch (err) {
    return jsonError(
      c,
      502,
      err instanceof Error ? err.message : "Failed to execute Gocker action",
    );
  }
});
