import { decryptSecret, encryptSecret } from "../lib/crypto-envelope";
import { newId } from "../lib/id";
import {
  mergePrivateKeyCredential,
  validatePrivateKeyCredential,
} from "../lib/private-key-credential";
import {
  isNetworkMode,
  type NetworkMode,
} from "../ssh/transports/types";
import type { GroupRecord, ServerPublic, ServerRecord, TreeNode } from "../types";
import { getNetworkProfile } from "./network-profiles";

export type ServerRecordWithNetwork = ServerRecord & {
  network_mode?: NetworkMode;
  network_profile_id?: string | null;
  jump_server_id?: string | null;
  tailscale_ssh?: number;
};

export type ServerPublicWithNetwork = ServerPublic & {
  network_mode: NetworkMode;
  network_profile_id: string | null;
  jump_server_id: string | null;
  tailscale_ssh: boolean;
};

function toPublic(server: ServerRecordWithNetwork): ServerPublicWithNetwork {
  const networkMode: NetworkMode = isNetworkMode(server.network_mode)
    ? server.network_mode
    : "direct";
  return {
    id: server.id,
    name: server.name,
    host: server.host,
    port: server.port,
    username: server.username,
    auth_type: server.auth_type,
    group_id: server.group_id,
    sort_order: server.sort_order,
    network_mode: networkMode,
    network_profile_id: server.network_profile_id ?? null,
    jump_server_id: server.jump_server_id ?? null,
    tailscale_ssh: Boolean(server.tailscale_ssh),
    created_at: server.created_at,
    updated_at: server.updated_at,
  };
}

async function validateNetworkSettings(
  db: D1Database,
  userId: string,
  networkMode: NetworkMode,
  networkProfileId: string | null,
): Promise<{ networkMode: NetworkMode; networkProfileId: string | null }> {
  if (!isNetworkMode(networkMode)) {
    throw new Error("invalid network_mode");
  }

  if (networkMode === "direct") {
    return { networkMode: "direct", networkProfileId: null };
  }

  if (!networkProfileId) {
    throw new Error(
      "network_profile_id is required when network_mode is not direct",
    );
  }

  const profile = await getNetworkProfile(db, userId, networkProfileId);
  if (!profile) {
    throw new Error("network profile not found");
  }
  if (profile.type !== networkMode) {
    throw new Error(
      `network profile type mismatch: expected ${networkMode}, got ${profile.type}`,
    );
  }

  return { networkMode, networkProfileId };
}

async function validateJumpServerChain(
  db: D1Database,
  userId: string,
  serverId: string | null,
  jumpServerId: string | null,
): Promise<void> {
  if (!jumpServerId) return;
  if (serverId && jumpServerId === serverId) {
    throw new Error("cannot set server as its own jump host");
  }

  const { results } = await db
    .prepare("SELECT id, jump_server_id FROM servers WHERE user_id = ?")
    .bind(userId)
    .all<{ id: string; jump_server_id: string | null }>();

  const graph = new Map<string, string | null>();
  for (const row of results ?? []) {
    graph.set(row.id, row.jump_server_id ?? null);
  }

  if (!graph.has(jumpServerId)) {
    throw new Error("jump server not found");
  }

  if (serverId) {
    graph.set(serverId, jumpServerId);
  }

  const checkChainFrom = (startId: string | null, firstHop: string | null) => {
    const visited = new Set<string>();
    if (startId) visited.add(startId);
    let current = firstHop;
    let hops = 0;

    while (current) {
      if (visited.has(current)) {
        throw new Error("jump server cycle detected");
      }
      hops++;
      if (hops > 2) {
        throw new Error("jump server chain cannot exceed 2 hops");
      }
      visited.add(current);
      current = graph.get(current) ?? null;
    }
  };

  checkChainFrom(serverId, jumpServerId);

  if (serverId) {
    for (const [nodeId, nextHop] of graph.entries()) {
      if (nextHop) {
        checkChainFrom(nodeId, nextHop);
      }
    }
  }
}

