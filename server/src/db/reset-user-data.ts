import { resetDefaultDashboard, type DashboardWithWidgets } from "./dashboards";
import { deleteUserAiSettings } from "./user-ai-settings";
import { resetUserSiteName } from "./users";

async function tableExists(db: D1Database, name: string): Promise<boolean> {
  const row = await db
    .prepare(
      "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
    )
    .bind(name)
    .first<{ ok: number }>();
  return row != null;
}

export async function resetUserData(
  db: D1Database,
  userId: string,
): Promise<DashboardWithWidgets> {
  await db.prepare("DELETE FROM sessions WHERE user_id = ?").bind(userId).run();

  const hasNetworkProfiles = await tableExists(db, "network_profiles");
  if (hasNetworkProfiles) {
    await db
      .prepare("UPDATE servers SET jump_server_id = NULL, network_profile_id = NULL WHERE user_id = ?")
      .bind(userId)
      .run();
  }

  await db.prepare("DELETE FROM servers WHERE user_id = ?").bind(userId).run();

  if (hasNetworkProfiles) {
    await db
      .prepare("DELETE FROM network_profiles WHERE user_id = ?")
      .bind(userId)
      .run();
  }

  await db
    .prepare("UPDATE server_groups SET parent_id = NULL WHERE user_id = ?")
    .bind(userId)
    .run();
  await db
    .prepare("DELETE FROM server_groups WHERE user_id = ?")
    .bind(userId)
    .run();
  await db
    .prepare("DELETE FROM credentials WHERE user_id = ?")
    .bind(userId)
    .run();

  if (await tableExists(db, "saved_passwords")) {
    await db
      .prepare("DELETE FROM saved_passwords WHERE user_id = ?")
      .bind(userId)
      .run();
  }

  if (await tableExists(db, "saved_private_keys")) {
    await db
      .prepare("DELETE FROM saved_private_keys WHERE user_id = ?")
      .bind(userId)
      .run();
  }

  if (await tableExists(db, "server_host_keys")) {
    await db
      .prepare("DELETE FROM server_host_keys WHERE user_id = ?")
      .bind(userId)
      .run();
  }

  if (await tableExists(db, "audit_logs")) {
    await db
      .prepare("DELETE FROM audit_logs WHERE user_id = ?")
      .bind(userId)
      .run();
  }

  if (await tableExists(db, "user_ai_profiles")) {
    await db
      .prepare("DELETE FROM user_ai_profiles WHERE user_id = ?")
      .bind(userId)
      .run();
  }

  if (await tableExists(db, "user_ai_settings")) {
    await deleteUserAiSettings(db, userId);
  }

  await resetUserSiteName(db, userId);
  return resetDefaultDashboard(db, userId);
}
