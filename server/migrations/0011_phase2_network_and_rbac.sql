-- Phase 2: Private network profiles, multi-user Cloudflare Access JIT, workspaces & RBAC

CREATE TABLE IF NOT EXISTS network_profiles (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL DEFAULT 'default',
  name         TEXT NOT NULL,
  type         TEXT NOT NULL CHECK (type IN ('cf_vpc', 'cf_tunnel_ws', 'socks5', 'tailscale_gateway')),
  config_json  TEXT NOT NULL,
  secret_ref   TEXT REFERENCES credentials(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_network_profiles_user_id
  ON network_profiles(user_id);

ALTER TABLE servers ADD COLUMN network_mode TEXT NOT NULL DEFAULT 'direct';
ALTER TABLE servers ADD COLUMN network_profile_id TEXT REFERENCES network_profiles(id) ON DELETE SET NULL;
ALTER TABLE servers ADD COLUMN jump_server_id TEXT REFERENCES servers(id) ON DELETE SET NULL;
ALTER TABLE servers ADD COLUMN tailscale_ssh INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_servers_network_profile_id
  ON servers(network_profile_id);

CREATE INDEX IF NOT EXISTS idx_servers_jump_server_id
  ON servers(jump_server_id);

ALTER TABLE users ADD COLUMN access_sub TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_access_sub
  ON users(access_sub) WHERE access_sub IS NOT NULL;

CREATE TABLE IF NOT EXISTS workspaces (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO workspaces (id, name, owner_user_id)
VALUES ('default', 'Default Workspace', 'default');

CREATE TABLE IF NOT EXISTS workspace_members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role         TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (workspace_id, user_id)
);

INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role)
VALUES ('default', 'default', 'owner');

CREATE INDEX IF NOT EXISTS idx_workspace_members_user_id
  ON workspace_members(user_id);

CREATE TABLE IF NOT EXISTS rbac_grants (
  id               TEXT PRIMARY KEY,
  workspace_id     TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  subject_type     TEXT NOT NULL CHECK (subject_type IN ('user', 'role')),
  subject_id       TEXT NOT NULL,
  resource_type    TEXT NOT NULL CHECK (resource_type IN ('workspace', 'group', 'server')),
  resource_id      TEXT NOT NULL,
  effect           TEXT NOT NULL CHECK (effect IN ('allow', 'deny')),
  permissions_json TEXT NOT NULL,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_rbac_grants_workspace_subject
  ON rbac_grants(workspace_id, subject_type, subject_id);

CREATE INDEX IF NOT EXISTS idx_rbac_grants_workspace_resource
  ON rbac_grants(workspace_id, resource_type, resource_id);
