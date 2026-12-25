import { Hono, type Context } from "hono";
import {
  createUserAiProfile,
  deleteUserAiProfile,
  getDecryptedAiProfileById,
  listUserAiProfiles,
  resolveUserAiProfile,
  updateUserAiProfile,
} from "../db/user-ai-profiles";
import {
  AiCommandError,
  generateShellCommand,
  generateStructuredAiCommand,
  streamStructuredAiCommand,
  testAiConnection,
  type AiConversationTurn,
  type AiMode,
  type AiTerminalContext,
} from "../lib/ai-command";
import { writeAuditLog } from "../lib/audit";
import type { CommandRiskLevel } from "../lib/command-risk";
import { jsonError } from "../lib/http";
import type { Variables } from "../types";

export const aiRoutes = new Hono<{ Bindings: Env; Variables: Variables }>();

function allowLocalAiUrl(env: Env): boolean {
  return (
    (env as unknown as Record<string, unknown>).ALLOW_LOCAL_AI_URL === "true"
  );
}

function getClientIp(c: Context): string | null {
  return c.req.header("cf-connecting-ip") ?? null;
}

function getAuditActorId(c: Context<{ Bindings: Env; Variables: Variables }>): string {
  const user = c.get("user");
  const principal = c.get("principal");
  return principal?.email ?? principal?.actorUserId ?? user.id;
}

function mapRiskToAudit(
  level: CommandRiskLevel,
): "low" | "medium" | "high" | "critical" {
  if (level === "destructive") return "high";
  if (level === "mutate") return "medium";
  return "low";
}

function safeWaitUntil(c: Context, task: Promise<unknown>): void {
  const handled = task.catch((err) => {
    console.error(
      "ai background task failed",
      err instanceof Error ? err.message : "unknown",
    );
  });

  try {
    const ctx = c.executionCtx;
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(handled);
      return;
    }
  } catch {
    // executionCtx is unavailable in some local/test Hono invocations
  }

  void handled;
}

function parseMode(raw: unknown): AiMode {
  if (raw === "diagnose" || raw === "runbook" || raw === "command") {
    return raw;
  }
  return "command";
}

function parseHistory(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === "string")
    .slice(0, 15);
}

function parseContext(raw: unknown): AiTerminalContext | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    cwd: typeof obj.cwd === "string" ? obj.cwd : null,
    osInfo: typeof obj.osInfo === "string" ? obj.osInfo : null,
    username: typeof obj.username === "string" ? obj.username : null,
    dockerAvailable:
      typeof obj.dockerAvailable === "boolean" ? obj.dockerAvailable : null,
    recentOutput: typeof obj.recentOutput === "string" ? obj.recentOutput : null,
    lastError: typeof obj.lastError === "string" ? obj.lastError : null,
  };
}

function parseConversation(raw: unknown): AiConversationTurn[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const turns: AiConversationTurn[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (
      (obj.role === "user" || obj.role === "assistant") &&
      typeof obj.content === "string" &&
      obj.content.trim()
    ) {
      turns.push({ role: obj.role, content: obj.content });
    }
  }
  return turns.length > 0 ? turns : undefined;
}

function parseCommandBody(body: Record<string, unknown> | null) {
  if (!body || typeof body.prompt !== "string" || !body.prompt.trim()) {
    return null;
  }

  return {
    prompt: body.prompt.trim(),
    history: parseHistory(body.history),
    context: parseContext(body.context),
    conversation: parseConversation(body.conversation),
    locale: typeof body.locale === "string" ? body.locale : undefined,
    profileId:
      typeof body.profileId === "string" && body.profileId.trim()
        ? body.profileId.trim()
        : null,
    mode: parseMode(body.mode),
  };
}

function formatSseEvent(event: string, data: unknown): Uint8Array {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  return new TextEncoder().encode(payload);
}

