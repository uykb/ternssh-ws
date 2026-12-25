const SENSITIVE_KEY_PATTERN =
  /pass(word|phrase)?|secret|token|api[-_]?key|credential|private[-_]?key|authorization|cookie|jwt|master[-_]?key/i;

const PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const ENVELOPE_RE = /enc:v1:[A-Za-z0-9._-]+:[A-Za-z0-9+/=_-]+:[A-Za-z0-9+/=_-]+:[A-Za-z0-9+/=_-]+:[A-Za-z0-9+/=_-]+/g;

const AUTH_HEADER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi;

const API_KEY_TOKEN_RE =
  /\b(sk-[A-Za-z0-9_-]{12,}|sk-ant-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{16})\b/g;

const INLINE_SECRET_RE =
  /(\b(?:password|passphrase|api_?key|secret|token|authorization)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi;

export function redactString(input: string): string {
  if (!input) return input;
  return input
    .replace(PRIVATE_KEY_BLOCK_RE, "[REDACTED_PRIVATE_KEY]")
    .replace(ENVELOPE_RE, "[REDACTED_ENVELOPE]")
    .replace(AUTH_HEADER_RE, "$1 [REDACTED]")
    .replace(API_KEY_TOKEN_RE, "[REDACTED_KEY]")
    .replace(INLINE_SECRET_RE, "$1[REDACTED]");
}

export function redactValue(
  value: unknown,
  maxDepth = 6,
  seen = new WeakSet<object>(),
): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === "string") {
    return redactString(value);
  }

  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (value instanceof Error) {
    return redactError(value);
  }

  if (maxDepth <= 0) {
    return "[Truncated]";
  }

  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    return value.slice(0, 100).map((item) => redactValue(item, maxDepth - 1, seen));
  }

  if (typeof value === "object") {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = "[REDACTED]";
      } else {
        result[key] = redactValue(val, maxDepth - 1, seen);
      }
    }
    return result;
  }

  return String(value);
}

export function redactError(error: unknown): {
  name?: string;
  message: string;
  stack?: string;
} {
  if (error instanceof Error) {
    const stack = error.stack
      ? redactString(error.stack).slice(0, 1500)
      : undefined;
    return {
      name: error.name,
      message: redactString(error.message),
      ...(stack ? { stack } : {}),
    };
  }

  return {
    message: redactString(typeof error === "string" ? error : String(error)),
  };
}

export function safeLogError(
  label: string,
  error: unknown,
  extra?: Record<string, unknown>,
): void {
  const payload: Record<string, unknown> = {
    error: redactError(error),
  };
  if (extra) {
    payload.extra = redactValue(extra);
  }
  console.error(`[ternssh] ${label}`, JSON.stringify(payload));
}
