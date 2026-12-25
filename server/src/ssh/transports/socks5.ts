import { connectToHost } from "../../lib/resolve-host";
import type { DuplexByteStream, TransportDialer } from "./types";

const SOCKS5_VERSION = 0x05;
const AUTH_METHOD_NO_AUTH = 0x00;
const AUTH_METHOD_USERPASS = 0x02;
const AUTH_METHOD_NO_ACCEPTABLE = 0xff;
const USERPASS_SUBNEG_VERSION = 0x01;
const CMD_CONNECT = 0x01;
const ATYP_IPV4 = 0x01;
const ATYP_DOMAIN = 0x03;
const ATYP_IPV6 = 0x04;

const textEncoder = new TextEncoder();

export interface Socks5DialerOptions {
  proxyHost: string;
  proxyPort: number;
  username?: string;
  password?: string;
  env?: Env;
  useSystemDns?: boolean;
}

function stripBrackets(host: string): string {
  const trimmed = host.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function describeSocks5ReplyError(rep: number): string {
  switch (rep) {
    case 0x01:
      return "SOCKS5 代理通用故障 (general server failure)";
    case 0x02:
      return "SOCKS5 代理规则拒绝连接 (connection not allowed by ruleset)";
    case 0x03:
      return "目标网络不可达 (network unreachable)";
    case 0x04:
      return "目标主机不可达 (host unreachable)";
    case 0x05:
      return "目标拒绝连接 (connection refused)";
    case 0x06:
      return "TTL 已过期 (TTL expired)";
    case 0x07:
      return "SOCKS5 命令不支持 (command not supported)";
    case 0x08:
      return "SOCKS5 地址类型不支持 (address type not supported)";
    default:
      return `SOCKS5 代理返回未知错误码 (0x${rep.toString(16)})`;
  }
}

class BufferedStreamReader {
  private buffer: Uint8Array = new Uint8Array(0);
  private readonly reader: ReadableStreamDefaultReader<Uint8Array>;

  constructor(reader: ReadableStreamDefaultReader<Uint8Array>) {
    this.reader = reader;
  }

  async readExact(byteCount: number): Promise<Uint8Array> {
    while (this.buffer.length < byteCount) {
      const { value, done } = await this.reader.read();
      if (done || !value) {
        throw new Error("SOCKS5 握手期间代理意外关闭连接");
      }
      if (this.buffer.length === 0) {
        this.buffer = value;
      } else {
        const merged = new Uint8Array(this.buffer.length + value.length);
        merged.set(this.buffer);
        merged.set(value, this.buffer.length);
        this.buffer = merged;
      }
    }

    const exact = this.buffer.slice(0, byteCount);
    this.buffer = this.buffer.slice(byteCount);
    return exact;
  }

  takeLeftover(): Uint8Array {
    const leftover = this.buffer;
    this.buffer = new Uint8Array(0);
    return leftover;
  }
}

/**
 * Pure TypeScript RFC 1928 SOCKS5 + RFC 1929 username/password dialer.
 * Uses ATYP=0x03 (DOMAINNAME) so remote gateways such as `tailscaled`
 * resolve MagicDNS (`*.ts.net`) and private hostnames directly.
 */
export class Socks5Dialer implements TransportDialer {
  readonly name = "socks5";
  private readonly options: Socks5DialerOptions;

  constructor(options: Socks5DialerOptions) {
    this.options = options;
  }

  async dial(targetHost: string, targetPort: number): Promise<DuplexByteStream> {
    const { proxyHost, proxyPort, username, password, env, useSystemDns } =
      this.options;

    if (!proxyHost?.trim()) {
      throw new Error("SOCKS5 代理主机未配置");
    }
    if (!Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535) {
      throw new Error("SOCKS5 代理端口无效");
    }

    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      throw new Error("SOCKS5 目标端口无效");
    }

    const cleanTargetHost = stripBrackets(targetHost);
    const hostBytes = textEncoder.encode(cleanTargetHost);
    if (hostBytes.length === 0 || hostBytes.length > 255) {
      throw new Error("SOCKS5 目标主机名长度无效 (1-255 字节)");
    }

    const socket = await connectToHost(proxyHost.trim(), proxyPort, {
      env,
      useSystemDns,
    });

    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;

    try {
      reader = socket.readable.getReader();
      writer = socket.writable.getWriter();
      const buffered = new BufferedStreamReader(reader);
      // 1. Greeting & authentication method negotiation (RFC 1928 §3)
      const hasCredentials = Boolean(username && username.length > 0);
      const greeting = hasCredentials
        ? new Uint8Array([
            SOCKS5_VERSION,
            2,
            AUTH_METHOD_NO_AUTH,
            AUTH_METHOD_USERPASS,
          ])
        : new Uint8Array([SOCKS5_VERSION, 1, AUTH_METHOD_NO_AUTH]);
      await writer.write(greeting);

      const methodReply = await buffered.readExact(2);
      if (methodReply[0] !== SOCKS5_VERSION) {
        throw new Error(
          `SOCKS5 代理版本不匹配: 0x${methodReply[0].toString(16)}`,
        );
      }

      const selectedMethod = methodReply[1];
      if (selectedMethod === AUTH_METHOD_NO_ACCEPTABLE) {
        throw new Error("SOCKS5 代理拒绝了所有认证方式");
      }

      // 2. Optional RFC 1929 username/password subnegotiation
      if (selectedMethod === AUTH_METHOD_USERPASS) {
        if (!hasCredentials) {
          throw new Error("SOCKS5 代理要求用户名/密码认证，但未配置凭据");
        }
        const userBytes = textEncoder.encode(username!);
        const passBytes = textEncoder.encode(password ?? "");
        if (userBytes.length > 255 || passBytes.length > 255) {
          throw new Error("SOCKS5 用户名或密码长度不能超过 255 字节");
        }

        const authPacket = new Uint8Array(
          3 + userBytes.length + passBytes.length,
        );
        authPacket[0] = USERPASS_SUBNEG_VERSION;
        authPacket[1] = userBytes.length;
        authPacket.set(userBytes, 2);
        authPacket[2 + userBytes.length] = passBytes.length;
        authPacket.set(passBytes, 3 + userBytes.length);
        await writer.write(authPacket);

        const authReply = await buffered.readExact(2);
        if (authReply[0] !== USERPASS_SUBNEG_VERSION || authReply[1] !== 0x00) {
          throw new Error("SOCKS5 用户名或密码认证失败");
        }
      } else if (selectedMethod !== AUTH_METHOD_NO_AUTH) {
        throw new Error(
          `SOCKS5 代理返回了不支持的认证方式: 0x${selectedMethod.toString(16)}`,
        );
      }

      // 3. CONNECT request with ATYP=0x03 (remote DNS / MagicDNS resolution)
      const connectReq = new Uint8Array(7 + hostBytes.length);
      connectReq[0] = SOCKS5_VERSION;
      connectReq[1] = CMD_CONNECT;
      connectReq[2] = 0x00; // RSV
      connectReq[3] = ATYP_DOMAIN;
      connectReq[4] = hostBytes.length;
      connectReq.set(hostBytes, 5);
      connectReq[5 + hostBytes.length] = (targetPort >> 8) & 0xff;
      connectReq[6 + hostBytes.length] = targetPort & 0xff;
      await writer.write(connectReq);

      const replyHeader = await buffered.readExact(4);
      if (replyHeader[0] !== SOCKS5_VERSION) {
        throw new Error(
          `SOCKS5 CONNECT 响应版本无效: 0x${replyHeader[0].toString(16)}`,
        );
      }
      if (replyHeader[1] !== 0x00) {
        throw new Error(describeSocks5ReplyError(replyHeader[1]));
      }

      const atyp = replyHeader[3];
      if (atyp === ATYP_IPV4) {
        await buffered.readExact(4 + 2);
      } else if (atyp === ATYP_DOMAIN) {
        const [domainLen] = await buffered.readExact(1);
        await buffered.readExact(domainLen + 2);
      } else if (atyp === ATYP_IPV6) {
        await buffered.readExact(16 + 2);
      } else {
        throw new Error(`SOCKS5 CONNECT 响应包含未知地址类型: 0x${atyp.toString(16)}`);
      }

      // Release writer lock so downstream SSHSession can write directly.
      writer.releaseLock();
      writer = null;

      // Wrap readable so any early target bytes read during handshake are preserved.
      const activeReader = reader;
      let leftover: Uint8Array | null = buffered.takeLeftover();
      let closed = false;

      const closeAll = async (cancelReason?: unknown) => {
        if (closed) return;
        closed = true;
        leftover = null;
        try {
          await activeReader.cancel(cancelReason);
        } catch {
          // ignore
        }
        try {
          activeReader.releaseLock();
        } catch {
          // ignore
        }
        try {
          await socket.close();
        } catch {
          // ignore
        }
      };

      const readable = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (closed) {
            controller.close();
            return;
          }
          if (leftover && leftover.length > 0) {
            const first = leftover;
            leftover = null;
            controller.enqueue(first);
            return;
          }
          try {
            const { value, done } = await activeReader.read();
            if (done) {
              try {
                activeReader.releaseLock();
              } catch {
                // ignore
              }
              controller.close();
            } else if (value) {
              controller.enqueue(value);
            }
          } catch (error) {
            try {
              activeReader.releaseLock();
            } catch {
              // ignore
            }
            controller.error(error);
          }
        },
        async cancel(reason) {
          await closeAll(reason);
        },
      });

      return {
        readable,
        writable: socket.writable,
        close: () => closeAll("closed"),
      };
    } catch (error) {
      try {
        writer?.releaseLock();
      } catch {
        // ignore
      }
      try {
        await reader?.cancel();
      } catch {
        // ignore
      }
      try {
        reader?.releaseLock();
      } catch {
        // ignore
      }
      try {
        await socket.close();
      } catch {
        // ignore
      }
      throw error;
    }
  }
}
