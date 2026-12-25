import type { Server, TreeNode } from "./api";

export type NetworkProfileType =
  | "cf_vpc"
  | "cf_tunnel_ws"
  | "socks5"
  | "tailscale_gateway";

export type NetworkMode = "direct" | NetworkProfileType;

export interface CfTunnelWsConfig {
  tunnelUrl: string;
  clientId: string;
}

export interface CfVpcConfig {
  bindingName: string;
}

export interface Socks5ProxyConfig {
  proxyHost: string;
  proxyPort: number;
  username?: string;
}

export interface NetworkProfile {
  id: string;
  name: string;
  type: NetworkProfileType;
  config: Record<string, unknown>;
  hasSecret: boolean;
  secretMasked: string;
  created_at: string;
  updated_at: string;
}

export interface CreateNetworkProfileInput {
  name: string;
  type: NetworkProfileType;
  config: Record<string, unknown>;
  secret?: string;
}

export interface UpdateNetworkProfileInput {
  name?: string;
  type?: NetworkProfileType;
  config?: Record<string, unknown>;
  secret?: string;
  clearSecret?: boolean;
}

export const NETWORK_PROFILE_TYPES: readonly NetworkProfileType[] = [
  "cf_tunnel_ws",
  "cf_vpc",
  "socks5",
  "tailscale_gateway",
] as const;

export const NETWORK_MODES: readonly NetworkMode[] = [
  "direct",
  "cf_tunnel_ws",
  "cf_vpc",
  "socks5",
  "tailscale_gateway",
] as const;

export function isTailscaleNetworkMode(mode?: NetworkMode | null): boolean {
  return mode === "socks5" || mode === "tailscale_gateway";
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? `Request failed (${response.status})`);
  }

  return response.json() as Promise<T>;
}

export async function listNetworkProfiles(): Promise<NetworkProfile[]> {
  const response = await requestJson<{ profiles: NetworkProfile[] }>(
    "/api/v1/network-profiles",
  );
  return response.profiles ?? [];
}

export async function createNetworkProfile(
  input: CreateNetworkProfileInput,
): Promise<NetworkProfile> {
  const response = await requestJson<{ profile: NetworkProfile }>(
    "/api/v1/network-profiles",
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return response.profile;
}

export async function updateNetworkProfile(
  id: string,
  input: UpdateNetworkProfileInput,
): Promise<NetworkProfile> {
  const response = await requestJson<{ profile: NetworkProfile }>(
    `/api/v1/network-profiles/${encodeURIComponent(id)}`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
  return response.profile;
}

export async function deleteNetworkProfile(id: string): Promise<void> {
  await requestJson<{ ok: boolean }>(
    `/api/v1/network-profiles/${encodeURIComponent(id)}`,
    {
      method: "DELETE",
    },
  );
}

export function collectServersFromTree(nodes: TreeNode[]): Server[] {
  const servers: Server[] = [];
  const walk = (items: TreeNode[]) => {
    for (const item of items) {
      if (item.type === "server") {
        servers.push(item);
      } else {
        walk(item.children);
      }
    }
  };
  walk(nodes);
  return servers;
}

export interface FlattenedGroupItem {
  id: string;
  name: string;
  path: string;
}

export function collectGroupsFromTree(
  nodes: TreeNode[],
  prefix = "",
): FlattenedGroupItem[] {
  const groups: FlattenedGroupItem[] = [];
  for (const item of nodes) {
    if (item.type === "group") {
      const path = prefix ? `${prefix} / ${item.name}` : item.name;
      groups.push({ id: item.id, name: item.name, path });
      groups.push(...collectGroupsFromTree(item.children, path));
    }
  }
  return groups;
}
