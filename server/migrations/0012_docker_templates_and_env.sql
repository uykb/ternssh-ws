-- Phase B: Docker Compose templates and fail-closed encrypted .env secret sets.
-- Note: Do NOT modify applied migrations 0001-0011.

CREATE TABLE IF NOT EXISTS compose_templates (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'app',
  description TEXT NOT NULL DEFAULT '',
  compose_yaml TEXT NOT NULL,
  default_env_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_compose_templates_user
  ON compose_templates(user_id);

CREATE TABLE IF NOT EXISTS env_secret_sets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  server_id TEXT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  encrypted_payload TEXT NOT NULL,
  keys_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_env_secret_sets_user_server
  ON env_secret_sets(user_id, server_id);
