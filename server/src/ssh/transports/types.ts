export type NetworkProfileType =
  | "cf_vpc"
  | "cf_tunnel_ws"
  | "socks5"
  | "tailscale_gateway";

export type NetworkMode = "direct" | NetworkProfileType;

export const NETWORK_PROFILE_TYPES: readonly NetworkProfileType[] = [
  "cf_vpc",
  "cf_tunnel_ws",
  "socks5",
  "tailscale_gateway",
] as const;

export const NETWORK_MODES: readonly NetworkMode[] = [
  "direct",
  ...NETWORK_PROFILE_TYPES,
] as const;

export function isNetworkProfileType(value: unknown): value is NetworkProfileType {
  return (
    typeof value === "string" &&
    (NETWORK_PROFILE_TYPES as readonly string[]).includes(value)
  );
}

export function isNetworkMode(value: unknown): value is NetworkMode {
  return (
    typeof value === "string" &&
    (NETWORK_MODES as readonly string[]).includes(value)
  );
}

export interface CfTunnelWsProfileConfig {
  tunnelUrl: string;
  clientId: string;
}

export interface CfVpcProfileConfig {
  bindingName: string;
}

export interface Socks5ProfileConfig {
  proxyHost: string;
  proxyPort: number;
  username?: string;
}

export type NetworkProfileConfig =
  | CfTunnelWsProfileConfig
  | CfVpcProfileConfig
  | Socks5ProfileConfig
  | Record<string, unknown>;

export interface DuplexByteStream {
  readonly readable: ReadableStream<Uint8Array>;
  readonly writable: WritableStream<Uint8Array>;
  close(): Promise<void> | void;
}

export interface TransportDialer {
  readonly name: string;
  dial(targetHost: string, targetPort: number): Promise<DuplexByteStream>;
}

export interface TransportDialContext {
  env: Env;
  db: D1Database;
  userId: string;
  serverId: string;
  host: string;
  port: number;
  networkMode: NetworkMode;
  networkProfileId?: string | null;
  jumpServerId?: string | null;
  useSystemDns?: boolean;
  channel?: "terminal" | "status" | "jump_host";
  actorId?: string;
  onStatus?: (message: string) => void;
  visitedServerIds?: Set<string>;
  hopDepth?: number;
}