// Legacy endpoint kept for backwards compatibility
aiRoutes.post("/generate-command", async (c) => {
  const user = c.get("user");
  const body = (await c.req.json().catch(() => null)) as {
    prompt?: unknown;
    history?: unknown;
    profileId?: unknown;
  } | null;

  if (typeof body?.prompt !== "string" || !body.prompt.trim()) {
    return jsonError(c, 400, "Prompt is required");
  }

  const history = parseHistory(body.history);
  const profileId =
    typeof body.profileId === "string" ? body.profileId : undefined;

  try {
    const profile = await resolveUserAiProfile(c.env, user.id, profileId);
    const command = await generateShellCommand({
      prompt: body.prompt,
      history,
      apiBaseUrl: profile.apiBaseUrl,
      apiKey: profile.apiKey,
      model: profile.model,
      allowLocalhostHttp: allowLocalAiUrl(c.env),
    });

    safeWaitUntil(
      c,
      writeAuditLog(c.env.DB, {
        userId: user.id,
        actorId: getAuditActorId(c),
        requestId: c.res.headers.get("X-Request-Id") ?? undefined,
        action: "ai.command.generate_legacy",
        targetType: "ai_profile",
        targetId: profile.id ?? "legacy",
        riskLevel: "low",
        result: "success",
        metadata: { model: profile.model },
        ip: getClientIp(c),
      }),
    );

    return c.json({ command });
  } catch (error) {
    if (error instanceof AiCommandError) {
      return jsonError(c, 400, error.message);
    }
    console.error("generate ai command failed", error);
    return jsonError(
      c,
      502,
      error instanceof Error ? error.message : "Failed to generate command",
    );
  }
});

