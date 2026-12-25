import { Hono } from "hono";
import { getBasicAuthClientKey } from "../db/basic-auth-lockout";
import {
  deleteSavedPrivateKey,
  listSavedPrivateKeys,
  upsertSavedPrivateKey,
} from "../db/saved-private-keys";
import { writeAuditLog } from "../lib/audit";
import { jsonError } from "../lib/http";
import type { Variables } from "../types";

export const savedPrivateKeyRoutes = new Hono<{
  Bindings: Env;
  Variables: Variables;
}>();

savedPrivateKeyRoutes.get("/", async (c) => {
  const user = c.get("user");
  try {
    const privateKeys = await listSavedPrivateKeys(c.env.DB, user.id, c.env);
    return c.json({ privateKeys, keys: privateKeys });
  } catch (error) {
    return jsonError(
      c,
      400,
      error instanceof Error ? error.message : "failed to list private keys",
    );
  }
});

savedPrivateKeyRoutes.post("/", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const actorId = principal?.email ?? principal?.actorUserId ?? user.id;
  const requestId = c.res.headers.get("X-Request-Id") ?? undefined;
  const ip = getBasicAuthClientKey(c.req.raw, c.env);

  const body = await c.req.json<{ name?: string; value?: string }>();

  if (!body.value?.trim()) {
    return jsonError(c, 400, "value is required");
  }

  try {
    const privateKey = await upsertSavedPrivateKey(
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
      action: "saved_private_key.upsert",
      targetType: "saved_private_key",
      targetId: privateKey.id,
      riskLevel: "medium",
      result: "success",
      metadata: { name: privateKey.name, encrypted: privateKey.encrypted },
      ip,
    });
    return c.json({ privateKey, key: privateKey }, 201);
  } catch (error) {
    return jsonError(
      c,
      400,
      error instanceof Error ? error.message : "failed to save private key",
    );
  }
});

savedPrivateKeyRoutes.delete("/:id", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const keyId = c.req.param("id");
  const actorId = principal?.email ?? principal?.actorUserId ?? user.id;
  const requestId = c.res.headers.get("X-Request-Id") ?? undefined;
  const ip = getBasicAuthClientKey(c.req.raw, c.env);

  const ok = await deleteSavedPrivateKey(c.env.DB, user.id, keyId);
  if (!ok) return jsonError(c, 404, "saved private key not found");
  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId,
    requestId,
    action: "saved_private_key.delete",
    targetType: "saved_private_key",
    targetId: keyId,
    riskLevel: "medium",
    result: "success",
    ip,
  });
  return c.json({ ok: true });
});
