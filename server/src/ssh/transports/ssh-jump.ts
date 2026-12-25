import { getServerHostKey } from "../../db/server-host-keys";
import { getCredentialValue, getServer } from "../../db/servers";
import { writeAuditLog } from "../../lib/audit";
import { buildSSHConnectionConfig } from "../../lib/ssh-connection-config";
import { SSHSession } from "../session";
import type { HostKeyInfo } from "../types";
import {
  isNetworkMode,
  type DuplexByteStream,
  type NetworkMode,
  type TransportDialContext,
  type TransportDialer,
} from "./types";

const MAX_JUMP_HOPS = 2;
const JUMP_HANDSHAKE_TIMEOUT_MS = 20_000;
const JUMP_FORWARD_TIMEOUT_MS = 15_000;

export interface SshJumpDialerOptions {
  ctx: TransportDialContext;
  jumpServerId: string;
  visitedServerIds: Set<string>;
  hopDepth: number;
  dialNextHop: (ctx: TransportDialContext) => Promise<DuplexByteStream>;
}

/**
 * Establishes an SSH connection to a configured jump host, enforces pinned
 * `server_host_keys` fingerprint verification (preventing double-hop MITM),
 * and opens an RFC 4254 §7.2 `direct-tcpip` forwarding stream to the target.
 */
export class SshJumpDialer implements TransportDialer {
  readonly name = "ssh_jump";
  private readonly options: SshJumpDialerOptions;

  constructor(options: SshJumpDialerOptions) {
    this.options = options;
  }

  async dial(targetHost: string, targetPort: number): Promise<DuplexByteStream> {
    const { ctx, jumpServerId, visitedServerIds, hopDepth, dialNextHop } =
      this.options;

    if (!targetHost.trim()) {
      throw new Error("跳板机转发目标主机不能为空");
    }
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      throw new Error("跳板机转发目标端口无效");
    }

    if (hopDepth > MAX_JUMP_HOPS) {
      throw new Error(`跳板机级联深度超过最大限制 (${MAX_JUMP_HOPS} 跳)`);
    }

    if (visitedServerIds.has(jumpServerId)) {
      throw new Error("检测到跳板机环路配置，连接已阻断");
    }

    const jumpServer = await getServer(ctx.db, ctx.userId, jumpServerId);
    if (!jumpServer) {
      throw new Error("配置的跳板机服务器不存在");
    }

    const jumpCredential = await getCredentialValue(
      ctx.db,
      ctx.userId,
      jumpServer.credential_ref,
      ctx.env,
    );
    if (jumpCredential === null || (!jumpServer.tailscale_ssh && !jumpCredential)) {
      throw new Error(`跳板机 "${jumpServer.name}" 凭据不存在`);
    }

    ctx.onStatus?.(
      `正在通过跳板机 ${jumpServer.name} (${jumpServer.host}:${jumpServer.port}) 建立第 ${hopDepth} 跳隧道...`,
    );

    const jumpNetworkMode: NetworkMode = isNetworkMode(jumpServer.network_mode)
      ? jumpServer.network_mode
      : "direct";

    const nextVisited = new Set(visitedServerIds);
    nextVisited.add(jumpServer.id);

    const jumpTransport = await dialNextHop({
      env: ctx.env,
      db: ctx.db,
      userId: ctx.userId,
      serverId: jumpServer.id,
      host: jumpServer.host,
      port: jumpServer.port,
      networkMode: jumpNetworkMode,
      networkProfileId: jumpServer.network_profile_id ?? null,
      jumpServerId: jumpServer.jump_server_id ?? null,
      useSystemDns: ctx.useSystemDns,
      channel: "jump_host",
      actorId: ctx.actorId,
      onStatus: ctx.onStatus,
      visitedServerIds: nextVisited,
      hopDepth: hopDepth + 1,
    });

    let jumpSession: SSHSession | null = null;
    let hostKeyError: string | null = null;
    let stage: "handshake" | "forward" = "handshake";