// Structured command / diagnose / runbook endpoint
aiRoutes.post("/command", async (c) => {
  const user = c.get("user");
  const rawBody = (await c.req.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const parsed = parseCommandBody(rawBody);
  if (!parsed) {
    return jsonError(c, 400, "Prompt is required");
  }

  try {
    const profile = await resolveUserAiProfile(c.env, user.id, parsed.profileId);
    const result = await generateStructuredAiCommand({
      prompt: parsed.prompt,
      history: parsed.history,
      context: parsed.context,
      conversation: parsed.conversation,
      locale: parsed.locale,
      mode: parsed.mode,
      apiBaseUrl: profile.apiBaseUrl,
      apiKey: profile.apiKey,
      model: profile.model,
      allowLocalhostHttp: allowLocalAiUrl(c.env),
    });

    safeWaitUntil(
      c,
      writeAuditLog(c.env.DB, {
        userId: user.id,
        actorId: getAuditActorId(c),
        requestId: c.res.headers.get("X-Request-Id") ?? undefined,
        action: `ai.command.${parsed.mode}`,
        targetType: "ai_profile",
        targetId: profile.id ?? "legacy",
        riskLevel: mapRiskToAudit(result.riskLevel),
        result: "success",
        metadata: {
          mode: parsed.mode,
          model: profile.model,
          commandRiskLevel: result.riskLevel,
          riskReasonCount: result.riskReasons.length,
          stepCount: result.steps?.length ?? 0,
        },
        ip: getClientIp(c),
      }),
    );

    return c.json({
      ...result,
      profileId: profile.id,
      model: profile.model,
    });
  } catch (error) {
    safeWaitUntil(
      c,
      writeAuditLog(c.env.DB, {
        userId: user.id,
        actorId: getAuditActorId(c),
        requestId: c.res.headers.get("X-Request-Id") ?? undefined,
        action: `ai.command.${parsed.mode}`,
        targetType: "ai_profile",
        targetId: parsed.profileId ?? "default",
        riskLevel: "low",
        result: "error",
        metadata: {
          mode: parsed.mode,
          error: error instanceof Error ? error.message : "unknown",
        },
        ip: getClientIp(c),
      }),
    );

    if (error instanceof AiCommandError) {
      return jsonError(c, 400, error.message);
    }
    console.error("structured ai command failed", error);
    return jsonError(
      c,
      502,
      error instanceof Error ? error.message : "Failed to generate command",
    );
  }
});

// SSE streaming structured command / diagnose / runbook endpoint
aiRoutes.post("/command/stream", async (c) => {
  const user = c.get("user");
  const rawBody = (await c.req.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;
  const parsed = parseCommandBody(rawBody);
  if (!parsed) {
    return jsonError(c, 400, "Prompt is required");
  }

  let profile;
  try {
    profile = await resolveUserAiProfile(c.env, user.id, parsed.profileId);
    if (!profile.apiKey.trim()) {
      return jsonError(c, 400, "API key is required");
    }
  } catch (error) {
    if (error instanceof AiCommandError) {
      return jsonError(c, 400, error.message);
    }
    return jsonError(c, 500, "Failed to resolve AI profile");
  }

  const clientIp = getClientIp(c);
  const actorId = getAuditActorId(c);
  const requestId = c.res.headers.get("X-Request-Id") ?? undefined;
  const allowLocal = allowLocalAiUrl(c.env);
  const abortController = new AbortController();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const result = await streamStructuredAiCommand(
          {
            prompt: parsed.prompt,
            history: parsed.history,
            context: parsed.context,
            conversation: parsed.conversation,
            locale: parsed.locale,
            mode: parsed.mode,
            apiBaseUrl: profile.apiBaseUrl,
            apiKey: profile.apiKey,
            model: profile.model,
            allowLocalhostHttp: allowLocal,
          },
          {
            signal: abortController.signal,
            onDelta: (chunk) => {
              controller.enqueue(formatSseEvent("delta", { text: chunk }));
            },
          },
        );

        controller.enqueue(
          formatSseEvent("result", {
            ...result,
            profileId: profile.id,
            model: profile.model,
          }),
        );
        controller.enqueue(formatSseEvent("done", { ok: true }));

        safeWaitUntil(
          c,
          writeAuditLog(c.env.DB, {
            userId: user.id,
            actorId,
            requestId,
            action: `ai.command.stream.${parsed.mode}`,
            targetType: "ai_profile",
            targetId: profile.id ?? "legacy",
            riskLevel: mapRiskToAudit(result.riskLevel),
            result: "success",
            metadata: {
              mode: parsed.mode,
              model: profile.model,
              commandRiskLevel: result.riskLevel,
              riskReasonCount: result.riskReasons.length,
              stepCount: result.steps?.length ?? 0,
            },
            ip: clientIp,
          }),
        );
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Failed to generate command";
        controller.enqueue(formatSseEvent("error", { message }));
        controller.enqueue(formatSseEvent("done", { ok: false }));

        safeWaitUntil(
          c,
          writeAuditLog(c.env.DB, {
            userId: user.id,
            actorId,
            requestId,
            action: `ai.command.stream.${parsed.mode}`,
            targetType: "ai_profile",
            targetId: profile.id ?? "legacy",
            riskLevel: "low",
            result: "error",
            metadata: {
              mode: parsed.mode,
              model: profile.model,
              error: message,
            },
            ip: clientIp,
          }),
        );
      } finally {
        controller.close();
      }
    },
    cancel() {
      abortController.abort();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
});

// Multi-model Profile CRUD & connection testing
aiRoutes.get("/profiles", async (c) => {
  const user = c.get("user");
  const profiles = await listUserAiProfiles(c.env, user.id);
  return c.json({ profiles });
});

aiRoutes.post("/profiles", async (c) => {
  const user = c.get("user");
  const body = (await c.req.json().catch(() => null)) as {
    name?: unknown;
    provider?: unknown;
    apiBaseUrl?: unknown;
    apiKey?: unknown;
    model?: unknown;
    isDefault?: unknown;
  } | null;

  if (!body) {
    return jsonError(c, 400, "Invalid request body");
  }

  try {
    const profile = await createUserAiProfile(c.env, user.id, {
      name: typeof body.name === "string" ? body.name : "",
      provider: typeof body.provider === "string" ? body.provider : undefined,
      apiBaseUrl: typeof body.apiBaseUrl === "string" ? body.apiBaseUrl : "",
      apiKey: typeof body.apiKey === "string" ? body.apiKey : "",
      model: typeof body.model === "string" ? body.model : "",
      isDefault: typeof body.isDefault === "boolean" ? body.isDefault : undefined,
    });

    safeWaitUntil(
      c,
      writeAuditLog(c.env.DB, {
        userId: user.id,
        actorId: getAuditActorId(c),
        requestId: c.res.headers.get("X-Request-Id") ?? undefined,
        action: "ai.profile.create",
        targetType: "ai_profile",
        targetId: profile.id,
        riskLevel: "low",
        result: "success",
        metadata: {
          name: profile.name,
          provider: profile.provider,
          model: profile.model,
        },
        ip: getClientIp(c),
      }),
    );

    return c.json({ profile }, 201);
  } catch (error) {
    if (error instanceof AiCommandError) {
      return jsonError(c, 400, error.message);
    }
    console.error("create ai profile failed", error);
    return jsonError(c, 500, "Failed to create AI profile");
  }
});

aiRoutes.put("/profiles/:id", async (c) => {
  const user = c.get("user");
  const profileId = c.req.param("id");
  const body = (await c.req.json().catch(() => null)) as {
    name?: unknown;
    provider?: unknown;
    apiBaseUrl?: unknown;
    apiKey?: unknown;
    model?: unknown;
    isDefault?: unknown;
  } | null;

  if (!body) {
    return jsonError(c, 400, "Invalid request body");
  }

  try {
    const profile = await updateUserAiProfile(c.env, user.id, profileId, {
      name: typeof body.name === "string" ? body.name : undefined,
      provider: typeof body.provider === "string" ? body.provider : undefined,
      apiBaseUrl:
        typeof body.apiBaseUrl === "string" ? body.apiBaseUrl : undefined,
      apiKey: typeof body.apiKey === "string" ? body.apiKey : undefined,
      model: typeof body.model === "string" ? body.model : undefined,
      isDefault: typeof body.isDefault === "boolean" ? body.isDefault : undefined,
    });

    if (!profile) {
      return jsonError(c, 404, "AI profile not found");
    }

    safeWaitUntil(
      c,
      writeAuditLog(c.env.DB, {
        userId: user.id,
        actorId: getAuditActorId(c),
        requestId: c.res.headers.get("X-Request-Id") ?? undefined,
        action: "ai.profile.update",
        targetType: "ai_profile",
        targetId: profile.id,
        riskLevel: "low",
        result: "success",
        metadata: {
          name: profile.name,
          provider: profile.provider,
          model: profile.model,
          isDefault: profile.isDefault,
        },
        ip: getClientIp(c),
      }),
    );

    return c.json({ profile });
  } catch (error) {
    if (error instanceof AiCommandError) {
      return jsonError(c, 400, error.message);
    }
    console.error("update ai profile failed", error);
    return jsonError(c, 500, "Failed to update AI profile");
  }
});

aiRoutes.delete("/profiles/:id", async (c) => {
  const user = c.get("user");
  const profileId = c.req.param("id");

  const deleted = await deleteUserAiProfile(c.env, user.id, profileId);
  if (!deleted) {
    return jsonError(c, 404, "AI profile not found");
  }

  safeWaitUntil(
    c,
    writeAuditLog(c.env.DB, {
      userId: user.id,
      actorId: getAuditActorId(c),
      requestId: c.res.headers.get("X-Request-Id") ?? undefined,
      action: "ai.profile.delete",
      targetType: "ai_profile",
      targetId: profileId,
      riskLevel: "medium",
      result: "success",
      ip: getClientIp(c),
    }),
  );

  return c.json({ ok: true });
});

aiRoutes.post("/profiles/test", async (c) => {
  const user = c.get("user");
  const body = (await c.req.json().catch(() => null)) as {
    profileId?: unknown;
    apiBaseUrl?: unknown;
    apiKey?: unknown;
    model?: unknown;
  } | null;

  if (!body) {
    return jsonError(c, 400, "Invalid request body");
  }

  let apiBaseUrl =
    typeof body.apiBaseUrl === "string" ? body.apiBaseUrl.trim() : "";
  let apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  let model = typeof body.model === "string" ? body.model.trim() : "";

  if (typeof body.profileId === "string" && body.profileId.trim()) {
    const saved = await getDecryptedAiProfileById(
      c.env,
      user.id,
      body.profileId.trim(),
    );
    if (!saved) {
      return jsonError(c, 404, "AI profile not found");
    }
    if (!apiBaseUrl) apiBaseUrl = saved.apiBaseUrl;
    if (!apiKey) apiKey = saved.apiKey;
    if (!model) model = saved.model;
  }

  try {
    const result = await testAiConnection({
      apiBaseUrl,
      apiKey,
      model,
      allowLocalhostHttp: allowLocalAiUrl(c.env),
    });
    return c.json(result);
  } catch (error) {
    if (error instanceof AiCommandError) {
      return jsonError(c, 400, error.message);
    }
    console.error("test ai profile failed", error);
    return jsonError(
      c,
      502,
      error instanceof Error ? error.message : "Connection test failed",
    );
  }
});