export async function listGroups(
  db: D1Database,
  userId: string,
): Promise<GroupRecord[]> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id, name, parent_id, sort_order, created_at, updated_at
       FROM server_groups WHERE user_id = ? ORDER BY sort_order ASC, created_at ASC`,
    )
    .bind(userId)
    .all<GroupRecord>();

  return results ?? [];
}

export async function getGroup(
  db: D1Database,
  userId: string,
  groupId: string,
): Promise<GroupRecord | null> {
  return db
    .prepare(
      `SELECT id, user_id, name, parent_id, sort_order, created_at, updated_at
       FROM server_groups WHERE id = ? AND user_id = ?`,
    )
    .bind(groupId, userId)
    .first<GroupRecord>();
}

export async function listServersRaw(
  db: D1Database,
  userId: string,
): Promise<ServerRecordWithNetwork[]> {
  const { results } = await db
    .prepare(
      `SELECT id, user_id, name, host, port, username, auth_type, credential_ref,
              group_id, sort_order, network_mode, network_profile_id,
              jump_server_id, tailscale_ssh, created_at, updated_at
       FROM servers WHERE user_id = ? ORDER BY sort_order ASC, created_at ASC`,
    )
    .bind(userId)
    .all<ServerRecordWithNetwork>();

  return results ?? [];
}

export async function listServers(
  db: D1Database,
  userId: string,
): Promise<ServerPublicWithNetwork[]> {
  const servers = await listServersRaw(db, userId);
  return servers.map(toPublic);
}

export function buildServerTree(
  groups: GroupRecord[],
  servers: ServerRecordWithNetwork[],
): TreeNode[] {
  function buildLevel(parentId: string | null): TreeNode[] {
    const groupNodes: TreeNode[] = groups
      .filter((group) => group.parent_id === parentId)
      .map((group) => ({
        type: "group" as const,
        id: group.id,
        name: group.name,
        parent_id: group.parent_id,
        sort_order: group.sort_order,
        children: buildLevel(group.id),
      }));

    const serverNodes: TreeNode[] = servers
      .filter((server) => server.group_id === parentId)
      .map((server) => ({
        type: "server" as const,
        ...toPublic(server),
      }));

    return [...groupNodes, ...serverNodes].sort(
      (a, b) => a.sort_order - b.sort_order,
    );
  }

  return buildLevel(null);
}

export async function getServerTree(
  db: D1Database,
  userId: string,
): Promise<TreeNode[]> {
  const [groups, servers] = await Promise.all([
    listGroups(db, userId),
    listServersRaw(db, userId),
  ]);
  return buildServerTree(groups, servers);
}

export async function getServer(
  db: D1Database,
  userId: string,
  serverId: string,
): Promise<ServerRecordWithNetwork | null> {
  return db
    .prepare(
      `SELECT id, user_id, name, host, port, username, auth_type, credential_ref,
              group_id, sort_order, network_mode, network_profile_id,
              jump_server_id, tailscale_ssh, created_at, updated_at
       FROM servers WHERE id = ? AND user_id = ?`,
    )
    .bind(serverId, userId)
    .first<ServerRecordWithNetwork>();
}

async function nextSortOrder(
  db: D1Database,
  userId: string,
  parentId: string | null,
  groupId: string | null,
): Promise<number> {
  const groupMax = await db
    .prepare(
      `SELECT COALESCE(MAX(sort_order), -1) as max_order
       FROM server_groups WHERE user_id = ? AND parent_id IS ?`,
    )
    .bind(userId, parentId)
    .first<{ max_order: number }>();

  const serverMax = await db
    .prepare(
      `SELECT COALESCE(MAX(sort_order), -1) as max_order
       FROM servers WHERE user_id = ? AND group_id IS ?`,
    )
    .bind(userId, groupId)
    .first<{ max_order: number }>();

  return Math.max(groupMax?.max_order ?? -1, serverMax?.max_order ?? -1) + 1;
}

export async function createGroup(
  db: D1Database,
  userId: string,
  input: { name: string; parent_id?: string | null },
): Promise<GroupRecord> {
  const parentId = input.parent_id ?? null;
  if (parentId) {
    const parent = await getGroup(db, userId, parentId);
    if (!parent) throw new Error("parent group not found");
  }

  const id = newId();
  const sortOrder = await nextSortOrder(db, userId, parentId, parentId);

  await db
    .prepare(
      `INSERT INTO server_groups (id, user_id, name, parent_id, sort_order)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(id, userId, input.name, parentId, sortOrder)
    .run();

  const group = await getGroup(db, userId, id);
  if (!group) throw new Error("Failed to create group");
  return group;
}

