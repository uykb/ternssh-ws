import { Hono } from "hono";
import { getBasicAuthClientKey } from "../db/basic-auth-lockout";
import { getSavedPasswordValue } from "../db/saved-passwords";
import { getSavedPrivateKeyValue } from "../db/saved-private-keys";
import {
  deleteServerHostKeys,
  listServerHostKeys,
} from "../db/server-host-keys";
import {
  copyServer,
  createGroup,
  createServer,
  deleteGroup,
  deleteServer,
  getServer,
  getServerTree,
  moveTreeItem,
  updateGroup,
  updateServer,
} from "../db/servers";
import { writeAuditLog } from "../lib/audit";
import { jsonError } from "../lib/http";
import {
  serializePrivateKeyCredential,
  validatePrivateKeyCredential,
} from "../lib/private-key-credential";
import { isValidServerHost } from "../lib/resolve-host";
import { isNetworkMode, type NetworkMode } from "../ssh/transports/types";
import type { Variables } from "../types";

export const serverRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

function handleServerError(
  c: Parameters<typeof jsonError>[0],
  error: unknown,
  fallback: string,
) {
  return jsonError(
    c,
    400,
    error instanceof Error ? error.message : fallback,
  );
}

function validateHost(host: string | undefined): string | null {
  const trimmed = host?.trim();
  if (!trimmed) return "host is required";
  if (!isValidServerHost(trimmed)) {
    return "host must be a valid IP address or domain name";
  }
  return null;
}

async function resolveSavedCredential(
  env: Env,
  userId: string,
  authType: "password" | "private_key",
  input: {
    credential?: string;
    passphrase?: string;
    saved_password_id?: string;
    saved_private_key_id?: string;
  },
): Promise<string | undefined> {
  if (authType === "password" && input.saved_password_id?.trim()) {
    const saved = await getSavedPasswordValue(
      env.DB,
      userId,
      input.saved_password_id.trim(),
      env,
    );
    if (saved === null) {
      throw new Error("saved password not found");
    }
    return saved;
  }

  if (authType === "private_key" && input.saved_private_key_id?.trim()) {
    const savedKey = await getSavedPrivateKeyValue(
      env.DB,
      userId,
      input.saved_private_key_id.trim(),
      env,
    );
    if (savedKey === null) {
      throw new Error("saved private key not found");
    }
    const serialized = serializePrivateKeyCredential(savedKey, input.passphrase);
    return validatePrivateKeyCredential(serialized);
  }

  const raw = input.credential?.trim();
  if (!raw) return undefined;

  if (authType === "private_key") {
    const serialized = input.passphrase
      ? serializePrivateKeyCredential(raw, input.passphrase)
      : raw;
    return validatePrivateKeyCredential(serialized);
  }

  return raw;
}

serverRoutes.get("/tree", async (c) => {
  const user = c.get("user");
  try {
    const tree = await getServerTree(c.env.DB, user.id);
    return c.json({ tree });
  } catch (error) {
    return handleServerError(c, error, "failed to load server tree");
  }
});

serverRoutes.post("/groups", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{ name?: string; parent_id?: string | null }>();

  if (!body.name?.trim()) return jsonError(c, 400, "name is required");

  try {
    const group = await createGroup(c.env.DB, user.id, {
      name: body.name.trim(),
      parent_id: body.parent_id ?? null,
    });
    return c.json({ group }, 201);
  } catch (error) {
    return handleServerError(c, error, "failed to create group");
  }
});

serverRoutes.put("/groups/:id", async (c) => {
  const user = c.get("user");
  const groupId = c.req.param("id");
  const body = await c.req.json<{ name?: string; parent_id?: string | null }>();

  try {
    const group = await updateGroup(c.env.DB, user.id, groupId, {
      name: body.name?.trim(),
      parent_id: body.parent_id,
    });
    if (!group) return jsonError(c, 404, "group not found");
    return c.json({ group });
  } catch (error) {
    return handleServerError(c, error, "failed to update group");
  }
});

