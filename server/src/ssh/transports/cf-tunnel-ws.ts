import type { DuplexByteStream, TransportDialer } from "./types";

const MAX_WS_FRAME_BYTES = 32 * 1024;
const textEncoder = new TextEncoder();

export interface CfTunnelWsDialerOptions {
  tunnelUrl: string;
  clientId?: string;
  clientSecret?: string;
}

const BLOCKED_TUNNEL_HOSTS = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
]);

function isBlockedTunnelHost(rawHostname: string): boolean {
  const host = rawHostname.toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!host) return true;
  if (BLOCKED_TUNNEL_HOSTS.has(host)) return true;
  if (
    host.endsWith(".internal") ||
    host.endsWith(".local") ||
    host.endsWith(".localhost")
  ) {
    return true;
  }

  // IPv6 private/loopback/link-local/metadata/IPv4-mapped
  if (host.includes(":")) {
    if (host === "::" || host === "::1" || host === "0:0:0:0:0:0:0:0" || host === "0:0:0:0:0:0:0:1") {
      return true;
    }
    const v4MappedDotted = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (v4MappedDotted) {
      return isBlockedTunnelHost(v4MappedDotted[1]);
    }
    const v4MappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (v4MappedHex) {
      const hi = parseInt(v4MappedHex[1], 16);
      const lo = parseInt(v4MappedHex[2], 16);
      return isBlockedTunnelHost(
        `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`,
      );
    }
    const firstVal = parseInt(host.split(":")[0], 16);
    if (!Number.isNaN(firstVal)) {
      if ((firstVal & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
      if ((firstVal & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
      if ((firstVal & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local
      if ((firstVal & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    }
    return false;
  }

  // Reject obfuscated single-integer, hex, or shortened numeric IPv4 forms
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true;
  }
  const parts = host.split(".");
  if (
    parts.length >= 2 &&
    parts.length !== 4 &&
    parts.every((p) => /^(?:0x[0-9a-f]+|\d+)$/i.test(p))
  ) {
    return true;
  }
  if (parts.length === 4 && parts.every((p) => /^(?:0x[0-9a-f]+|\d+)$/i.test(p))) {
    if (parts.some((p) => /^0x/i.test(p) || (p.length > 1 && p.startsWith("0")))) {
      return true;
    }
    const nums = parts.map(Number);
    if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b, c] = nums;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
  }

  return false;
}

export function normalizeTunnelFetchUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("Cloudflare Tunnel URL 未配置");
  }

  if (/[\r\n\t\0]/.test(trimmed)) {
    throw new Error("Cloudflare Tunnel URL 包含非法控制字符");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Cloudflare Tunnel URL 格式无效");
  }

  if (parsed.username || parsed.password) {
    throw new Error("Cloudflare Tunnel URL 不允许包含内嵌凭据");
  }

  // Strictly require HTTPS/WSS to prevent cleartext downgrade or protocol injection.
  // Cloudflare Workers outbound fetch() requires https:// when upgrading to WebSocket.
  if (parsed.protocol === "wss:") {
    parsed.protocol = "https:";
  } else if (parsed.protocol !== "https:") {
    throw new Error("Cloudflare Tunnel URL 必须使用 https:// 或 wss:// 协议");
  }

  if (!parsed.hostname || isBlockedTunnelHost(parsed.hostname)) {
    throw new Error("Cloudflare Tunnel URL 主机地址不被允许（禁止内网、回环或元数据地址）");
  }

  return parsed.toString();
}

/**
 * Dials an SSH server exposed through Cloudflare Tunnel WebSocket/TCP proxy
 * using Workers outbound `fetch(..., { headers: { Upgrade: "websocket" } })`
 * with optional Cloudflare Access Service Token headers.
 */
export class CfTunnelWsDialer implements TransportDialer {
  readonly name = "cf_tunnel_ws";
  private readonly options: CfTunnelWsDialerOptions;

  constructor(options: CfTunnelWsDialerOptions) {
    this.options = options;
  }

  async dial(_targetHost: string, _targetPort: number): Promise<DuplexByteStream> {
    const fetchUrl = normalizeTunnelFetchUrl(this.options.tunnelUrl);
    const headers = new Headers({
      Upgrade: "websocket",
    });

    const clientId = this.options.clientId?.trim();
    const clientSecret = this.options.clientSecret?.trim();
    if (clientId) {
      headers.set("CF-Access-Client-Id", clientId);
    }
    if (clientSecret) {
      headers.set("CF-Access-Client-Secret", clientSecret);
    }

    const response = await fetch(fetchUrl, { headers });
    const ws = response.webSocket;
    if (!ws) {
      try {
        await response.body?.cancel();
      } catch {
        // ignore
      }
      throw new Error(
        `Cloudflare Tunnel WebSocket 升级失败 (HTTP ${response.status})，请检查 Tunnel URL 与 Access Service Token 配置`,
      );
    }

    ws.accept();

    let closed = false;
    let readableController: ReadableStreamDefaultController<Uint8Array> | null =
      null;
    const pendingChunks: Uint8Array[] = [];
    let pullRequested = false;

    const closeWs = (code = 1000, reason = "closed") => {
      if (closed) return;
      closed = true;
      try {
        ws.close(code, reason);
      } catch {
        // ignore
      }
    };

    const flushPending = () => {
      if (!readableController) return;
      while (pendingChunks.length > 0) {
        const desired = readableController.desiredSize;
        if (desired !== null && desired <= 0 && !pullRequested) {
          break;
        }
        pullRequested = false;
        const next = pendingChunks.shift()!;
        try {
          readableController.enqueue(next);
        } catch {
          pendingChunks.length = 0;
          break;
        }
      }
    };

    const onMessage = (event: MessageEvent) => {
      if (closed) return;
      let bytes: Uint8Array;
      if (event.data instanceof ArrayBuffer) {
        bytes = new Uint8Array(event.data);
      } else if (ArrayBuffer.isView(event.data)) {
        bytes = new Uint8Array(
          event.data.buffer,
          event.data.byteOffset,
          event.data.byteLength,
        );
      } else if (typeof event.data === "string") {
        bytes = textEncoder.encode(event.data);
      } else {
        return;
      }

      if (bytes.length === 0) return;
      pendingChunks.push(bytes);
      flushPending();
    };

    const onClose = () => {
      if (closed) return;
      closed = true;
      flushPending();
      const ctrl = readableController;
      readableController = null;
      try {
        ctrl?.close();
      } catch {
        // already closed/errored
      }
      cleanupListeners();
    };

    const onError = () => {
      if (closed) return;
      closed = true;
      const ctrl = readableController;
      readableController = null;
      try {
        ctrl?.error(
          new Error("Cloudflare Tunnel WebSocket 传输发生错误"),
        );
      } catch {
        // already closed/errored
      }
      cleanupListeners();
    };

    const cleanupListeners = () => {
      ws.removeEventListener("message", onMessage);
      ws.removeEventListener("close", onClose);
      ws.removeEventListener("error", onError);
    };

    ws.addEventListener("message", onMessage);
    ws.addEventListener("close", onClose);
    ws.addEventListener("error", onError);

    const readable = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          readableController = controller;
          flushPending();
        },
        pull() {
          pullRequested = true;
          flushPending();
        },
        cancel() {
          pendingChunks.length = 0;
          cleanupListeners();
          closeWs(1000, "cancelled");
        },
      },
      { highWaterMark: 64 },
    );

    const writable = new WritableStream<Uint8Array>({
      write(chunk) {
        if (closed) {
          throw new Error("Cloudflare Tunnel WebSocket 已关闭");
        }
        if (chunk.length <= MAX_WS_FRAME_BYTES) {
          ws.send(chunk);
          return;
        }
        for (let offset = 0; offset < chunk.length; offset += MAX_WS_FRAME_BYTES) {
          if (closed) {
            throw new Error("Cloudflare Tunnel WebSocket 已关闭");
          }
          ws.send(chunk.subarray(offset, offset + MAX_WS_FRAME_BYTES));
        }
      },
      close() {
        cleanupListeners();
        closeWs(1000, "stream closed");
      },
      abort() {
        cleanupListeners();
        closeWs(1011, "stream aborted");
      },
    });

    let streamClosed = false;
    return {
      readable,
      writable,
      close: () => {
        if (streamClosed) return;
        streamClosed = true;
        pendingChunks.length = 0;
        cleanupListeners();
        closeWs(1000, "closed");
        const ctrl = readableController;
        readableController = null;
        try {
          ctrl?.close();
        } catch {
          // ignore
        }
      },
    };
  }
}