export async function updateGroup(
  db: D1Database,
  userId: string,
  groupId: string,
  input: { name?: string; parent_id?: string | null },
): Promise<GroupRecord | null> {
  const existing = await getGroup(db, userId, groupId);
  if (!existing) return null;

  const parentId =
    input.parent_id !== undefined ? input.parent_id : existing.parent_id;

  if (parentId) {
    if (parentId === groupId) throw new Error("cannot move group into itself");
    const parent = await getGroup(db, userId, parentId);
    if (!parent) throw new Error("parent group not found");
    if (await isDescendant(db, userId, groupId, parentId)) {
      throw new Error("cannot move group into its descendant");
    }
  }

  await db
    .prepare(
      `UPDATE server_groups SET
        name = ?,
        parent_id = ?,
        updated_at = datetime('now')
       WHERE id = ? AND user_id = ?`,
    )
    .bind(input.name ?? existing.name, parentId, groupId, userId)
    .run();

  return getGroup(db, userId, groupId);
}

export async function deleteGroup(
  db: D1Database,
  userId: string,
  groupId: string,
): Promise<boolean> {
  const existing = await getGroup(db, userId, groupId);
  if (!existing) return false;

  await db
    .prepare("DELETE FROM server_groups WHERE id = ? AND user_id = ?")
    .bind(groupId, userId)
    .run();

  return true;
}

async function isDescendant(
  db: D1Database,
  userId: string,
  ancestorId: string,
  candidateId: string,
): Promise<boolean> {
  let current = await getGroup(db, userId, candidateId);
  while (current?.parent_id) {
    if (current.parent_id === ancestorId) return true;
    current = await getGroup(db, userId, current.parent_id);
  }
  return false;
}

