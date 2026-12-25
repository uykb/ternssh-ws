export type NetworkProfileType =
  | "cf_vpc"
  | "cf_tunnel_ws"
  | "socks5"
  | "tailscale_gateway";

export type NetworkMode = "direct" | NetworkProfileType;

export interface AuthPrincipal {
  actorUserId: string;
  email: string | null;
  displayName: string | null;
  sub: string | null;
  kind: "human" | "service_token";
  commonName?: string | null;
}

export interface User {
  id: string;
  email: string | null;
  display_name: string | null;
  site_name: string | null;
  access_sub?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ServerRecord {
  id: string;
  user_id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type: "password" | "private_key";
  credential_ref: string;
  group_id: string | null;
  sort_order: number;
  network_mode: NetworkMode;
  network_profile_id: string | null;
  jump_server_id: string | null;
  tailscale_ssh: number;
  created_at: string;
  updated_at: string;
}

export interface ServerPublic {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type: "password" | "private_key";
  group_id: string | null;
  sort_order: number;
  network_mode: NetworkMode;
  network_profile_id: string | null;
  jump_server_id: string | null;
  tailscale_ssh: boolean;
  created_at: string;
  updated_at: string;
}

export interface NetworkProfileRecord {
  id: string;
  user_id: string;
  workspace_id: string;
  name: string;
  type: NetworkProfileType;
  config_json: string;
  secret_ref: string | null;
  created_at: string;
  updated_at: string;
}

export interface NetworkProfilePublic {
  id: string;
  name: string;
  type: NetworkProfileType;
  config: Record<string, unknown>;
  hasSecret: boolean;
  secretMasked: string;
  created_at: string;
  updated_at: string;
}

export interface GroupRecord {
  id: string;
  user_id: string;
  name: string;
  parent_id: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export type TreeNode =
  | {
      type: "group";
      id: string;
      name: string;
      parent_id: string | null;
      sort_order: number;
      children: TreeNode[];
    }
  | ({
      type: "server";
    } & ServerPublic);

export interface DashboardRecord {
  id: string;
  user_id: string;
  name: string;
  is_default: number;
  layout_json: string | null;
  created_at: string;
  updated_at: string;
}

export interface DashboardWidgetRecord {
  id: string;
  dashboard_id: string;
  type: string;
  config_json: string | null;
  grid_x: number;
  grid_y: number;
  grid_w: number;
  grid_h: number;
}

export type Variables = {
  user: User;
  principal: AuthPrincipal;
};
