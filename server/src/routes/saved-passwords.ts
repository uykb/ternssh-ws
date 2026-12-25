import { Hono } from "hono";
import { getBasicAuthClientKey } from "../db/basic-auth-lockout";
import {
  deleteSavedPassword,
  listSavedPasswords,
  upsertSavedPassword,
} from "../db/saved-passwords";
import { writeAuditLog } from "../lib/audit";
import { jsonError } from "../lib/http";
import type { Variables } from "../types";

export const savedPasswordRoutes = new Hono<{
  Bindings: Env;
  Variables: Variables;
}>();

savedPasswordRoutes.get("/", async (c) => {
  const user = c.get("user");
  try {
    const passwords = await listSavedPasswords(c.env.DB, user.id, c.env);
    return c.json({ passwords });
  } catch (error) {
    return jsonError(
      c,
      400,
      error instanceof Error ? error.message : "failed to list passwords",
    );
  }
});

savedPasswordRoutes.post("/", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const actorId = principal?.email ?? principal?.actorUserId ?? user.id;
  const requestId = c.res.headers.get("X-Request-Id") ?? undefined;
  const ip = getBasicAuthClientKey(c.req.raw, c.env);

  const body = await c.req.json<{ name?: string; value?: string }>();

  if (body.value === undefined || body.value === "") {
    return jsonError(c, 400, "value is required");
  }

  try {
    const password = await upsertSavedPassword(
      c.env.DB,
      user.id,
      {
        name: body.name?.trim() ?? "",
        value: body.value,
      },
      c.env,
    );
    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId,
      requestId,
      action: "saved_password.upsert",
      targetType: "saved_password",
      targetId: password.id,
      riskLevel: "medium",
      result: "success",
      metadata: { name: password.name },
      ip,
    });
    return c.json({ password }, 201);
  } catch (error) {
    return jsonError(
      c,
      400,
      error instanceof Error ? error.message : "failed to save password",
    );
  }
});

savedPasswordRoutes.delete("/:id", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const passwordId = c.req.param("id");
  const actorId = principal?.email ?? principal?.actorUserId ?? user.id;
  const requestId = c.res.headers.get("X-Request-Id") ?? undefined;
  const ip = getBasicAuthClientKey(c.req.raw, c.env);

  const ok = await deleteSavedPassword(c.env.DB, user.id, passwordId);
  if (!ok) return jsonError(c, 404, "saved password not found");
  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId,
    requestId,
    action: "saved_password.delete",
    targetType: "saved_password",
    targetId: passwordId,
    riskLevel: "medium",
    result: "success",
    ip,
  });
  return c.json({ ok: true });
});