serverRoutes.delete("/groups/:id", async (c) => {
  const user = c.get("user");
  const groupId = c.req.param("id");
  try {
    const deleted = await deleteGroup(c.env.DB, user.id, groupId);
    if (!deleted) return jsonError(c, 404, "group not found");
    return c.json({ ok: true });
  } catch (error) {
    return handleServerError(c, error, "failed to delete group");
  }
});

serverRoutes.put("/move", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{
    type?: "server" | "group";
    id?: string;
    parentId?: string | null;
    sortOrder?: number;
    index?: number;
  }>();

  if (body.type !== "server" && body.type !== "group") {
    return jsonError(c, 400, "type must be server or group");
  }
  if (!body.id) return jsonError(c, 400, "id is required");
  const index = body.index ?? body.sortOrder;
  if (typeof index !== "number") {
    return jsonError(c, 400, "index is required");
  }

  const parentId = body.parentId ?? null;

  try {
    await moveTreeItem(c.env.DB, user.id, {
      type: body.type,
      id: body.id,
      parentId,
      index,
    });
    const tree = await getServerTree(c.env.DB, user.id);
    return c.json({ tree });
  } catch (error) {
    return handleServerError(c, error, "failed to move item");
  }
});

serverRoutes.get("/", async (c) => {
  const user = c.get("user");
  try {
    const tree = await getServerTree(c.env.DB, user.id);
    return c.json({ tree });
  } catch (error) {
    return handleServerError(c, error, "failed to load server tree");
  }
});

serverRoutes.post("/", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const body = await c.req.json<{
    name?: string;
    host?: string;
    port?: number;
    username?: string;
    auth_type?: "password" | "private_key";
    credential?: string;
    passphrase?: string;
    saved_password_id?: string;
    saved_private_key_id?: string;
    group_id?: string | null;
    network_mode?: NetworkMode;
    network_profile_id?: string | null;
    jump_server_id?: string | null;
    tailscale_ssh?: boolean;
  }>();

  if (!body.name?.trim()) return jsonError(c, 400, "name is required");
  const hostError = validateHost(body.host);
  if (hostError) return jsonError(c, 400, hostError);
  if (!body.username?.trim()) return jsonError(c, 400, "username is required");

  const tailscaleSsh = Boolean(body.tailscale_ssh);
  const authType: "password" | "private_key" = tailscaleSsh
    ? "password"
    : (body.auth_type as "password" | "private_key");
  if (!tailscaleSsh && authType !== "password" && authType !== "private_key") {
    return jsonError(c, 400, "auth_type must be password or private_key");
  }

  if (body.network_mode !== undefined && !isNetworkMode(body.network_mode)) {
    return jsonError(c, 400, "invalid network_mode");
  }

  const port = body.port ?? 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return jsonError(c, 400, "port must be between 1 and 65535");
  }

  try {
    const resolvedCredential = tailscaleSsh
      ? ""
      : await resolveSavedCredential(c.env, user.id, authType, body);
    if (!tailscaleSsh && !resolvedCredential) {
      return jsonError(c, 400, "credential is required");
    }

    const server = await createServer(
      c.env.DB,
      user.id,
      {
        name: body.name.trim(),
        host: body.host!.trim(),
        port,
        username: body.username.trim(),
        auth_type: authType,
        credential: resolvedCredential ?? "",
        group_id: body.group_id ?? null,
        network_mode: body.network_mode ?? "direct",
        network_profile_id: body.network_profile_id ?? null,
        jump_server_id: body.jump_server_id ?? null,
        tailscale_ssh: tailscaleSsh,
      },
      c.env,
    );

    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: principal?.email ?? principal?.actorUserId ?? user.id,
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "server.create",
      targetType: "server",
      targetId: server.id,
      riskLevel: "low",
      result: "success",
      metadata: {
        name: server.name,
        host: server.host,
        port: server.port,
        authType: server.auth_type,
        networkMode: server.network_mode,
        jumpServerId: server.jump_server_id,
        tailscaleSsh: server.tailscale_ssh,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });

    return c.json({ server }, 201);
  } catch (error) {
    return handleServerError(c, error, "failed to create server");
  }
});

