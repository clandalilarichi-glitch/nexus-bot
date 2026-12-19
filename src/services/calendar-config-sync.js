import { env } from "../config/env.js";
import { pool } from "../database/database.js";

let busy = false;

function getUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/calendar-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

export async function syncCalendarConfigurations(client) {
  const url = getUrl();
  if (!url || busy) return { skipped: true };
  busy = true;
  try {
    const response = await fetch(url, {
      headers: { Authorization: "Bearer " + env.botStatsSecret },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error("NEXUS CONTROL respondió HTTP " + response.status);
    const data = await response.json();
    if (!Array.isArray(data?.configs)) throw new Error("Configuraciones de Calendario no válidas.");
    let applied = 0;
    for (const item of data.configs) {
      if (!/^\d{17,20}$/.test(item?.guildId || "") || !item.config || !item.updatedAt) continue;
      if (client && !client.guilds.cache.has(item.guildId)) continue;
      const config = item.config;
      const roles = Array.isArray(config.staff_role_ids)
        ? config.staff_role_ids.filter(id => /^\d{17,20}$/.test(id))
        : [];
      await pool.query(`
        INSERT INTO calendar_settings
          (guild_id,enabled,announcement_channel_id,staff_role_ids,premium_options,control_updated_at,updated_at)
        VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,NOW())
        ON CONFLICT(guild_id) DO UPDATE SET
          enabled=EXCLUDED.enabled,
          announcement_channel_id=EXCLUDED.announcement_channel_id,
          staff_role_ids=EXCLUDED.staff_role_ids,
          premium_options=EXCLUDED.premium_options,
          control_updated_at=EXCLUDED.control_updated_at,
          updated_at=NOW()
        WHERE calendar_settings.control_updated_at IS NULL
          OR calendar_settings.control_updated_at < EXCLUDED.control_updated_at
      `, [
        item.guildId,
        config.enabled === true,
        config.announcement_channel_id || null,
        JSON.stringify(roles),
        JSON.stringify(config.premium_options || {}),
        item.updatedAt
      ]);
      applied++;
    }
    if (applied) console.log("[CALENDARIO] Configuraciones sincronizadas: " + applied + " servidor(es).");
    return { success: true, applied };
  } catch (error) {
    console.error("[CALENDARIO] Error sincronizando NEXUS CONTROL:", error);
    return { success: false };
  } finally {
    busy = false;
  }
}
