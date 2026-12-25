import {
  decryptSecret,
  encryptSecret,
  maskSecretPreview,
} from "../lib/crypto-envelope";
import { newId } from "../lib/id";
import { isValidServerHost } from "../lib/resolve-host";
import { normalizeTunnelFetchUrl } from "../ssh/transports/cf-tunnel-ws";
import {
  isNetworkProfileType,
  type NetworkProfileType,
} from "../ssh/transports/types";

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

export interface NetworkProfileResolved {
  record: NetworkProfileRecord;
  config: Record<string, unknown>;
  secret: string | null;
}

const VALID_BINDING_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function parseConfigJson(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fallback
  }
  return {};
}

export function validateAndNormalizeProfileConfig(
  type: NetworkProfileType,
  rawConfig: unknown,
): Record<string, unknown> {
  if (!rawConfig || typeof rawConfig !== "object" || Array.isArray(rawConfig)) {
    throw new Error("config must be a JSON object");
  }

  const cfg = rawConfig as Record<string, unknown>;

  switch (type) {
    case "cf_tunnel_ws": {
      const tunnelUrl =
        typeof cfg.tunnelUrl === "string" ? cfg.tunnelUrl.trim() : "";
      if (!tunnelUrl) {
        throw new Error("config.tunnelUrl is required");
      }
      normalizeTunnelFetchUrl(tunnelUrl);
      const clientId =
        typeof cfg.clientId === "string" ? cfg.clientId.trim() : "";
      return { tunnelUrl, clientId };
    }

    case "cf_vpc": {
      const bindingName =
        typeof cfg.bindingName === "string" ? cfg.bindingName.trim() : "";
      if (!bindingName) {
        throw new Error("config.bindingName is required");
      }
      if (!VALID_BINDING_NAME_RE.test(bindingName)) {
        throw new Error(
          "config.bindingName must be a valid Worker binding identifier (letters, digits, underscores)",
        );
      }
      return { bindingName };
    }

    case "socks5":
    case "tailscale_gateway": {
      const proxyHost =
        typeof cfg.proxyHost === "string" ? cfg.proxyHost.trim() : "";
      if (!proxyHost || !isValidServerHost(proxyHost)) {
        throw new Error(
          "config.proxyHost must be a valid IP address or domain name",
        );
      }

      const rawPort =
        typeof cfg.proxyPort === "number"
          ? cfg.proxyPort
          : typeof cfg.proxyPort === "string" && cfg.proxyPort.trim()
            ? Number(cfg.proxyPort)
            : NaN;
      if (!Number.isInteger(rawPort) || rawPort < 1 || rawPort > 65535) {
        throw new Error("config.proxyPort must be an integer between 1 and 65535");
      }

      const username =
        typeof cfg.username === "string" ? cfg.username.trim() : "";
      return username
        ? { proxyHost, proxyPort: rawPort, username }
        : { proxyHost, proxyPort: rawPort };
    }
  }
}

async function readSecretPlaintext(
  db: D1Database,
  userId: string,
  secretRef: string,
  env?: Env,
): Promise<string | null> {
  const row = await db
    .prepare("SELECT value FROM credentials WHERE id = ? AND user_id = ?")
    .bind(secretRef, userId)
    .first<{ value: string }>();

  if (!row) return null;
  if (!env) return row.value;

  return decryptSecret(env, row.value, {
    table: "credentials",
    userId,
    recordId: secretRef,
  });
}