serverRoutes.post("/:id/copy", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const sourceId = c.req.param("id");
  const body = await c.req.json<{
    name?: string;
    host?: string;
    port?: number;
    username?: string;
    auth_type?: "password" | "private_key";
    credential?: string;
    passphrase?: string;
    saved_password_id?: string;
    saved_private_key_id?: string;
    group_id?: string | null;
    network_mode?: NetworkMode;
    network_profile_id?: string | null;
    jump_server_id?: string | null;
    tailscale_ssh?: boolean;
  }>();

  if (!body.name?.trim()) return jsonError(c, 400, "name is required");
  const hostError = validateHost(body.host);
  if (hostError) return jsonError(c, 400, hostError);
  if (!body.username?.trim()) return jsonError(c, 400, "username is required");

  const tailscaleSsh = body.tailscale_ssh;
  const authType: "password" | "private_key" = tailscaleSsh
    ? "password"
    : (body.auth_type as "password" | "private_key");
  if (!tailscaleSsh && authType !== "password" && authType !== "private_key") {
    return jsonError(c, 400, "auth_type must be password or private_key");
  }

  if (body.network_mode !== undefined && !isNetworkMode(body.network_mode)) {
    return jsonError(c, 400, "invalid network_mode");
  }

  const port = body.port ?? 22;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return jsonError(c, 400, "port must be between 1 and 65535");
  }

  try {
    const credential = tailscaleSsh
      ? ""
      : await resolveSavedCredential(c.env, user.id, authType, body);

    const server = await copyServer(
      c.env.DB,
      user.id,
      sourceId,
      {
        name: body.name.trim(),
        host: body.host!.trim(),
        port,
        username: body.username.trim(),
        auth_type: authType,
        credential,
        group_id: body.group_id ?? null,
        network_mode: body.network_mode,
        network_profile_id: body.network_profile_id,
        jump_server_id: body.jump_server_id,
        tailscale_ssh: body.tailscale_ssh,
      },
      c.env,
    );

    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: principal?.email ?? principal?.actorUserId ?? user.id,
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "server.copy",
      targetType: "server",
      targetId: server.id,
      riskLevel: "low",
      result: "success",
      metadata: {
        sourceId,
        host: server.host,
        port: server.port,
        networkMode: server.network_mode,
        jumpServerId: server.jump_server_id,
        tailscaleSsh: server.tailscale_ssh,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });

    return c.json({ server }, 201);
  } catch (error) {
    return handleServerError(c, error, "failed to copy server");
  }
});

serverRoutes.get("/:id/host-key", async (c) => {
  const user = c.get("user");
  const serverId = c.req.param("id");
  try {
    const server = await getServer(c.env.DB, user.id, serverId);
    if (!server) return jsonError(c, 404, "server not found");

    const hostKeys = await listServerHostKeys(c.env.DB, user.id, serverId);
    return c.json({ hostKeys });
  } catch (error) {
    return handleServerError(c, error, "failed to load host keys");
  }
});

serverRoutes.delete("/:id/host-key", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const serverId = c.req.param("id");
  try {
    const server = await getServer(c.env.DB, user.id, serverId);
    if (!server) return jsonError(c, 404, "server not found");

    const deletedCount = await deleteServerHostKeys(c.env.DB, user.id, serverId);
    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: principal?.email ?? principal?.actorUserId ?? user.id,
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "server.host_key.reset",
      targetType: "server",
      targetId: serverId,
      riskLevel: "high",
      result: "success",
      metadata: {
        host: server.host,
        port: server.port,
        deletedCount,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });

    return c.json({ ok: true });
  } catch (error) {
    return handleServerError(c, error, "failed to reset host key");
  }
});

