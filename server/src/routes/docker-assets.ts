import { Hono } from "hono";
import { getBasicAuthClientKey } from "../db/basic-auth-lockout";
import {
  createComposeTemplate,
  createEnvSecretSet,
  deleteComposeTemplate,
  deleteEnvSecretSet,
  listComposeTemplates,
  listEnvSecretSets,
  updateEnvSecretSet,
} from "../db/docker-templates";
import { writeAuditLog } from "../lib/audit";
import { COMPOSE_PRESETS } from "../lib/compose-presets";
import {
  EnvelopeEncryptionRequiredError,
  isEnvelopeEncryptionEnabled,
} from "../lib/crypto-envelope";
import { convertDockerRunToCompose } from "../lib/docker-run-parser";
import { jsonError } from "../lib/http";
import type { AuthPrincipal, User, Variables } from "../types";

export const dockerAssetRoutes = new Hono<{
  Bindings: Env;
  Variables: Variables;
}>();

function resolveActorId(
  principal: AuthPrincipal | undefined,
  user: User,
): string {
  return principal?.email ?? principal?.actorUserId ?? user.id;
}

dockerAssetRoutes.get("/presets", async (c) => {
  const user = c.get("user");
  const templates = await listComposeTemplates(c.env.DB, user.id);
  return c.json({ presets: COMPOSE_PRESETS, templates });
});

dockerAssetRoutes.post("/templates", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const body = await c.req
    .json<{
      name?: string;
      category?: string;
      description?: string;
      composeYaml?: string;
      defaultEnv?: Record<string, string>;
    }>()
    .catch(() => ({} as Record<string, any>));

  if (!body.name?.trim() || !body.composeYaml?.trim()) {
    return jsonError(c, 400, "name and composeYaml are required");
  }

  const created = await createComposeTemplate(c.env.DB, user.id, {
    name: body.name,
    category: body.category,
    description: body.description,
    composeYaml: body.composeYaml,
    defaultEnv: body.defaultEnv,
  });

  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId: resolveActorId(principal, user),
    requestId: c.res.headers.get("X-Request-Id") ?? undefined,
    action: "docker.template.create",
    targetType: "compose_template",
    targetId: created.id,
    riskLevel: "low",
    result: "success",
    metadata: { name: created.name, category: created.category },
    ip: getBasicAuthClientKey(c.req.raw, c.env),
  });

  return c.json(created, 201);
});

dockerAssetRoutes.delete("/templates/:id", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const id = c.req.param("id");
  const deleted = await deleteComposeTemplate(c.env.DB, user.id, id);
  if (!deleted) return jsonError(c, 404, "Template not found");

  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId: resolveActorId(principal, user),
    requestId: c.res.headers.get("X-Request-Id") ?? undefined,
    action: "docker.template.delete",
    targetType: "compose_template",
    targetId: id,
    riskLevel: "medium",
    result: "success",
    ip: getBasicAuthClientKey(c.req.raw, c.env),
  });

  return c.json({ ok: true });
});

dockerAssetRoutes.post("/convert-run", async (c) => {
  const body = await c.req
    .json<{ command?: string }>()
    .catch(() => ({} as { command?: string }));
  if (!body.command?.trim()) {
    return jsonError(c, 400, "command is required");
  }
  try {
    return c.json(convertDockerRunToCompose(body.command));
  } catch (err) {
    return jsonError(
      c,
      400,
      err instanceof Error ? err.message : "Failed to parse docker run command",
    );
  }
});

dockerAssetRoutes.get("/env-sets", async (c) => {
  const user = c.get("user");
  const serverId = c.req.query("serverId") || null;
  const items = await listEnvSecretSets(c.env.DB, user.id, serverId);
  return c.json({
    encryptionEnabled: isEnvelopeEncryptionEnabled(c.env),
    items,
  });
});

dockerAssetRoutes.post("/env-sets", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const body = await c.req
    .json<{
      name?: string;
      description?: string;
      serverId?: string | null;
      entries?: Record<string, string>;
    }>()
    .catch(() => ({} as Record<string, any>));

  if (!body.name?.trim()) {
    return jsonError(c, 400, "name is required");
  }
  if (!body.entries || typeof body.entries !== "object" || Array.isArray(body.entries)) {
    return jsonError(c, 400, "entries object is required");
  }

  try {
    const created = await createEnvSecretSet(c.env.DB, c.env, user.id, {
      name: body.name,
      description: body.description,
      serverId: body.serverId,
      entries: body.entries,
    });
    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: resolveActorId(principal, user),
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "docker.env_set.create",
      targetType: "env_secret_set",
      targetId: created.id,
      riskLevel: "medium",
      result: "success",
      metadata: { name: created.name, keyCount: created.keys.length },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });
    return c.json(created, 201);
  } catch (err) {
    if (err instanceof EnvelopeEncryptionRequiredError) {
      return jsonError(c, 412, err.message);
    }
    return jsonError(c, 400, err instanceof Error ? err.message : "Failed to save env set");
  }
});

dockerAssetRoutes.put("/env-sets/:id", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const id = c.req.param("id");
  const body = await c.req
    .json<{
      name?: string;
      description?: string;
      serverId?: string | null;
      entries?: Record<string, string>;
    }>()
    .catch(() => ({} as Record<string, any>));

  try {
    const updated = await updateEnvSecretSet(c.env.DB, c.env, user.id, id, {
      name: body.name,
      description: body.description,
      serverId: body.serverId,
      entries: body.entries,
    });
    if (!updated) return jsonError(c, 404, "Env secret set not found");

    await writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: resolveActorId(principal, user),
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "docker.env_set.update",
      targetType: "env_secret_set",
      targetId: updated.id,
      riskLevel: "medium",
      result: "success",
      metadata: {
        name: updated.name,
        keysUpdated: Boolean(body.entries),
        keyCount: updated.keys.length,
      },
      ip: getBasicAuthClientKey(c.req.raw, c.env),
    });
    return c.json(updated);
  } catch (err) {
    if (err instanceof EnvelopeEncryptionRequiredError) {
      return jsonError(c, 412, err.message);
    }
    return jsonError(c, 400, err instanceof Error ? err.message : "Failed to update env set");
  }
});

dockerAssetRoutes.delete("/env-sets/:id", async (c) => {
  const user = c.get("user");
  const principal = c.get("principal");
  const id = c.req.param("id");
  const deleted = await deleteEnvSecretSet(c.env.DB, user.id, id);
  if (!deleted) return jsonError(c, 404, "Env secret set not found");

  await writeAuditLog(c.env.DB, {
    userId: user.id,
    actorId: resolveActorId(principal, user),
    requestId: c.res.headers.get("X-Request-Id") ?? undefined,
    action: "docker.env_set.delete",
    targetType: "env_secret_set",
    targetId: id,
    riskLevel: "high",
    result: "success",
    ip: getBasicAuthClientKey(c.req.raw, c.env),
  });

  return c.json({ ok: true });
});
