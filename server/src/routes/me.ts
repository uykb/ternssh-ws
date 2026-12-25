import { Hono } from "hono";
import { getAuthMode } from "../auth/identity";
import { getBasicAuthClientKey } from "../db/basic-auth-lockout";
import { resetUserData } from "../db/reset-user-data";
import { SITE_NAME_MAX_LENGTH } from "../db/site-name";
import {
  getUserAiSettings,
  toPublicUserAiSettings,
  updateUserAiSettings,
} from "../db/user-ai-settings";
import { updateUserSiteName } from "../db/users";
import { writeAuditLog } from "../lib/audit";
import { safeLogError } from "../lib/redact";
import type { Variables } from "../types";

export const meRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

meRoutes.get("/", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  return c.json({
    user,
    authMode: await getAuthMode(c.env),
    principal: {
      actorUserId: principal.actorUserId,
      email: principal.email,
      displayName: principal.displayName,
    },
  });
});

meRoutes.put("/site-name", async (c) => {
  const user = c.get("user");
  const body = (await c.req.json().catch(() => null)) as {
    siteName?: unknown;
  } | null;

  if (typeof body?.siteName !== "string") {
    return c.json({ error: "Site name must be a string" }, 400);
  }

  if (body.siteName.trim().length > SITE_NAME_MAX_LENGTH) {
    return c.json(
      {
        error: `Site name must be at most ${SITE_NAME_MAX_LENGTH} characters`,
      },
      400,
    );
  }

  try {
    const updated = await updateUserSiteName(c.env.DB, user.id, body.siteName);
    return c.json({ user: updated });
  } catch (error) {
    const requestId = c.res.headers.get("X-Request-Id") ?? crypto.randomUUID();
    safeLogError("update site name failed", error, { requestId });
    return c.json({ error: "Failed to update site name", requestId }, 500);
  }
});

meRoutes.get("/ai-settings", async (c) => {
  const user = c.get("user");
  const settings = await getUserAiSettings(c.env.DB, user.id, c.env);
  const publicSettings = toPublicUserAiSettings(settings);
  return c.json({
    ...publicSettings,
    settings: publicSettings,
  });
});

meRoutes.put("/ai-settings", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const body = (await c.req.json().catch(() => null)) as {
    apiBaseUrl?: unknown;
    apiKey?: unknown;
    model?: unknown;
  } | null;

  if (typeof body?.apiBaseUrl !== "string") {
    return c.json({ error: "API base URL is required" }, 400);
  }
  if (body.apiKey !== undefined && typeof body.apiKey !== "string") {
    return c.json({ error: "API key must be a string" }, 400);
  }
  if (typeof body.model !== "string") {
    return c.json({ error: "Model is required" }, 400);
  }

  try {
    const settings = await updateUserAiSettings(
      c.env.DB,
      user.id,
      {
        apiBaseUrl: body.apiBaseUrl,
        apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
        model: body.model,
      },
      c.env,
    );
    const publicSettings = toPublicUserAiSettings(settings);
    await writeAuditLog(c.env.DB, {
      userId: user.id,
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      actorType: "human",
      actorId: principal.email ?? principal.actorUserId,
      action: "ai_settings.update",
      targetType: "user_ai_settings",
      targetId: user.id,
      riskLevel: "medium",
      result: "success",
      metadata: {
        apiBaseUrl: publicSettings.apiBaseUrl,
        model: publicSettings.model,
        hasApiKey: publicSettings.hasApiKey,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });
    return c.json({
      ...publicSettings,
      settings: publicSettings,
    });
  } catch (error) {
    const requestId = c.res.headers.get("X-Request-Id") ?? crypto.randomUUID();
    safeLogError("update ai settings failed", error, { requestId });
    return c.json({ error: "Failed to update AI settings", requestId }, 500);
  }
});

meRoutes.post("/reset", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const requestId = c.res.headers.get("X-Request-Id") ?? undefined;
  const ip = getBasicAuthClientKey(c.req.raw, c.env);

  try {
    const dashboard = await resetUserData(c.env.DB, user.id);
    await writeAuditLog(c.env.DB, {
      userId: user.id,
      requestId,
      actorType: "human",
      actorId: principal.email ?? principal.actorUserId,
      action: "user_data.reset",
      targetType: "user",
      targetId: user.id,
      riskLevel: "high",
      result: "success",
      ip,
    });
    return c.json({ dashboard });
  } catch (error) {
    const errRequestId = requestId ?? crypto.randomUUID();
    safeLogError("reset user data failed", error, { requestId: errRequestId });
    return c.json(
      { error: "Failed to reset user data", requestId: errRequestId },
      500,
    );
  }
});
