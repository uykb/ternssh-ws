import { getNetworkProfileWithSecret } from "../../db/network-profiles";
import { CfTunnelWsDialer } from "./cf-tunnel-ws";
import { CfVpcDialer } from "./cf-vpc";
import { DirectTcpDialer } from "./direct";
import { Socks5Dialer } from "./socks5";
import { SshJumpDialer } from "./ssh-jump";
import type { DuplexByteStream, TransportDialContext } from "./types";

export * from "./types";
export { DirectTcpDialer } from "./direct";
export { Socks5Dialer } from "./socks5";
export { CfTunnelWsDialer } from "./cf-tunnel-ws";
export { CfVpcDialer } from "./cf-vpc";
export { SshJumpDialer } from "./ssh-jump";

export async function dialServerTransport(
  ctx: TransportDialContext,
): Promise<DuplexByteStream> {
  const visited = ctx.visitedServerIds ?? new Set<string>([ctx.serverId]);
  const hopDepth = ctx.hopDepth ?? 1;

  if (ctx.jumpServerId) {
    const jumpDialer = new SshJumpDialer({
      ctx,
      jumpServerId: ctx.jumpServerId,
      visitedServerIds: visited,
      hopDepth,
      dialNextHop: dialServerTransport,
    });
    return jumpDialer.dial(ctx.host, ctx.port);
  }

  switch (ctx.networkMode) {
    case "direct": {
      const dialer = new DirectTcpDialer({
        env: ctx.env,
        useSystemDns: ctx.useSystemDns,
      });
      return dialer.dial(ctx.host, ctx.port);
    }

    case "cf_vpc": {
      const profileId = ctx.networkProfileId?.trim();
      if (!profileId) {
        throw new Error("未选择 Cloudflare Workers VPC 网络通道配置");
      }
      const resolved = await getNetworkProfileWithSecret(
        ctx.db,
        ctx.userId,
        profileId,
        ctx.env,
      );
      if (!resolved) {
        throw new Error("关联的网络通道配置不存在");
      }
      if (resolved.record.type !== "cf_vpc") {
        throw new Error(`网络通道类型不匹配: 期望 cf_vpc，实际 ${resolved.record.type}`);
      }
      const bindingName =
        typeof resolved.config.bindingName === "string"
          ? resolved.config.bindingName
          : "";
      ctx.onStatus?.(`正在通过 Cloudflare VPC (${bindingName}) 连接...`);
      const dialer = new CfVpcDialer({
        bindingName,
        env: ctx.env,
      });
      return dialer.dial(ctx.host, ctx.port);
    }

    case "cf_tunnel_ws": {
      const profileId = ctx.networkProfileId?.trim();
      if (!profileId) {
        throw new Error("未选择 Cloudflare Tunnel WS 网络通道配置");
      }
      const resolved = await getNetworkProfileWithSecret(
        ctx.db,
        ctx.userId,
        profileId,
        ctx.env,
      );
      if (!resolved) {
        throw new Error("关联的网络通道配置不存在");
      }
      if (resolved.record.type !== "cf_tunnel_ws") {
        throw new Error(
          `网络通道类型不匹配: 期望 cf_tunnel_ws，实际 ${resolved.record.type}`,
        );
      }
      const tunnelUrl =
        typeof resolved.config.tunnelUrl === "string"
          ? resolved.config.tunnelUrl
          : "";
      const clientId =
        typeof resolved.config.clientId === "string"
          ? resolved.config.clientId
          : undefined;
      ctx.onStatus?.(`正在通过 Cloudflare Tunnel (${resolved.record.name}) 建立隧道...`);
      const dialer = new CfTunnelWsDialer({
        tunnelUrl,
        clientId,
        clientSecret: resolved.secret ?? undefined,
      });
      return dialer.dial(ctx.host, ctx.port);
    }

    case "socks5":
    case "tailscale_gateway": {
      const profileId = ctx.networkProfileId?.trim();
      if (!profileId) {
        throw new Error(
          ctx.networkMode === "tailscale_gateway"
            ? "未选择 Tailscale 网关网络通道配置"
            : "未选择 SOCKS5 代理网络通道配置",
        );
      }
      const resolved = await getNetworkProfileWithSecret(
        ctx.db,
        ctx.userId,
        profileId,
        ctx.env,
      );
      if (!resolved) {
        throw new Error("关联的网络通道配置不存在");
      }
      if (resolved.record.type !== ctx.networkMode) {
        throw new Error(
          `网络通道类型不匹配: 期望 ${ctx.networkMode}，实际 ${resolved.record.type}`,
        );
      }
      const proxyHost =
        typeof resolved.config.proxyHost === "string"
          ? resolved.config.proxyHost
          : "";
      const proxyPort =
        typeof resolved.config.proxyPort === "number"
          ? resolved.config.proxyPort
          : Number(resolved.config.proxyPort);
      const username =
        typeof resolved.config.username === "string"
          ? resolved.config.username
          : undefined;
      ctx.onStatus?.(
        `正在通过 ${ctx.networkMode === "tailscale_gateway" ? "Tailscale 网关" : "SOCKS5 代理"} (${proxyHost}:${proxyPort}) 连接...`,
      );
      const dialer = new Socks5Dialer({
        proxyHost,
        proxyPort,
        username,
        password: resolved.secret ?? undefined,
        env: ctx.env,
        useSystemDns: ctx.useSystemDns,
      });
      return dialer.dial(ctx.host, ctx.port);
    }

    default: {
      const exhaustive: never = ctx.networkMode;
      throw new Error(`不支持的网络传输模式: ${String(exhaustive)}`);
    }
  }
}