async function toPublic(
  db: D1Database,
  record: NetworkProfileRecord,
  env?: Env,
  knownPlainSecret?: string | null,
): Promise<NetworkProfilePublic> {
  const hasSecret = Boolean(record.secret_ref);
  let secretMasked = "";

  if (hasSecret) {
    if (knownPlainSecret !== undefined && knownPlainSecret !== null) {
      secretMasked = maskSecretPreview(knownPlainSecret) || "••••";
    } else if (record.secret_ref) {
      try {
        const plain = await readSecretPlaintext(
          db,
          record.user_id,
          record.secret_ref,
          env,
        );
        secretMasked = plain ? maskSecretPreview(plain) || "••••" : "••••";
      } catch {
        secretMasked = "••••";
      }
    }
  }

  return {
    id: record.id,
    name: record.name,
    type: record.type,
    config: parseConfigJson(record.config_json),
    hasSecret,
    secretMasked,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
}

export async function getNetworkProfile(
  db: D1Database,
  userId: string,
  profileId: string,
): Promise<NetworkProfileRecord | null> {
  return db
    .prepare(
      `SELECT id, user_id, workspace_id, name, type, config_json, secret_ref, created_at, updated_at
       FROM network_profiles
       WHERE id = ? AND user_id = ?`,
    )
    .bind(profileId, userId)
    .first<NetworkProfileRecord>();
}

export async function getNetworkProfileWithSecret(
  db: D1Database,
  userId: string,
  profileId: string,
  env?: Env,
): Promise<NetworkProfileResolved | null> {
  const record = await getNetworkProfile(db, userId, profileId);
  if (!record) return null;

  const secret = record.secret_ref
    ? await readSecretPlaintext(db, userId, record.secret_ref, env)
    : null;

  return {
    record,
    config: parseConfigJson(record.config_json),
    secret,
  };
}

export async function listNetworkProfiles(
  db: D1Database,
  userId: string,
  env?: Env,
): Promise<NetworkProfilePublic[]> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id, workspace_id, name, type, config_json, secret_ref, created_at, updated_at
       FROM network_profiles
       WHERE user_id = ?
       ORDER BY updated_at DESC, created_at DESC`,
    )
    .bind(userId)
    .all<NetworkProfileRecord>();

  const rows = results ?? [];
  return Promise.all(rows.map((row) => toPublic(db, row, env)));
}

export async function createNetworkProfile(
  db: D1Database,
  userId: string,
  input: {
    name: string;
    type: NetworkProfileType;
    config: unknown;
    secret?: string;
    workspaceId?: string;
  },
  env?: Env,
): Promise<NetworkProfilePublic> {
  const name = input.name.trim();
  if (!name) throw new Error("name is required");
  if (!isNetworkProfileType(input.type)) {
    throw new Error("invalid network profile type");
  }

  const normalizedConfig = validateAndNormalizeProfileConfig(
    input.type,
    input.config,
  );
  const profileId = newId();
  const workspaceId = input.workspaceId?.trim() || "default";
  const secretPlain =
    typeof input.secret === "string" && input.secret.length > 0
      ? input.secret
      : null;

  const statements: D1PreparedStatement[] = [];
  let secretRef: string | null = null;

  if (secretPlain !== null) {
    secretRef = newId();
    const storedSecret = env
      ? await encryptSecret(env, secretPlain, {
          table: "credentials",
          userId,
          recordId: secretRef,
        })
      : secretPlain;
    statements.push(
      db
        .prepare("INSERT INTO credentials (id, user_id, value) VALUES (?, ?, ?)")
        .bind(secretRef, userId, storedSecret),
    );
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO network_profiles (
           id, user_id, workspace_id, name, type, config_json, secret_ref
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        profileId,
        userId,
        workspaceId,
        name,
        input.type,
        JSON.stringify(normalizedConfig),
        secretRef,
      ),
  );

  await db.batch(statements);

  const created = await getNetworkProfile(db, userId, profileId);
  if (!created) throw new Error("Failed to create network profile");
  return toPublic(db, created, env, secretPlain);
}

export async function updateNetworkProfile(
  db: D1Database,
  userId: string,
  profileId: string,
  input: {
    name?: string;
    type?: NetworkProfileType;
    config?: unknown;
    secret?: string;
    clearSecret?: boolean;
  },
  env?: Env,
): Promise<NetworkProfilePublic | null> {
  const existing = await getNetworkProfile(db, userId, profileId);
  if (!existing) return null;

  const nextName =
    input.name !== undefined ? input.name.trim() : existing.name;
  if (!nextName) throw new Error("name is required");

  const nextType = input.type ?? existing.type;
  if (!isNetworkProfileType(nextType)) {
    throw new Error("invalid network profile type");
  }

  const nextConfig =
    input.config !== undefined
      ? validateAndNormalizeProfileConfig(nextType, input.config)
      : validateAndNormalizeProfileConfig(
          nextType,
          parseConfigJson(existing.config_json),
        );

  const statements: D1PreparedStatement[] = [];
  let nextSecretRef = existing.secret_ref;
  let knownPlainSecret: string | null | undefined = undefined;

  if (input.clearSecret === true) {
    nextSecretRef = null;
    knownPlainSecret = null;
    if (existing.secret_ref) {
      statements.push(
        db
          .prepare("DELETE FROM credentials WHERE id = ? AND user_id = ?")
          .bind(existing.secret_ref, userId),
      );
    }
  } else if (typeof input.secret === "string" && input.secret.length > 0) {
    knownPlainSecret = input.secret;
    if (existing.secret_ref) {
      const storedSecret = env
        ? await encryptSecret(env, input.secret, {
            table: "credentials",
            userId,
            recordId: existing.secret_ref,
          })
        : input.secret;
      statements.push(
        db
          .prepare(
            "UPDATE credentials SET value = ? WHERE id = ? AND user_id = ?",
          )
          .bind(storedSecret, existing.secret_ref, userId),
      );
    } else {
      const newCredId = newId();
      nextSecretRef = newCredId;
      const storedSecret = env
        ? await encryptSecret(env, input.secret, {
            table: "credentials",
            userId,
            recordId: newCredId,
          })
        : input.secret;
      statements.push(
        db
          .prepare(
            "INSERT INTO credentials (id, user_id, value) VALUES (?, ?, ?)",
          )
          .bind(newCredId, userId, storedSecret),
      );
    }
  }

  statements.push(
    db
      .prepare(
        `UPDATE network_profiles SET
           name = ?,
           type = ?,
           config_json = ?,
           secret_ref = ?,
           updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(
        nextName,
        nextType,
        JSON.stringify(nextConfig),
        nextSecretRef,
        profileId,
        userId,
      ),
  );

  await db.batch(statements);

  const updated = await getNetworkProfile(db, userId, profileId);
  if (!updated) return null;
  return toPublic(db, updated, env, knownPlainSecret);
}

export async function deleteNetworkProfile(
  db: D1Database,
  userId: string,
  profileId: string,
): Promise<boolean> {
  const existing = await getNetworkProfile(db, userId, profileId);
  if (!existing) return false;

  const statements: D1PreparedStatement[] = [
    db
      .prepare("DELETE FROM network_profiles WHERE id = ? AND user_id = ?")
      .bind(profileId, userId),
  ];

  if (existing.secret_ref) {
    statements.push(
      db
        .prepare("DELETE FROM credentials WHERE id = ? AND user_id = ?")
        .bind(existing.secret_ref, userId),
    );
  }

  await db.batch(statements);
  return true;
}
