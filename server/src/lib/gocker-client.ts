import { validateApiBaseUrl } from "./ai-command";
import { shellQuote, stringToBase64 } from "./docker-ops";
import type { DuplexByteStream } from "../ssh/transports/types";

export interface HttpStreamResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

const DEFAULT_MAX_BYTES = 512 * 1024;
const DEFAULT_TIMEOUT_MS = 12_000;

function decodeChunkedBody(raw: Uint8Array): Uint8Array {
  const decoder = new TextDecoder();
  const out: Uint8Array[] = [];
  let pos = 0;

  while (pos < raw.length) {
    let lineEnd = -1;
    for (let i = pos; i + 1 < raw.length; i++) {
      if (raw[i] === 0x0d && raw[i + 1] === 0x0a) {
        lineEnd = i;
        break;
      }
    }
    if (lineEnd === -1) break;
    const sizeLine = decoder.decode(raw.subarray(pos, lineEnd)).split(";")[0].trim();
    const chunkSize = Number.parseInt(sizeLine, 16);
    if (!Number.isFinite(chunkSize) || chunkSize < 0) break;
    if (chunkSize === 0) break;
    const start = lineEnd + 2;
    const end = Math.min(start + chunkSize, raw.length);
    out.push(raw.subarray(start, end));
    pos = end + 2; // skip trailing CRLF
  }

  let total = 0;
  for (const part of out) total += part.length;
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of out) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

function findHeaderEnd(buf: Uint8Array): number {
  for (let i = 0; i + 3 < buf.length; i++) {
    if (
      buf[i] === 0x0d &&
      buf[i + 1] === 0x0a &&
      buf[i + 2] === 0x0d &&
      buf[i + 3] === 0x0a
    ) {
      return i;
    }
  }
  return -1;
}

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array {
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

/**
 * Minimal HTTP/1.1 client over a DuplexByteStream (SSH direct-tcpip, SOCKS5, CF VPC).
 * Enforces strict timeout and response byte cap for Cloudflare Worker limits.
 */
export async function requestOverDuplexStream(
  stream: DuplexByteStream,
  opts: {
    method: string;
    path: string;
    hostHeader: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
    maxBytes?: number;
  },
): Promise<HttpStreamResponse> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const bodyBytes = opts.body ? encoder.encode(opts.body) : new Uint8Array(0);

  const reqHeaders: Record<string, string> = {
    Host: opts.hostHeader,
    Connection: "close",
    "Accept-Encoding": "identity",
    ...(opts.headers ?? {}),
  };
  if (bodyBytes.length > 0 && !reqHeaders["Content-Length"]) {
    reqHeaders["Content-Length"] = String(bodyBytes.length);
  }

  let head = `${opts.method.toUpperCase()} ${opts.path} HTTP/1.1\r\n`;
  for (const [k, v] of Object.entries(reqHeaders)) {
    head += `${k}: ${v}\r\n`;
  }
  head += "\r\n";

  const headBytes = encoder.encode(head);
  const fullReq = new Uint8Array(headBytes.length + bodyBytes.length);
  fullReq.set(headBytes, 0);
  fullReq.set(bodyBytes, headBytes.length);

  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();

  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`HTTP stream request timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  try {
    await Promise.race([writer.write(fullReq), timeoutPromise]);
    try {
      writer.releaseLock();
    } catch {
      // ignore
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const readRes = await Promise.race([reader.read(), timeoutPromise]);
      if (readRes.done) break;
      const chunk = readRes.value;
      if (chunk && chunk.length > 0) {
        if (total + chunk.length > maxBytes) {
          throw new Error(`HTTP response exceeded max size (${maxBytes} bytes)`);
        }
        chunks.push(chunk);
        total += chunk.length;
      }
    }

    const raw = concatBytes(chunks, total);
    const headerEnd = findHeaderEnd(raw);
    if (headerEnd === -1) {
      throw new Error("Malformed HTTP/1.1 response (missing header terminator)");
    }

    const headerText = decoder.decode(raw.subarray(0, headerEnd));
    const lines = headerText.split("\r\n");
    const statusLine = lines[0] ?? "";
    const statusMatch = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/);
    if (!statusMatch) {
      throw new Error(`Invalid HTTP status line: ${statusLine}`);
    }
    const status = Number.parseInt(statusMatch[1], 10);

    const headers: Record<string, string> = {};
    for (let i = 1; i < lines.length; i++) {
      const colon = lines[i].indexOf(":");
      if (colon > 0) {
        headers[lines[i].slice(0, colon).trim().toLowerCase()] = lines[i]
          .slice(colon + 1)
          .trim();
      }
    }

    const bodyRaw = raw.subarray(headerEnd + 4);
    const isChunked =
      (headers["transfer-encoding"] ?? "").toLowerCase().includes("chunked");
    const bodyBytesFinal = isChunked ? decodeChunkedBody(bodyRaw) : bodyRaw;

    return {
      status,
      headers,
      body: decoder.decode(bodyBytesFinal),
    };
  } finally {
    if (timer) clearTimeout(timer);
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
    try {
      await stream.close();
    } catch {
      // ignore
    }
  }
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}

/**
 * Builds a shell command using curl `-K -` over base64-decoded stdin so
 * Bearer tokens NEVER appear in process argv (`ps`).
 */
export function buildLoopbackCurlCommand(opts: {
  endpointUrl: string;
  method: string;
  path: string;
  token?: string | null;
  body?: unknown;
}): string {
  const base = opts.endpointUrl.trim().replace(/\/+$/, "");
  if (!isLoopbackUrl(base)) {
    throw new Error("CLI mode only allows loopback endpoints (127.0.0.1 / localhost)");
  }
  const url = `${base}${opts.path}`;
  const configLines = [
    `url = "${url.replace(/["\\]/g, "\\$&")}"`,
    `request = "${opts.method.toUpperCase()}"`,
    `header = "X-Gocker: 1"`,
    `header = "Accept: application/json"`,
  ];
  if (opts.token) {
    configLines.push(
      `header = "Authorization: Bearer ${opts.token.replace(/["\\]/g, "\\$&")}"`,
    );
  }
  if (opts.body !== undefined) {
    configLines.push(`header = "Content-Type: application/json"`);
  }
  const cfgB64 = stringToBase64(configLines.join("\n") + "\n");
  if (opts.body !== undefined) {
    const bodyB64 = stringToBase64(JSON.stringify(opts.body));
    return `printf '%s' ${shellQuote(bodyB64)} | base64 -d | curl -sS --max-time 12 -K <(printf '%s' ${shellQuote(cfgB64)} | base64 -d) --data-binary @- -w '\\n__HTTP__:%{http_code}' 2>&1 || true`;
  }
  return `printf '%s' ${shellQuote(cfgB64)} | base64 -d | curl -sS --max-time 12 -K - -w '\\n__HTTP__:%{http_code}' 2>&1 || true`;
}