serverRoutes.put("/:id", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const serverId = c.req.param("id");
  const body = await c.req.json<{
    name?: string;
    host?: string;
    port?: number;
    username?: string;
    auth_type?: "password" | "private_key";
    credential?: string;
    passphrase?: string;
    saved_password_id?: string;
    saved_private_key_id?: string;
    group_id?: string | null;
    network_mode?: NetworkMode;
    network_profile_id?: string | null;
    jump_server_id?: string | null;
    tailscale_ssh?: boolean;
  }>();

  if (
    body.auth_type !== undefined &&
    body.auth_type !== "password" &&
    body.auth_type !== "private_key"
  ) {
    return jsonError(c, 400, "auth_type must be password or private_key");
  }

  if (body.network_mode !== undefined && !isNetworkMode(body.network_mode)) {
    return jsonError(c, 400, "invalid network_mode");
  }

  if (body.port !== undefined) {
    if (!Number.isInteger(body.port) || body.port < 1 || body.port > 65535) {
      return jsonError(c, 400, "port must be between 1 and 65535");
    }
  }

  if (body.host !== undefined) {
    const hostError = validateHost(body.host);
    if (hostError) return jsonError(c, 400, hostError);
  }

  try {
    const existing = await getServer(c.env.DB, user.id, serverId);
    if (!existing) return jsonError(c, 404, "server not found");

    const nextTailscaleSsh =
      body.tailscale_ssh !== undefined
        ? Boolean(body.tailscale_ssh)
        : Boolean(existing.tailscale_ssh);
    const effectiveAuthType: "password" | "private_key" = nextTailscaleSsh
      ? "password"
      : (body.auth_type ?? existing.auth_type);
    let credential = body.credential?.trim();
    let passphrase = body.passphrase;

    if (!nextTailscaleSsh) {
      if (
        (effectiveAuthType === "password" && body.saved_password_id?.trim()) ||
        (effectiveAuthType === "private_key" && body.saved_private_key_id?.trim())
      ) {
        credential = await resolveSavedCredential(
          c.env,
          user.id,
          effectiveAuthType,
          body,
        );
        if (effectiveAuthType === "private_key") {
          passphrase = undefined;
        }
      } else if (credential && effectiveAuthType === "private_key") {
        credential = validatePrivateKeyCredential(
          passphrase
            ? serializePrivateKeyCredential(credential, passphrase)
            : credential,
        );
        passphrase = undefined;
      }
    }

    const server = await updateServer(
      c.env.DB,
      user.id,
      serverId,
      {
        name: body.name?.trim(),
        host: body.host?.trim(),
        username: body.username?.trim(),
        port: body.port,
        auth_type: body.auth_type,
        credential,
        passphrase,
        group_id: body.group_id,
        network_mode: body.network_mode,
        network_profile_id: body.network_profile_id,
        jump_server_id: body.jump_server_id,
        tailscale_ssh: body.tailscale_ssh,
      },
      c.env,
    );

    if (!server) return jsonError(c, 404, "server not found");

    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: principal?.email ?? principal?.actorUserId ?? user.id,
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "server.update",
      targetType: "server",
      targetId: server.id,
      riskLevel: "low",
      result: "success",
      metadata: {
        host: server.host,
        port: server.port,
        authType: server.auth_type,
        networkMode: server.network_mode,
        jumpServerId: server.jump_server_id,
        tailscaleSsh: server.tailscale_ssh,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });

    return c.json({ server });
  } catch (error) {
    return handleServerError(c, error, "failed to update server");
  }
});

serverRoutes.delete("/:id", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const serverId = c.req.param("id");
  try {
    const existing = await getServer(c.env.DB, user.id, serverId);
    if (!existing) return jsonError(c, 404, "server not found");

    const deleted = await deleteServer(c.env.DB, user.id, serverId);
    if (!deleted) return jsonError(c, 404, "server not found");

    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: principal?.email ?? principal?.actorUserId ?? user.id,
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "server.delete",
      targetType: "server",
      targetId: serverId,
      riskLevel: "medium",
      result: "success",
      metadata: {
        name: existing.name,
        host: existing.host,
        port: existing.port,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });

    return c.json({ ok: true });
  } catch (error) {
    return handleServerError(c, error, "failed to delete server");
  }
});
