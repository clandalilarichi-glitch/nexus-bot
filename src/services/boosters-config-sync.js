import { env } from "../config/env.js";
import { pool } from "../database/database.js";

let syncInProgress = false;

function getBoostersConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/boosters-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

function validId(value) { return value == null || /^\d{17,20}$/.test(value); }
function validateConfig(c) {
  return c && typeof c.enabled === "boolean" &&
    validId(c.announcement_channel_id) && validId(c.benefits_channel_id) && validId(c.booster_role_id) &&
    typeof c.boost_start_message === "string" && c.boost_start_message.length <= 1000 &&
    typeof c.boost_end_message === "string" && c.boost_end_message.length <= 1000 &&
    typeof c.premium_rewards_enabled === "boolean" &&
    Number.isInteger(c.reward_coins) && c.reward_coins >= 0 && c.reward_coins <= 1000000 &&
    Number.isInteger(c.reward_xp) && c.reward_xp >= 0 && c.reward_xp <= 1000000 &&
    (c.reward_coins > 0 || c.reward_xp > 0 || !c.premium_rewards_enabled);
}

export async function syncBoostersConfigurations() {
  const url = getBoostersConfigUrl();
  if (!url) return { skipped: true, reason: "integration_not_configured" };
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };
  syncInProgress = true;
  try {
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${env.botStatsSecret}` },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}.`);
    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió configuraciones Boosters no válidas.");
    let applied = 0, skipped = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.updatedAt || !validateConfig(entry.config)) { skipped++; continue; }
      const c = entry.config;
      const result = await pool.query(
        `INSERT INTO booster_settings
          (guild_id,enabled,announcement_channel_id,benefits_channel_id,booster_role_id,boost_start_message,boost_end_message,
           premium_rewards_enabled,reward_coins,reward_xp,control_updated_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz,NOW())
         ON CONFLICT (guild_id) DO UPDATE SET
          enabled=EXCLUDED.enabled,announcement_channel_id=EXCLUDED.announcement_channel_id,
          benefits_channel_id=EXCLUDED.benefits_channel_id,booster_role_id=EXCLUDED.booster_role_id,boost_start_message=EXCLUDED.boost_start_message,
          boost_end_message=EXCLUDED.boost_end_message,premium_rewards_enabled=EXCLUDED.premium_rewards_enabled,
          reward_coins=EXCLUDED.reward_coins,reward_xp=EXCLUDED.reward_xp,
          control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW()
         WHERE booster_settings.control_updated_at IS NULL
            OR booster_settings.control_updated_at < EXCLUDED.control_updated_at
         RETURNING guild_id`,
        [entry.guildId,c.enabled,c.announcement_channel_id||null,c.benefits_channel_id||null,c.booster_role_id||null,
          c.boost_start_message,c.boost_end_message,c.premium_rewards_enabled,c.reward_coins,c.reward_xp,entry.updatedAt]
      );
      if (result.rowCount) applied++; else skipped++;
    }
    if (applied) console.log(`[BOOSTERS] Configuraciones sincronizadas: ${applied} servidor(es).`);
    return { success: true, applied, skipped };
  } catch (error) {
    console.error("[BOOSTERS] No se pudieron sincronizar los ajustes:", error);
    return { success: false, error };
  } finally { syncInProgress = false; }
}
