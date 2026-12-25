import { Hono } from "hono";
import { cors } from "hono/cors";
import {
  authenticateRequest,
  getAuthMode,
  IdentityError,
  unauthorizedResponse,
} from "./auth/identity";
import { ensureDefaultUser } from "./db/users";
import { SshSession } from "./do/ssh-session";
import { safeLogError } from "./lib/redact";
import { aiRoutes } from "./routes/ai";
import { auditRoutes } from "./routes/audit";
import { authRoutes } from "./routes/auth";
import { dashboardRoutes } from "./routes/dashboards";
import { dockerSessionRoutes } from "./routes/docker";
import { dockerAssetRoutes } from "./routes/docker-assets";
import { gockerRoutes } from "./routes/gocker";
import { meRoutes } from "./routes/me";
import { networkProfileRoutes } from "./routes/network-profiles";
import { onboardingRoutes } from "./routes/onboarding";
import { savedPasswordRoutes } from "./routes/saved-passwords";
import { savedPrivateKeyRoutes } from "./routes/saved-private-keys";
import { serverRoutes } from "./routes/servers";
import { sessionRoutes } from "./routes/sessions";
import type { Variables } from "./types";

export { SshSession };

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

const NO_INDEX_HEADER = "noindex, nofollow, noarchive";

function isPublicApiPath(pathname: string): boolean {
  return (
    pathname === "/api/health" || pathname.startsWith("/api/v1/onboarding/")
  );
}

function parseAllowedOrigins(raw?: string): Set<string> {
  if (!raw) return new Set();
  return new Set(
    raw
      .split(",")
      .map((item) => item.trim().replace(/\/+$/, ""))
      .filter(Boolean),
  );
}

function isOriginAllowed(
  origin: string | undefined,
  requestUrl: string,
  env: Env,
): boolean {
  if (!origin) return false;
  const normalized = origin.trim().replace(/\/+$/, "");
  if (!normalized) return false;

  try {
    const reqOrigin = new URL(requestUrl).origin;
    if (normalized === reqOrigin) return true;
  } catch {
    // ignore malformed URL
  }

  return parseAllowedOrigins(env.ALLOWED_ORIGINS).has(normalized);
}

function applySecurityHeaders(headers: Headers, requestId: string): void {
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Request-Id", requestId);
}

app.use("*", async (c, next) => {
  const requestId = c.req.header("X-Request-Id")?.trim() || crypto.randomUUID();
  c.header("X-Request-Id", requestId);
  c.header("X-Content-Type-Options", "nosniff");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "no-referrer");

  if (c.req.header("Upgrade")?.toLowerCase() === "websocket") {
    const origin = c.req.header("Origin");
    if (!isOriginAllowed(origin, c.req.url, c.env)) {
      const res = new Response("Forbidden WebSocket origin", { status: 403 });
      applySecurityHeaders(res.headers, requestId);
      return res;
    }
  }

  await next();
});

app.use(
  "*",
  cors({
    origin: (origin, c) => {
      if (!origin) return "";
      return isOriginAllowed(origin, c.req.url, c.env) ? origin : "";
    },
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "Cf-Access-Jwt-Assertion"],
  }),
);

app.use("*", async (c, next) => {
  const mode = await getAuthMode(c.env);
  const pathname = new URL(c.req.url).pathname;
  const acceptsJson = pathname.startsWith("/api/");
  const requestId = c.res.headers.get("X-Request-Id") ?? crypto.randomUUID();

  const applyNoIndex = () => {
    c.header("X-Robots-Tag", NO_INDEX_HEADER);
  };

  if (pathname.startsWith("/api/") && isPublicApiPath(pathname)) {
    await next();
    return;
  }

  if (mode === "onboarding") {
    if (pathname.startsWith("/api/")) {
      applyNoIndex();
      return c.json({ error: "Setup required", authMode: "onboarding" }, 403);
    }

    await next();
    applyNoIndex();
    return;
  }

  try {
    const principal = await authenticateRequest(c.req.raw, c.env);
    if (pathname.startsWith("/api/v1/") && principal.kind === "service_token") {
      throw new IdentityError(
        "Service token authentication is not permitted on /api/v1/* endpoints",
        403,
      );
    }
    if (acceptsJson) {
      const ownerUser = await ensureDefaultUser(c.env.DB);
      c.set("user", ownerUser);
      c.set("principal", principal);
    }
  } catch (error) {
    if (error instanceof IdentityError) {
      const response = unauthorizedResponse(error, acceptsJson);
      applySecurityHeaders(response.headers, requestId);
      if (mode === "basic") {
        response.headers.set("X-Robots-Tag", NO_INDEX_HEADER);
      }
      return response;
    }
    safeLogError("identity error", error, { requestId, pathname });
    const response = acceptsJson
      ? c.json({ error: "Unauthorized" }, 401)
      : new Response("Unauthorized", { status: 401 });
    applySecurityHeaders(response.headers, requestId);
    if (mode === "basic") {
      response.headers.set("X-Robots-Tag", NO_INDEX_HEADER);
    }
    return response;
  }

  await next();
  if (mode === "basic") {
    applyNoIndex();
  }
});

app.onError((error, c) => {
  const requestId = c.res.headers.get("X-Request-Id") ?? crypto.randomUUID();
  const pathname = new URL(c.req.url).pathname;
  safeLogError("unhandled request error", error, {
    requestId,
    method: c.req.method,
    pathname,
  });

  const response = c.json(
    {
      error: "Internal server error",
      requestId,
    },
    500,
  );
  applySecurityHeaders(response.headers, requestId);
  return response;
});

app.get("/api/health", (c) => c.json({ ok: true }));

app.route("/api/v1/onboarding", onboardingRoutes);

const v1 = new Hono<{ Bindings: Env; Variables: Variables }>();
v1.route("/auth", authRoutes);
v1.route("/me", meRoutes);
v1.route("/servers", serverRoutes);
v1.route("/network-profiles", networkProfileRoutes);
v1.route("/audit-logs", auditRoutes);
v1.route("/saved-passwords", savedPasswordRoutes);
v1.route("/saved-private-keys", savedPrivateKeyRoutes);
v1.route("/dashboards", dashboardRoutes);
v1.route("/sessions", sessionRoutes);
v1.route("/sessions", dockerSessionRoutes);
v1.route("/docker", dockerAssetRoutes);
v1.route("/gocker", gockerRoutes);
v1.route("/ai", aiRoutes);

app.route("/api/v1", v1);

app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