    try {
      const jumpConfig = buildSSHConnectionConfig(jumpServer, jumpCredential);
      // Always enforce strict signature & pinned host-key verification on jump hosts
      // so double-hop MITM is impossible even if global strict mode is relaxed.
      const strictVerify = true;

      const verifyJumpHostKey = async (
        info: HostKeyInfo,
      ): Promise<"allow" | "reject"> => {
        const pinned = await getServerHostKey(
          ctx.db,
          ctx.userId,
          jumpServer.id,
          info.keyType,
        );

        if (!pinned) {
          hostKeyError = `跳板机 "${jumpServer.name}" (${info.host}:${info.port}) 主机指纹尚未信任，请先直接连接该跳板机并确认指纹后再作为跳板使用`;
          return "reject";
        }

        if (
          pinned.fingerprint_sha256 !== info.fingerprint ||
          pinned.public_key_b64 !== info.publicKeyB64
        ) {
          hostKeyError = `跳板机 "${jumpServer.name}" 主机密钥指纹不匹配！可能存在中间人攻击，连接已阻断`;
          await writeAuditLog(ctx.db, {
            userId: ctx.userId,
            actorId: ctx.actorId ?? ctx.userId,
            action: "ssh.host_key.mismatch",
            targetType: "server",
            targetId: jumpServer.id,
            riskLevel: "critical",
            result: "denied",
            metadata: {
              channel: "jump_host",
              targetServerId: ctx.serverId,
              host: info.host,
              port: info.port,
              keyType: info.keyType,
              expectedFingerprint: pinned.fingerprint_sha256,
              receivedFingerprint: info.fingerprint,
            },
          });
          return "reject";
        }

        return "allow";
      };

      const noopWs = {
        send: () => {},
        close: () => {},
      } as unknown as WebSocket;

      jumpSession = new SSHSession(
        noopWs,
        jumpTransport,
        jumpConfig,
        strictVerify,
        false,
        undefined,
        true,
        verifyJumpHostKey,
      );

      await jumpSession.startHandshake();
      await jumpSession.waitUntilReady(JUMP_HANDSHAKE_TIMEOUT_MS);

      stage = "forward";
      ctx.onStatus?.(
        `跳板机 ${jumpServer.name} 已认证，正在转发到 ${targetHost}:${targetPort}...`,
      );

      const directStream = await jumpSession.openDirectTcpIp(
        targetHost,
        targetPort,
        "127.0.0.1",
        0,
        JUMP_FORWARD_TIMEOUT_MS,
      );

      const activeJumpSession = jumpSession;
      let closed = false;
      const closeAll = async () => {
        if (closed) return;
        closed = true;
        try {
          await directStream.close();
        } catch {
          // ignore
        }
        try {
          activeJumpSession.close(true);
        } catch {
          // ignore
        }
      };

      return {
        readable: directStream.readable,
        writable: directStream.writable,
        close: closeAll,
      };
    } catch (error) {
      if (jumpSession) {
        try {
          jumpSession.close();
        } catch {
          // ignore
        }
      } else {
        try {
          await jumpTransport.close();
        } catch {
          // ignore
        }
      }
      if (hostKeyError) {
        throw new Error(hostKeyError);
      }
      const message = error instanceof Error ? error.message : String(error);
      if (stage === "handshake" && message.includes("超时")) {
        throw new Error(
          `跳板机 "${jumpServer.name}" (${jumpServer.host}:${jumpServer.port}) SSH 握手或认证超时 (${JUMP_HANDSHAKE_TIMEOUT_MS / 1000}s)`,
        );
      }
      if (stage === "forward" && message.includes("超时")) {
        throw new Error(
          `跳板机 "${jumpServer.name}" 转发到目标 ${targetHost}:${targetPort} 超时 (${JUMP_FORWARD_TIMEOUT_MS / 1000}s)`,
        );
      }
      throw new Error(`跳板机 "${jumpServer.name}" 连接失败: ${message}`);
    }
  }
}
