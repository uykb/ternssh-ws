-- Phase 1: Security foundation (host keys, audit logs, credential dedup HMAC) & AI profiles

CREATE TABLE IF NOT EXISTS server_host_keys (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  server_id          TEXT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  host               TEXT NOT NULL,
  port               INTEGER NOT NULL,
  key_type           TEXT NOT NULL,
  fingerprint_sha256 TEXT NOT NULL,
  public_key_b64     TEXT NOT NULL,
  trust_source       TEXT NOT NULL DEFAULT 'tofu',
  created_at         TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at         TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(server_id, key_type)
);

CREATE INDEX IF NOT EXISTS idx_server_host_keys_server_id
  ON server_host_keys(server_id);

CREATE INDEX IF NOT EXISTS idx_server_host_keys_user_id
  ON server_host_keys(user_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id    TEXT,
  actor_type    TEXT NOT NULL DEFAULT 'human',
  actor_id      TEXT,
  action        TEXT NOT NULL,
  target_type   TEXT,
  target_id     TEXT,
  risk_level    TEXT NOT NULL DEFAULT 'low',
  result        TEXT NOT NULL,
  metadata_json TEXT,
  ip            TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created
  ON audit_logs(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_ai_profiles (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  provider     TEXT NOT NULL DEFAULT 'openai_compatible',
  api_base_url TEXT NOT NULL,
  api_key      TEXT NOT NULL,
  model        TEXT NOT NULL,
  is_default   INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_user_ai_profiles_user_id
  ON user_ai_profiles(user_id);

ALTER TABLE saved_passwords ADD COLUMN value_hmac TEXT;
ALTER TABLE saved_private_keys ADD COLUMN value_hmac TEXT;

CREATE INDEX IF NOT EXISTS idx_saved_passwords_user_hmac
  ON saved_passwords(user_id, value_hmac);

CREATE INDEX IF NOT EXISTS idx_saved_private_keys_user_hmac
  ON saved_private_keys(user_id, value_hmac);