export async function createServer(
  db: D1Database,
  userId: string,
  input: {
    name: string;
    host: string;
    port: number;
    username: string;
    auth_type: "password" | "private_key";
    credential: string;
    group_id?: string | null;
    network_mode?: NetworkMode;
    network_profile_id?: string | null;
    jump_server_id?: string | null;
    tailscale_ssh?: boolean;
  },
  env?: Env,
): Promise<ServerPublicWithNetwork> {
  const groupId = input.group_id ?? null;
  if (groupId) {
    const group = await getGroup(db, userId, groupId);
    if (!group) throw new Error("group not found");
  }

  const tailscaleSsh = Boolean(input.tailscale_ssh);
  const authType: "password" | "private_key" = tailscaleSsh
    ? "password"
    : input.auth_type;

  const { networkMode, networkProfileId } = await validateNetworkSettings(
    db,
    userId,
    input.network_mode ?? "direct",
    input.network_profile_id ?? null,
  );
  const jumpServerId = input.jump_server_id?.trim() || null;
  await validateJumpServerChain(db, userId, null, jumpServerId);

  const credential = tailscaleSsh
    ? (input.credential?.trim() ?? "")
    : authType === "private_key"
      ? validatePrivateKeyCredential(input.credential)
      : input.credential.trim();
  const serverId = newId();
  const credentialId = newId();
  const storedCredential = env
    ? await encryptSecret(env, credential, {
        table: "credentials",
        userId,
        recordId: credentialId,
      })
    : credential;
  const sortOrder = await nextSortOrder(db, userId, groupId, groupId);

  await db.batch([
    db
      .prepare(
        "INSERT INTO credentials (id, user_id, value) VALUES (?, ?, ?)",
      )
      .bind(credentialId, userId, storedCredential),
    db
      .prepare(
        `INSERT INTO servers (
           id, user_id, name, host, port, username, auth_type, credential_ref,
           group_id, sort_order, network_mode, network_profile_id,
           jump_server_id, tailscale_ssh
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        serverId,
        userId,
        input.name,
        input.host,
        input.port,
        input.username,
        authType,
        credentialId,
        groupId,
        sortOrder,
        networkMode,
        networkProfileId,
        jumpServerId,
        tailscaleSsh ? 1 : 0,
      ),
  ]);

  const server = await getServer(db, userId, serverId);
  if (!server) throw new Error("Failed to create server");
  return toPublic(server);
}

export async function updateServer(
  db: D1Database,
  userId: string,
  serverId: string,
  input: {
    name?: string;
    host?: string;
    port?: number;
    username?: string;
    auth_type?: "password" | "private_key";
    credential?: string;
    passphrase?: string;
    group_id?: string | null;
    network_mode?: NetworkMode;
    network_profile_id?: string | null;
    jump_server_id?: string | null;
    tailscale_ssh?: boolean;
  },
  env?: Env,
): Promise<ServerPublicWithNetwork | null> {
  const existing = await getServer(db, userId, serverId);
  if (!existing) return null;

  if (input.group_id) {
    const group = await getGroup(db, userId, input.group_id);
    if (!group) throw new Error("group not found");
  }

  const nextTailscaleSsh =
    input.tailscale_ssh !== undefined
      ? Boolean(input.tailscale_ssh)
      : Boolean(existing.tailscale_ssh);
  const nextAuthType: "password" | "private_key" = nextTailscaleSsh
    ? "password"
    : (input.auth_type ?? existing.auth_type);

  const rawNetworkMode = input.network_mode ?? existing.network_mode ?? "direct";
  const rawNetworkProfileId =
    input.network_profile_id !== undefined
      ? input.network_profile_id
      : rawNetworkMode === "direct"
        ? null
        : (existing.network_profile_id ?? null);
  const { networkMode, networkProfileId } = await validateNetworkSettings(
    db,
    userId,
    rawNetworkMode,
    rawNetworkProfileId,
  );

  const nextJumpServerId =
    input.jump_server_id !== undefined
      ? input.jump_server_id?.trim() || null
      : (existing.jump_server_id ?? null);
  await validateJumpServerChain(db, userId, serverId, nextJumpServerId);

  const statements: D1PreparedStatement[] = [];

  if (
    input.credential !== undefined ||
    input.passphrase !== undefined
  ) {
    const existingCredential =
      (await getCredentialValue(db, userId, existing.credential_ref, env)) ?? "";
    const merged = mergePrivateKeyCredential(
      existingCredential,
      input.credential,
      input.passphrase,
      nextAuthType,
    );
    if (merged !== undefined) {
      const storedCredential = env
        ? await encryptSecret(env, merged, {
            table: "credentials",
            userId,
            recordId: existing.credential_ref,
          })
        : merged;
      statements.push(
        db
          .prepare("UPDATE credentials SET value = ? WHERE id = ? AND user_id = ?")
          .bind(storedCredential, existing.credential_ref, userId),
      );
    }
  }

  statements.push(
    db
      .prepare(
        `UPDATE servers SET
          name = ?,
          host = ?,
          port = ?,
          username = ?,
          auth_type = ?,
          group_id = ?,
          network_mode = ?,
          network_profile_id = ?,
          jump_server_id = ?,
          tailscale_ssh = ?,
          updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(
        input.name ?? existing.name,
        input.host ?? existing.host,
        input.port ?? existing.port,
        input.username ?? existing.username,
        nextAuthType,
        input.group_id !== undefined ? input.group_id : existing.group_id,
        networkMode,
        networkProfileId,
        nextJumpServerId,
        nextTailscaleSsh ? 1 : 0,
        serverId,
        userId,
      ),
  );

  await db.batch(statements);

  const server = await getServer(db, userId, serverId);
  return server ? toPublic(server) : null;
}

export async function copyServer(
  db: D1Database,
  userId: string,
  sourceId: string,
  input: {
    name: string;
    host: string;
    port: number;
    username: string;
    auth_type: "password" | "private_key";
    group_id?: string | null;
    credential?: string;
    network_mode?: NetworkMode;
    network_profile_id?: string | null;
    jump_server_id?: string | null;
    tailscale_ssh?: boolean;
  },
  env?: Env,
): Promise<ServerPublicWithNetwork> {
  const source = await getServer(db, userId, sourceId);
  if (!source) throw new Error("server not found");

  const tailscaleSsh =
    input.tailscale_ssh !== undefined
      ? Boolean(input.tailscale_ssh)
      : Boolean(source.tailscale_ssh);

  let credential = input.credential?.trim() ?? "";
  if (!credential && !tailscaleSsh) {
    credential =
      (await getCredentialValue(db, userId, source.credential_ref, env)) ?? "";
    if (!credential) throw new Error("source credential not found");
  }

  const groupId =
    input.group_id !== undefined ? input.group_id : source.group_id;
  const networkMode = input.network_mode ?? source.network_mode ?? "direct";
  const networkProfileId =
    input.network_profile_id !== undefined
      ? input.network_profile_id
      : networkMode === "direct"
        ? null
        : (source.network_profile_id ?? null);
  const jumpServerId =
    input.jump_server_id !== undefined
      ? input.jump_server_id
      : (source.jump_server_id ?? null);

  return createServer(
    db,
    userId,
    {
      name: input.name,
      host: input.host,
      port: input.port,
      username: input.username,
      auth_type: tailscaleSsh ? "password" : input.auth_type,
      credential,
      group_id: groupId,
      network_mode: networkMode,
      network_profile_id: networkProfileId,
      jump_server_id: jumpServerId,
      tailscale_ssh: tailscaleSsh,
    },
    env,
  );
}

export async function deleteServer(
  db: D1Database,
  userId: string,
  serverId: string,
): Promise<boolean> {
  const existing = await getServer(db, userId, serverId);
  if (!existing) return false;

  await db.batch([
    db
      .prepare("DELETE FROM servers WHERE id = ? AND user_id = ?")
      .bind(serverId, userId),
    db
      .prepare("DELETE FROM credentials WHERE id = ? AND user_id = ?")
      .bind(existing.credential_ref, userId),
  ]);

  return true;
}

export async function moveTreeItem(
  db: D1Database,
  userId: string,
  input: {
    type: "server" | "group";
    id: string;
    parentId: string | null;
    index: number;
  },
): Promise<void> {
  let previousParentId: string | null;

  if (input.type === "group") {
    const group = await getGroup(db, userId, input.id);
    if (!group) throw new Error("group not found");
    previousParentId = group.parent_id;

    if (input.parentId) {
      if (input.parentId === input.id) {
        throw new Error("cannot move group into itself");
      }
      const parent = await getGroup(db, userId, input.parentId);
      if (!parent) throw new Error("parent group not found");
      if (await isDescendant(db, userId, input.id, input.parentId)) {
        throw new Error("cannot move group into its descendant");
      }
    }

    await db
      .prepare(
        `UPDATE server_groups SET parent_id = ?, updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(input.parentId, input.id, userId)
      .run();
  } else {
    const server = await getServer(db, userId, input.id);
    if (!server) throw new Error("server not found");
    previousParentId = server.group_id;

    if (input.parentId) {
      const group = await getGroup(db, userId, input.parentId);
      if (!group) throw new Error("group not found");
    }

    await db
      .prepare(
        `UPDATE servers SET group_id = ?, updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`,
      )
      .bind(input.parentId, input.id, userId)
      .run();
  }

  await reorderSiblings(
    db,
    userId,
    input.parentId,
    input.type,
    input.id,
    input.index,
    previousParentId === input.parentId,
  );
}

async function reorderSiblings(
  db: D1Database,
  userId: string,
  parentId: string | null,
  movedType: "server" | "group",
  movedId: string,
  targetIndex: number,
  sameParent: boolean,
): Promise<void> {
  const groups = await db
    .prepare(
      `SELECT id, sort_order FROM server_groups
       WHERE user_id = ? AND parent_id IS ?
       ORDER BY sort_order ASC, created_at ASC`,
    )
    .bind(userId, parentId)
    .all<{ id: string; sort_order: number }>();

  const servers = await db
    .prepare(
      `SELECT id, sort_order FROM servers
       WHERE user_id = ? AND group_id IS ?
       ORDER BY sort_order ASC, created_at ASC`,
    )
    .bind(userId, parentId)
    .all<{ id: string; sort_order: number }>();

  type Entry = { type: "server" | "group"; id: string; sort_order: number };
  const siblings: Entry[] = [
    ...(groups.results ?? []).map((group) => ({
      type: "group" as const,
      id: group.id,
      sort_order: group.sort_order,
    })),
    ...(servers.results ?? []).map((server) => ({
      type: "server" as const,
      id: server.id,
      sort_order: server.sort_order,
    })),
  ].sort((a, b) => a.sort_order - b.sort_order);

  const currentIndex = siblings.findIndex(
    (entry) => entry.type === movedType && entry.id === movedId,
  );
  const withoutMoved = siblings.filter(
    (entry) => !(entry.type === movedType && entry.id === movedId),
  );

  let insertIndex = targetIndex;
  if (sameParent && currentIndex !== -1 && currentIndex < insertIndex) {
    insertIndex -= 1;
  }

  const clampedIndex = clamp(insertIndex, 0, withoutMoved.length);
  withoutMoved.splice(clampedIndex, 0, {
    type: movedType,
    id: movedId,
    sort_order: clampedIndex,
  });

  const statements: D1PreparedStatement[] = withoutMoved.map((entry, index) => {
    if (entry.type === "group") {
      return db
        .prepare(
          "UPDATE server_groups SET sort_order = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?",
        )
        .bind(index, entry.id, userId);
    }
    return db
      .prepare(
        "UPDATE servers SET sort_order = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?",
      )
      .bind(index, entry.id, userId);
  });

  if (statements.length > 0) {
    await db.batch(statements);
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export async function getCredentialValue(
  db: D1Database,
  userId: string,
  credentialRef: string,
  env?: Env,
): Promise<string | null> {
  const row = await db
    .prepare("SELECT value FROM credentials WHERE id = ? AND user_id = ?")
    .bind(credentialRef, userId)
    .first<{ value: string }>();

  if (!row) return null;
  if (!env) return row.value;

  return decryptSecret(env, row.value, {
    table: "credentials",
    userId,
    recordId: credentialRef,
  });
}
