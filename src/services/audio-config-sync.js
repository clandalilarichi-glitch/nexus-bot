import { env } from "../config/env.js";
import { pool } from "../database/database.js";

async function fetchConfigs(url, label) {
  if (!env.botStatsSecret) return [];
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${env.botStatsSecret}`,
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok) throw new Error(`${label}: NEXUS CONTROL respondió HTTP ${response.status}.`);
  const payload = await response.json();
  if (!payload || !Array.isArray(payload.configs)) throw new Error(`${label}: la respuesta de configuración no es válida.`);
  return payload.configs.filter(item => item && /^\d{17,20}$/.test(item.guildId || "") && item.config && typeof item.config === "object");
}

export async function syncAudioConfigurations() {
  if (!env.botStatsSecret) return { skipped: true, reason: "missing_bot_stats_secret" };
  const [musicConfigs, radioConfigs] = await Promise.all([
    fetchConfigs(env.controlMusicConfigUrl, "MÚSICA"),
    fetchConfigs(env.controlRadioFmConfigUrl, "RADIO FM")
  ]);

  for (const item of musicConfigs) {
    await pool.query(
      `INSERT INTO music_settings (guild_id, enabled, max_playlist_tracks, updated_at)
       SELECT id, $2, 100, NOW() FROM guilds WHERE id = $1
       ON CONFLICT (guild_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()`,
      [item.guildId, item.config.enabled === true]
    );
  }

  for (const item of radioConfigs) {
    const db = await pool.connect();
    try {
      await db.query("BEGIN");
      await db.query(
        `INSERT INTO radio_fm_settings (guild_id, enabled, updated_at)
         SELECT id, $2, NOW() FROM guilds WHERE id = $1
         ON CONFLICT (guild_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()`,
        [item.guildId, item.config.enabled === true]
      );
      await db.query("DELETE FROM radio_fm_stations WHERE guild_id = $1 AND source = 'control'", [item.guildId]);
      const stations = Array.isArray(item.config.stations) ? item.config.stations.slice(0, 100) : [];
      for (const station of stations) {
        if (!station || typeof station.name !== "string" || typeof station.url !== "string") continue;
        const name = station.name.trim().slice(0, 80);
        if (!name || station.url.length > 500) continue;
        await db.query(
          `INSERT INTO radio_fm_stations (guild_id, name, stream_url, added_by, source)
           VALUES ($1, $2, $3, $4, 'control')
           ON CONFLICT (guild_id, name) DO UPDATE
             SET stream_url = EXCLUDED.stream_url, source = 'control'`,
          [item.guildId, name, station.url, item.guildId]
        );
      }
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      db.release();
    }
  }

  console.log(`[AUDIO] Configuración sincronizada: Música ${musicConfigs.length} | Radio FM ${radioConfigs.length} servidores.`);
  return { success: true, music: musicConfigs.length, radio: radioConfigs.length };
}
