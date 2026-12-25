import { Hono } from "hono";
import { getBasicAuthClientKey } from "../db/basic-auth-lockout";
import {
  ensureDefaultDashboard,
  getDefaultDashboard,
  updateDashboard,
} from "../db/dashboards";
import { resetUserData } from "../db/reset-user-data";
import { writeAuditLog } from "../lib/audit";
import type { Variables } from "../types";

export const dashboardRoutes = new Hono<{
  Bindings: Env;
  Variables: Variables;
}>();

dashboardRoutes.get("/", async (c) => {
  const user = c.get("user");
  const dashboard = await ensureDefaultDashboard(c.env.DB, user.id);
  return c.json(dashboard);
});

dashboardRoutes.put("/", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{
    name?: string;
    layout_json?: string;
    widgets?: Array<{
      id?: string;
      type: string;
      config_json?: string | null;
      grid_x: number;
      grid_y: number;
      grid_w: number;
      grid_h: number;
    }>;
  }>();

  const dashboard = await updateDashboard(c.env.DB, user.id, body);
  return c.json(dashboard);
});

dashboardRoutes.post("/reset", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const actorId = principal?.email ?? principal?.actorUserId ?? user.id;
  const requestId = c.res.headers.get("X-Request-Id") ?? undefined;
  const ip = getBasicAuthClientKey(c.req.raw, c.env);

  try {
    const dashboard = await resetUserData(c.env.DB, user.id);
    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId,
      requestId,
      action: "user_data.reset",
      targetType: "user",
      targetId: user.id,
      riskLevel: "high",
      result: "success",
      ip,
    });
    return c.json(dashboard);
  } catch (error) {
    console.error("reset user data failed", error);
    return c.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to reset user data",
      },
      500,
    );
  }
});

dashboardRoutes.get("/default", async (c) => {
  const user = c.get("user");
  const dashboard =
    (await getDefaultDashboard(c.env.DB, user.id)) ??
    (await ensureDefaultDashboard(c.env.DB, user.id));
  return c.json(dashboard);
});