export function parseLoopbackCurlOutput(stdout: string): {
  status: number;
  body: string;
} {
  const marker = "__HTTP__:";
  const idx = stdout.lastIndexOf(marker);
  if (idx === -1) {
    return { status: 0, body: stdout.trim() };
  }
  const body = stdout.slice(0, idx).trim();
  const code = Number.parseInt(stdout.slice(idx + marker.length).trim(), 10);
  return { status: Number.isFinite(code) ? code : 0, body };
}

export function validateGockerRemoteUrl(rawUrl: string): URL {
  // Reuse SSRF defense; allow http only for loopback/private network profiles checked separately.
  if (isLoopbackUrl(rawUrl)) {
    return new URL(rawUrl);
  }
  const normalized = validateApiBaseUrl(rawUrl, { allowLocalhostHttp: false });
  return new URL(normalized);
}

/**
 * Generates a transparent, pinned-version + SHA-256 verified install script
 * for the optional Gocker companion daemon bound to loopback only.
 * Never uses `curl | sh`.
 */
export function buildGockerBootstrapScript(opts?: {
  version?: string;
  sha256Amd64?: string;
  sha256Arm64?: string;
  listenAddr?: string;
}): string {
  const version = (opts?.version ?? "v0.3.3").replace(/[^a-zA-Z0-9._-]/g, "");
  const listenAddr = opts?.listenAddr ?? "127.0.0.1:8080";
  const shaAmd64 = opts?.sha256Amd64 ?? "<REPLACE_WITH_RELEASE_SHA256_AMD64>";
  const shaArm64 = opts?.sha256Arm64 ?? "<REPLACE_WITH_RELEASE_SHA256_ARM64>";

  return `#!/usr/bin/env bash
set -euo pipefail

# Pinned Gocker companion install (Apache-2.0, loopback-only by default).
# Verify SHA-256 checksums against the official GitHub release before running!
VERSION="${version}"
LISTEN_ADDR="${listenAddr}"
ARCH="$(uname -m)"

case "$ARCH" in
  x86_64|amd64)
    TAR_NAME="gocker-linux-amd64.tar.gz"
    EXPECTED_SHA="${shaAmd64}"
    ;;
  aarch64|arm64)
    TAR_NAME="gocker-linux-arm64.tar.gz"
    EXPECTED_SHA="${shaArm64}"
    ;;
  *)
    echo "Unsupported architecture: $ARCH" >&2
    exit 1
    ;;
esac

if [[ "$EXPECTED_SHA" == \<REPLACE_* ]]; then
  echo "Refusing to install without verified SHA-256 checksum for $VERSION ($TAR_NAME)." >&2
  echo "Check https://github.com/boracomet/gocker/releases/tag/$VERSION" >&2
  exit 1
fi

TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT

curl -fsSL "https://github.com/boracomet/gocker/releases/download/$VERSION/$TAR_NAME" -o "$TMPDIR/$TAR_NAME"
echo "$EXPECTED_SHA  $TMPDIR/$TAR_NAME" | sha256sum -c -
tar -xzf "$TMPDIR/$TAR_NAME" -C "$TMPDIR"
install -m 0755 "$TMPDIR/gocker" /usr/local/bin/gocker

# Run bound to 127.0.0.1 only (reach via TernSSH CLI mode or private network tunnel).
# Do NOT expose Gocker webhooks through TernSSH's Cloudflare Access policy.
/usr/local/bin/gocker service install --listen "$LISTEN_ADDR"
/usr/local/bin/gocker service enable
/usr/local/bin/gocker service start
/usr/local/bin/gocker version
`;
}

export interface GockerAppSummary {
  id: string;
  name: string;
  status: string;
  domain: string | null;
  image: string | null;
  updatedAt: string | null;
}

export function normalizeGockerAppsPayload(raw: unknown): GockerAppSummary[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).apps)
      ? ((raw as Record<string, unknown>).apps as unknown[])
      : [];

  return list
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      id: String(item.id ?? item.appId ?? ""),
      name: String(item.name ?? item.slug ?? item.id ?? "app"),
      status: String(item.status ?? item.state ?? "unknown"),
      domain: typeof item.domain === "string"
        ? item.domain
        : Array.isArray(item.domains) && typeof item.domains[0] === "string"
          ? item.domains[0]
          : null,
      image: typeof item.image === "string" ? item.image : null,
      updatedAt:
        typeof item.updatedAt === "string" || typeof item.updatedAt === "number"
          ? String(item.updatedAt)
          : null,
    }))
    .filter((app) => app.id.length > 0);
}
