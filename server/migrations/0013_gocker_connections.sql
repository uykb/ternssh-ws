-- Phase C: Optional per-server Gocker companion daemon connections.
-- Note: Do NOT modify applied migrations 0001-0011.

CREATE TABLE IF NOT EXISTS gocker_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  server_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0,
  mode TEXT NOT NULL DEFAULT 'cli',
  endpoint_url TEXT NOT NULL DEFAULT 'http://127.0.0.1:8080',
  api_token_enc TEXT,
  network_profile_id TEXT,
  last_seen_version TEXT,
  last_checked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(user_id, server_id)
);

CREATE INDEX IF NOT EXISTS idx_gocker_connections_user
  ON gocker_connections(user_id);
