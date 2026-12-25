import { getTerminalCwd } from "@/lib/terminal-cwd-bridge";

export interface TerminalContextSnapshot {
  cwd: string | null;
  osInfo: string | null;
  username: string | null;
  dockerAvailable: boolean | null;
  recentOutput: string | null;
  lastError: string | null;
}

export interface TerminalSessionMeta {
  osInfo?: string | null;
  username?: string | null;
  dockerAvailable?: boolean | null;
  lastError?: string | null;
}

const MAX_RECENT_OUTPUT_LINES = 80;
const MAX_RECENT_OUTPUT_CHARS = 4000;
const MAX_LAST_ERROR_CHARS = 1500;

const bufferReaders = new Map<string, () => string>();
const sessionMetaMap = new Map<string, TerminalSessionMeta>();

const ERROR_PATTERNS = [
  /command not found/i,
  /permission denied/i,
  /traceback \(most recent call last\)/i,
  /\berror:/i,
  /\bfatal:/i,
  /exit status \d+/i,
  /no such file or directory/i,
  /cannot access\b/i,
  /operation not permitted/i,
  /\b(?:EACCES|ENOENT|EADDRINUSE|ECONNREFUSED|ETIMEDOUT)\b/,
  /\bsegmentation fault\b/i,
  /\bsyntax error\b/i,
  /\bfailed to\b/i,
];

function stripAnsiSequences(text: string): string {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    .replace(/\r/g, "");
}

export function sanitizeTerminalOutput(raw: string): string {
  if (!raw) return "";

  let text = stripAnsiSequences(raw);

  // Redact complete PEM private key blocks
  text = text.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    "[REDACTED PRIVATE KEY]",
  );

  // Redact truncated/unclosed PEM private key blocks
  text = text.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*$/g,
    "[REDACTED PRIVATE KEY]",
  );

  // Redact URL embedded credentials (user:pass@host)
  text = text.replace(
    /((?:https?|postgres(?:ql)?|mysql|redis|mongodb(?:\+srv)?|amqp|ftp|sftp):\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi,
    "$1[REDACTED]$3",
  );

  // Redact Authorization Bearer / Basic headers and tokens
  text = text.replace(
    /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
    "$1 [REDACTED]",
  );

  // Redact JWTs
  text = text.replace(
    /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    "[REDACTED_JWT]",
  );

  // Redact well-known secret token prefixes
  text = text.replace(
    /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{16,})\b/g,
    "[REDACTED_TOKEN]",
  );

  // Redact sensitive key=value or key: value assignments
  text = text.replace(
    /(\b[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|API_KEY|APIKEY|ACCESS_KEY|PRIVATE_KEY|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|TOKEN|DB_PASS)\b\s*[:=]\s*)(?:'[^']*'|"[^"]*"|[^\s,;'"`]+)/gi,
    "$1[REDACTED]",
  );

  return text;
}

function extractRecentErrorFromOutput(sanitizedOutput: string): string | null {
  if (!sanitizedOutput) return null;
  const lines = sanitizedOutput.split("\n");
  let lastErrorIdx = -1;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (ERROR_PATTERNS.some((pattern) => pattern.test(line))) {
      lastErrorIdx = i;
      break;
    }
  }
  if (lastErrorIdx === -1) return null;
  const start = Math.max(0, lastErrorIdx - 6);
  const end = Math.min(lines.length, lastErrorIdx + 8);
  const snippet = lines.slice(start, end).join("\n").trim();
  if (!snippet) return null;
  return snippet.length > MAX_LAST_ERROR_CHARS
    ? snippet.slice(-MAX_LAST_ERROR_CHARS)
    : snippet;
}

export function registerTerminalBufferReader(
  sessionId: string,
  reader: () => string,
): () => void {
  bufferReaders.set(sessionId, reader);
  return () => {
    if (bufferReaders.get(sessionId) === reader) {
      bufferReaders.delete(sessionId);
    }
  };
}

export function setTerminalSessionMeta(
  sessionId: string,
  meta: {
    osInfo?: string | null;
    username?: string | null;
    dockerAvailable?: boolean | null;
    lastError?: string | null;
  },
): void {
  const existing = sessionMetaMap.get(sessionId) ?? {};
  const next: TerminalSessionMeta = { ...existing };

  if ("osInfo" in meta) next.osInfo = meta.osInfo ?? null;
  if ("username" in meta) next.username = meta.username ?? null;
  if ("dockerAvailable" in meta) {
    next.dockerAvailable = meta.dockerAvailable ?? null;
  }
  if ("lastError" in meta) {
    next.lastError = meta.lastError
      ? sanitizeTerminalOutput(meta.lastError).slice(-MAX_LAST_ERROR_CHARS)
      : null;
  }

  sessionMetaMap.set(sessionId, next);
}

export function clearTerminalSessionContext(sessionId: string): void {
  bufferReaders.delete(sessionId);
  sessionMetaMap.delete(sessionId);
}

export function getTerminalContextSnapshot(
  sessionId: string | null,
): TerminalContextSnapshot {
  if (!sessionId) {
    return {
      cwd: null,
      osInfo: null,
      username: null,
      dockerAvailable: null,
      recentOutput: null,
      lastError: null,
    };
  }

  const rawCwd = getTerminalCwd(sessionId);
  const cwd = rawCwd && rawCwd !== "." ? rawCwd : null;
  const meta = sessionMetaMap.get(sessionId);

  let recentOutput: string | null = null;
  const reader = bufferReaders.get(sessionId);
  if (reader) {
    try {
      const raw = reader();
      if (raw && raw.trim()) {
        const sanitized = sanitizeTerminalOutput(raw);
        const tailLines = sanitized
          .split("\n")
          .slice(-MAX_RECENT_OUTPUT_LINES)
          .join("\n")
          .trim();
        recentOutput =
          tailLines.length > MAX_RECENT_OUTPUT_CHARS
            ? tailLines.slice(-MAX_RECENT_OUTPUT_CHARS)
            : tailLines || null;
      }
    } catch {
      recentOutput = null;
    }
  }

  const lastError =
    meta?.lastError ??
    (recentOutput ? extractRecentErrorFromOutput(recentOutput) : null);

  return {
    cwd,
    osInfo: meta?.osInfo ?? null,
    username: meta?.username ?? null,
    dockerAvailable: meta?.dockerAvailable ?? null,
    recentOutput,
    lastError,
  };
}
