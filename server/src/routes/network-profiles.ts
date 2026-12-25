import { Hono } from "hono";
import { getBasicAuthClientKey } from "../db/basic-auth-lockout";
import {
  createNetworkProfile,
  deleteNetworkProfile,
  getNetworkProfile,
  listNetworkProfiles,
  updateNetworkProfile,
} from "../db/network-profiles";
import { writeAuditLog } from "../lib/audit";
import { jsonError } from "../lib/http";
import { isNetworkProfileType, type NetworkProfileType } from "../ssh/transports/types";
import type { Variables } from "../types";

export const networkProfileRoutes = new Hono<{
  Bindings: Env;
  Variables: Variables;
}>();

function handleRouteError(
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

networkProfileRoutes.get("/", async (c) => {
  const user = c.get("user");

  try {
    const profiles = await listNetworkProfiles(c.env.DB, user.id, c.env);
    return c.json({ profiles });
  } catch (error) {
    return handleRouteError(c, error, "failed to list network profiles");
  }
});

networkProfileRoutes.post("/", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");

  try {
    const body = await c.req.json<{
      name?: string;
      type?: NetworkProfileType;
      config?: unknown;
      secret?: string;
    }>();

    if (!body.name?.trim()) {
      return jsonError(c, 400, "name is required");
    }
    if (!isNetworkProfileType(body.type)) {
      return jsonError(
        c,
        400,
        "type must be cf_vpc, cf_tunnel_ws, socks5, or tailscale_gateway",
      );
    }

    const profile = await createNetworkProfile(
      c.env.DB,
      user.id,
      {
        name: body.name.trim(),
        type: body.type,
        config: body.config,
        secret: typeof body.secret === "string" ? body.secret : undefined,
        workspaceId: "default",
      },
      c.env,
    );

    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: principal?.email ?? principal?.actorUserId ?? user.id,
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "network_profile.create",
      targetType: "network_profile",
      targetId: profile.id,
      riskLevel: "medium",
      result: "success",
      metadata: {
        name: profile.name,
        type: profile.type,
        hasSecret: profile.hasSecret,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });

    return c.json({ profile }, 201);
  } catch (error) {
    return handleRouteError(c, error, "failed to create network profile");
  }
});

networkProfileRoutes.put("/:id", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const profileId = c.req.param("id");

  try {
    const body = await c.req.json<{
      name?: string;
      type?: NetworkProfileType;
      config?: unknown;
      secret?: string;
      clearSecret?: boolean;
    }>();

    if (body.type !== undefined && !isNetworkProfileType(body.type)) {
      return jsonError(
        c,
        400,
        "type must be cf_vpc, cf_tunnel_ws, socks5, or tailscale_gateway",
      );
    }

    const profile = await updateNetworkProfile(
      c.env.DB,
      user.id,
      profileId,
      {
        name: body.name?.trim(),
        type: body.type,
        config: body.config,
        secret: typeof body.secret === "string" ? body.secret : undefined,
        clearSecret: body.clearSecret === true,
      },
      c.env,
    );

    if (!profile) {
      return jsonError(c, 404, "network profile not found");
    }

    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: principal?.email ?? principal?.actorUserId ?? user.id,
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "network_profile.update",
      targetType: "network_profile",
      targetId: profile.id,
      riskLevel: "medium",
      result: "success",
      metadata: {
        name: profile.name,
        type: profile.type,
        hasSecret: profile.hasSecret,
        clearSecret: body.clearSecret === true,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });

    return c.json({ profile });
  } catch (error) {
    return handleRouteError(c, error, "failed to update network profile");
  }
});

networkProfileRoutes.delete("/:id", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const profileId = c.req.param("id");

  try {
    const existing = await getNetworkProfile(c.env.DB, user.id, profileId);
    if (!existing) {
      return jsonError(c, 404, "network profile not found");
    }

    const deleted = await deleteNetworkProfile(c.env.DB, user.id, profileId);
    if (!deleted) {
      return jsonError(c, 404, "network profile not found");
    }

    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: principal?.email ?? principal?.actorUserId ?? user.id,
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "network_profile.delete",
      targetType: "network_profile",
      targetId: profileId,
      riskLevel: "medium",
      result: "success",
      metadata: {
        name: existing.name,
        type: existing.type,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });

    return c.json({ ok: true });
  } catch (error) {
    return handleRouteError(c, error, "failed to delete network profile");
  }
});
