import { env } from "../config/env.js";
import { pool } from "../database/database.js";

let syncInProgress = false;

function getBumpConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/bump-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

function validateConfig(config) {
  if (typeof config.enabled !== "boolean") return false;
  if (config.bump_channel_id != null && !/^\d{17,20}$/.test(config.bump_channel_id)) return false;
  if (config.disboard_channel_id != null && !/^\d{17,20}$/.test(config.disboard_channel_id)) return false;
  if (typeof config.description !== "string" || config.description.length > 1000) return false;
  if (typeof config.invite_url !== "string" || config.invite_url.length > 2048) return false;
  if (!Number.isInteger(config.cooldown_seconds) || config.cooldown_seconds < 60 || config.cooldown_seconds > 604800) return false;
  if (typeof config.disboard_enabled !== "boolean") return false;
  if (config.premium_rewards_enabled !== undefined && typeof config.premium_rewards_enabled !== "boolean") return false;
  if (config.reward_role_id != null && !/^[0-9]{17,20}$/.test(config.reward_role_id)) return false;
  if (config.reward_every !== undefined && (!Number.isInteger(config.reward_every) || config.reward_every < 2 || config.reward_every > 100)) return false;
  if (config.reward_milestones !== undefined && (!Array.isArray(config.reward_milestones) || config.reward_milestones.length > 20 ||
    config.reward_milestones.some(item => !item || !Number.isInteger(item.threshold) || item.threshold < 1 ||
      !Number.isSafeInteger(item.coins) || item.coins < 0 || !Number.isSafeInteger(item.xp) || item.xp < 0 ||
      typeof item.enabled !== "boolean" || (!item.coins && !item.xp)))) return false;
  return true;
}

export async function syncBumpConfigurations() {
  const url = getBumpConfigUrl();
  if (!url) return { skipped: true, reason: "integration_not_configured" };
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };
  syncInProgress = true;
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${env.botStatsSecret}` },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}: ${(await response.text().catch(() => "")).slice(0,200)}`);
    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió configuraciones Bump no válidas.");
    let applied = 0, skipped = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt || !validateConfig(entry.config)) {
        skipped++;
        continue;
      }
      try {
        const c = {
          premium_rewards_enabled: false,
          reward_role_id: null,
          reward_every: 5,
          reward_milestones: [
            { threshold: 5, coins: 250, xp: 100, enabled: true },
            { threshold: 10, coins: 600, xp: 250, enabled: true },
            { threshold: 25, coins: 1500, xp: 600, enabled: true },
            { threshold: 50, coins: 3500, xp: 1500, enabled: true },
            { threshold: 100, coins: 8000, xp: 3500, enabled: true }
          ],
          ...entry.config
        };
        if (!validateConfig(c)) {
          skipped++;
          continue;
        }
        const result = await pool.query(
          `INSERT INTO bump_settings
            (guild_id, enabled, bump_channel_id, description, invite_url, cooldown_seconds,
             disboard_enabled, disboard_channel_id, premium_rewards_enabled, reward_role_id,
             reward_every, reward_milestones, control_updated_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13::timestamptz,NOW())
           ON CONFLICT (guild_id) DO UPDATE SET
             enabled=EXCLUDED.enabled,
             bump_channel_id=EXCLUDED.bump_channel_id,
             description=EXCLUDED.description,
             invite_url=EXCLUDED.invite_url,
             cooldown_seconds=EXCLUDED.cooldown_seconds,
             disboard_enabled=EXCLUDED.disboard_enabled,
             disboard_channel_id=EXCLUDED.disboard_channel_id,
             premium_rewards_enabled=EXCLUDED.premium_rewards_enabled,
             reward_role_id=EXCLUDED.reward_role_id,
             reward_every=EXCLUDED.reward_every,
             reward_milestones=EXCLUDED.reward_milestones,
             control_updated_at=EXCLUDED.control_updated_at,
             updated_at=NOW()
           WHERE bump_settings.control_updated_at IS NULL
              OR bump_settings.control_updated_at < EXCLUDED.control_updated_at
           RETURNING guild_id`,
          [entry.guildId,c.enabled,c.bump_channel_id || null,c.description,c.invite_url,c.cooldown_seconds,c.disboard_enabled,c.disboard_channel_id || null,c.premium_rewards_enabled,c.reward_role_id || null,c.reward_every,JSON.stringify(c.reward_milestones || []),entry.updatedAt]
        );
        if (result.rowCount) applied++; else skipped++;
      } catch (error) {
        skipped++;
        console.error("[BUMP] Configuración inválida para " + entry.guildId + ":", error);
      }
    }
    if (applied) console.log(`[BUMP] Configuraciones sincronizadas: ${applied} servidor(es).`);
    return { success: true, applied, skipped };
  } catch (error) {
    console.error("[BUMP] No se pudieron sincronizar los ajustes:", error);
    return { success: false, error };
  } finally {
    syncInProgress = false;
  }
}
