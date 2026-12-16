import { env } from "../config/env.js";
import { pool } from "../database/database.js";

const PERMANENT_PREMIUM_GUILD_IDS = [
  "1557156491130175500",
  "1580645905869054167",
  "1575161563474694184"
];

let syncInProgress = false;

export async function syncPremiumEntitlements() {
  if (!env.controlPremiumEntitlementsUrl || !env.botStatsSecret) {
    return { skipped: true, reason: "integration_not_configured" };
  }
  if (syncInProgress) {
    return { skipped: true, reason: "sync_in_progress" };
  }

  syncInProgress = true;
  const db = await pool.connect();
  try {
    const response = await fetch(env.controlPremiumEntitlementsUrl, {
      headers: {
        Authorization: `Bearer ${env.botStatsSecret}`,
        Accept: "application/json"
      },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) {
      throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}.`);
    }

    const payload = await response.json();
    if (!payload || !Array.isArray(payload.entitlements)) {
      throw new Error("La respuesta de Premium de NEXUS CONTROL no es válida.");
    }

    const guildIds = [...new Set(payload.entitlements
      .filter((item) =>
        item &&
        typeof item.guildId === "string" &&
        /^\d{17,20}$/.test(item.guildId) &&
        item.status === "premium_permanent"
      )
      .map((item) => item.guildId))];

    await db.query("BEGIN");

    const previous = await db.query(
      "SELECT guild_id FROM control_premium_entitlements"
    );
    const previousIds = previous.rows.map((row) => row.guild_id);

    await db.query("DELETE FROM control_premium_entitlements");

    for (const guildId of guildIds) {
      await db.query(
        `
          INSERT INTO control_premium_entitlements (guild_id, status, updated_at)
          SELECT id, 'premium_permanent', NOW()
          FROM guilds
          WHERE id = $1
          ON CONFLICT (guild_id)
          DO UPDATE SET status = EXCLUDED.status, updated_at = NOW()
        `,
        [guildId]
      );
    }

    const retainedIds = [...new Set([...guildIds, ...PERMANENT_PREMIUM_GUILD_IDS])];
    if (previousIds.length > 0) {
      await db.query(
        `
          UPDATE guild_settings
          SET premium_status = 'free', updated_at = NOW()
          WHERE guild_id = ANY($1::VARCHAR[])
            AND NOT (guild_id = ANY($2::VARCHAR[]))
            AND premium_status = 'premium_permanent'
        `,
        [previousIds, retainedIds]
      );
    }

    if (retainedIds.length > 0) {
      await db.query(
        `
          UPDATE guild_settings
          SET premium_status = 'premium_permanent', updated_at = NOW()
          WHERE guild_id = ANY($1::VARCHAR[])
        `,
        [retainedIds]
      );
    }

    await db.query("COMMIT");
    console.log(`[PREMIUM] Entitlements sincronizados desde NEXUS CONTROL: ${guildIds.length} servidores.`);
    return { success: true, count: guildIds.length };
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    console.error("[PREMIUM] No se pudieron sincronizar los permisos:", error);
    return { success: false, error };
  } finally {
    db.release();
    syncInProgress = false;
  }
}
