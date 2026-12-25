import { Hono } from "hono";
import { getBasicAuthClientKey } from "../db/basic-auth-lockout";
import { getServer } from "../db/servers";
import { writeAuditLog } from "../lib/audit";
import { jsonError } from "../lib/http";
import { newId } from "../lib/id";
import type { AuthPrincipal, User, Variables } from "../types";

export const sessionRoutes = new Hono<{
  Bindings: Env;
  Variables: Variables;
}>();

function resolveActorId(
  principal: AuthPrincipal | undefined,
  user: User,
): string {
  return principal?.email ?? principal?.actorUserId ?? user.id;
}

sessionRoutes.post("/", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const body = await c.req.json<{ serverId?: string }>();

  if (!body.serverId) {
    return jsonError(c, 400, "serverId is required");
  }

  const server = await getServer(c.env.DB, user.id, body.serverId);
  if (!server) {
    return jsonError(c, 404, "server not found");
  }

  const requestId = c.res.headers.get("X-Request-Id") ?? undefined;
  const ip = getBasicAuthClientKey(c.req.raw, c.env);
  const actorId = resolveActorId(principal, user);

  const sessionId = newId();
  await c.env.DB
    .prepare(
      "INSERT INTO sessions (id, user_id, server_id, status) VALUES (?, ?, ?, 'active')",
    )
    .bind(sessionId, user.id, server.id)
    .run();

  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId,
    requestId,
    action: "session.create",
    targetType: "server",
    targetId: server.id,
    riskLevel: "low",
    result: "success",
    metadata: {
      sessionId,
      actorUserId: principal?.actorUserId ?? user.id,
      host: server.host,
      port: server.port,
      username: server.username,
    },
    ip,
  });

  const wsUrl = new URL(c.req.url);
  wsUrl.pathname = `/api/v1/sessions/${sessionId}/ws`;
  const sftpUrl = new URL(c.req.url);
  sftpUrl.pathname = `/api/v1/sessions/${sessionId}/sftp/ws`;

  return c.json({
    sessionId,
    wsUrl: wsUrl.pathname,
    sftpWsUrl: sftpUrl.pathname,
    status: "created",
  });
});

async function forwardToSessionDo(
  c: {
    env: Env;
    get: {
      (key: "user"): User;
      (key: "principal"): AuthPrincipal;
    };
    req: { param: (key: string) => string; raw: Request };
  },
  sessionId: string,
) {
  const user = c.get("user");

  const session = await c.env.DB
    .prepare(
      "SELECT id, user_id, server_id, status FROM sessions WHERE id = ? AND user_id = ?",
    )
    .bind(sessionId, user.id)
    .first<{ id: string; user_id: string; server_id: string; status: string }>();

  if (!session) {
    return jsonError(c as never, 404, "session not found");
  }

  const doId = c.env.SSH_SESSION.idFromName(`${user.id}:${sessionId}`);
  const stub = c.env.SSH_SESSION.get(doId);
  return stub.fetch(c.req.raw);
}

sessionRoutes.get("/:id/status", async (c) => {
  return forwardToSessionDo(c, c.req.param("id"));
});

sessionRoutes.get("/:id/sftp/ws", async (c) => {
  return forwardToSessionDo(c, c.req.param("id"));
});

sessionRoutes.get("/:id/ws", async (c) => {
  return forwardToSessionDo(c, c.req.param("id"));
});
