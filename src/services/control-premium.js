import { env } from "../config/env.js";
import { pool } from "../database/database.js";

const PERMANENT_PREMIUM_GUILD_IDS = [
  "1557156491130175500",
  "1580645905869054167",
  "1575161563474694184",
  env.nexusOfficialGuildId
].filter((id) => /^\d{17,20}$/.test(id));

const VALID_STATUSES = new Set([
  "trial",
  "premium_monthly",
  "premium_yearly",
  "premium_permanent"
]);

let syncInProgress = false;

function normalizeEntitlements(items) {
  const now = Date.now();
  const byGuild = new Map();

  for (const item of items) {
    if (
      !item ||
      typeof item.guildId !== "string" ||
      !/^\d{17,20}$/.test(item.guildId) ||
      !VALID_STATUSES.has(item.status)
    ) continue;

    const expiresAt = item.expiresAt ? new Date(item.expiresAt) : null;
    if (item.status !== "premium_permanent") {
      if (!expiresAt || Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= now) continue;
    }

    const current = byGuild.get(item.guildId);
    if (!current || item.status === "premium_permanent" || new Date(item.updatedAt || 0) > new Date(current.updatedAt || 0)) {
      byGuild.set(item.guildId, {
        guildId: item.guildId,
        status: item.status,
        expiresAt: expiresAt?.toISOString() ?? null,
        trialUsed: item.trialUsed === true,
        updatedAt: item.updatedAt || null
      });
    }
  }

  return [...byGuild.values()];
}

export async function syncPremiumEntitlements() {
  if (!env.controlPremiumEntitlementsUrl || !env.botStatsSecret) {
    return { skipped: true, reason: "integration_not_configured" };
  }
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };

  syncInProgress = true;
  let db;
  try {
    const response = await fetch(env.controlPremiumEntitlementsUrl, {
      headers: {
        Authorization: `Bearer ${env.botStatsSecret}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}.`);

    const payload = await response.json();
    if (!payload || !Array.isArray(payload.entitlements)) {
      throw new Error("La respuesta de Premium de NEXUS CONTROL no es válida.");
    }

    const entitlements = normalizeEntitlements(payload.entitlements);
    const permanentIds = [...new Set([
      ...entitlements.filter((item) => item.status === "premium_permanent").map((item) => item.guildId),
      ...PERMANENT_PREMIUM_GUILD_IDS
    ])];

    db = await pool.connect();
    await db.query("BEGIN");

    const previous = await db.query("SELECT guild_id FROM control_premium_entitlements");
    const previousIds = previous.rows.map((row) => row.guild_id);

    await db.query("DELETE FROM control_premium_entitlements");

    for (const item of entitlements) {
      await db.query(
        `
          INSERT INTO control_premium_entitlements
            (guild_id, status, expires_at, trial_used, updated_at)
          SELECT id, $2, $3, $4, NOW()
          FROM guilds
          WHERE id = $1
          ON CONFLICT (guild_id)
          DO UPDATE SET
            status = EXCLUDED.status,
            expires_at = EXCLUDED.expires_at,
            trial_used = EXCLUDED.trial_used,
            updated_at = NOW()
        `,
        [item.guildId, item.status, item.expiresAt, item.trialUsed]
      );
    }

    const retainedIds = [...new Set([...entitlements.map((item) => item.guildId), ...permanentIds])];
    if (previousIds.length > 0) {
      await db.query(
        `
          UPDATE guild_settings
          SET premium_status = 'free', updated_at = NOW()
          WHERE guild_id = ANY($1::VARCHAR[])
            AND NOT (guild_id = ANY($2::VARCHAR[]))
            AND premium_status <> 'free'
        `,
        [previousIds, retainedIds]
      );
    }

    for (const item of entitlements) {
      await db.query(
        `
          UPDATE guild_settings
          SET premium_status = $2, updated_at = NOW()
          WHERE guild_id = $1
        `,
        [item.guildId, item.status]
      );
    }

    if (permanentIds.length > 0) {
      await db.query(
        `
          UPDATE guild_settings
          SET premium_status = 'premium_permanent', updated_at = NOW()
          WHERE guild_id = ANY($1::VARCHAR[])
        `,
        [permanentIds]
      );
    }

    await db.query("COMMIT");
    console.log(`[PREMIUM] Sincronización completada: ${entitlements.length} entitlements activos de NEXUS CONTROL y ${permanentIds.length} servidores con Premium permanente (${permanentIds.join(", ")}).`);
    return { success: true, count: entitlements.length, permanentCount: permanentIds.length };
  } catch (error) {
    if (db) await db.query("ROLLBACK").catch(() => {});
    console.error("[PREMIUM] No se pudieron sincronizar los permisos:", error);
    return { success: false, error };
  } finally {
    db?.release();
    syncInProgress = false;
  }
}
