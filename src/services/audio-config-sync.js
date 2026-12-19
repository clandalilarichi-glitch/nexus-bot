import { env } from "../config/env.js";
import { pool } from "../database/database.js";
import { getPlayer } from "./audio/lavalink.js";
import { armAlwaysOnStreamRecovery } from "./radio-fm.js";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";


function isPrivateAddress(address) {
  if (isIP(address) === 4) {
    const p = address.split(".").map(Number);
    return p[0] === 10 || p[0] === 127 || p[0] === 0 || p[0] >= 224 ||
      (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
      (p[0] === 192 && p[1] === 168) || (p[0] === 169 && p[1] === 254);
  }
  if (isIP(address) === 6) {
    const value = address.toLowerCase();
    if (value.startsWith("::ffff:")) return isPrivateAddress(value.slice(7));
    return value === "::" || value === "::1" || value.startsWith("fc") ||
      value.startsWith("fd") || value.startsWith("fe80:");
  }
  return true;
}

async function isPublicStreamUrl(value) {
  let url;
  try { url = new URL(value); } catch { return false; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return false;
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  return addresses.length > 0 && addresses.every(item => !isPrivateAddress(item.address));
}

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
      const premium = await db.query("SELECT premium_status FROM guild_settings WHERE guild_id = $1", [item.guildId]);
      const hasPremium = premium.rows[0]?.premium_status === "premium_permanent";
      const alwaysOn = hasPremium && item.config.alwaysOn === true;
      await db.query(
        `INSERT INTO radio_fm_settings (guild_id, enabled, always_on, updated_at)
         SELECT id, $2, $3, NOW() FROM guilds WHERE id = $1
         ON CONFLICT (guild_id) DO UPDATE SET
           enabled = EXCLUDED.enabled,
           always_on = EXCLUDED.always_on,
           station_id = CASE WHEN EXCLUDED.always_on THEN radio_fm_settings.station_id ELSE NULL END,
           voice_channel_id = CASE WHEN EXCLUDED.always_on THEN radio_fm_settings.voice_channel_id ELSE NULL END,
           text_channel_id = CASE WHEN EXCLUDED.always_on THEN radio_fm_settings.text_channel_id ELSE NULL END,
           updated_at = NOW()`,
        [item.guildId, item.config.enabled === true, alwaysOn]
      );
      const activePlayer = getPlayer(item.guildId);
      if (alwaysOn && activePlayer?.mode === "radio" && activePlayer.current && activePlayer.radioStationId) {
        await db.query(
          "UPDATE radio_fm_settings SET station_id = $2, voice_channel_id = $3, text_channel_id = $4 WHERE guild_id = $1",
          [item.guildId, activePlayer.radioStationId, activePlayer.voiceChannelId, activePlayer.textChannelId]
        );
        const station = await db.query(
          "SELECT id, name, stream_url FROM radio_fm_stations WHERE guild_id = $1 AND id = $2",
          [item.guildId, activePlayer.radioStationId]
        );
        if (station.rows[0]) armAlwaysOnStreamRecovery(activePlayer, item.guildId, station.rows[0]);
      } else if (!alwaysOn && activePlayer?.mode === "radio") {
        activePlayer.onTrackEnd = null;
      }
      const stationLimit = hasPremium ? 100 : 3;
      const stations = Array.isArray(item.config.stations) ? item.config.stations.slice(0, stationLimit) : [];
      const syncedStationNames = [];
      for (const station of stations) {
        if (!station || typeof station.name !== "string" || typeof station.url !== "string") continue;
        const name = station.name.trim().slice(0, 80);
        if (!name || station.url.length > 500 || !await isPublicStreamUrl(station.url)) continue;
        syncedStationNames.push(name);
        await db.query(
          `INSERT INTO radio_fm_stations (guild_id, name, stream_url, added_by, source)
           VALUES ($1, $2, $3, $4, 'control')
           ON CONFLICT (guild_id, name) DO UPDATE
             SET stream_url = EXCLUDED.stream_url, source = 'control'`,
          [item.guildId, name, station.url, item.guildId]
        );
      }
      await db.query(
        "DELETE FROM radio_fm_stations WHERE guild_id = $1 AND source = 'control' AND NOT (name = ANY($2::text[]))",
        [item.guildId, syncedStationNames]
      );
      await db.query(
        "UPDATE radio_fm_settings SET station_id = NULL, voice_channel_id = NULL, text_channel_id = NULL WHERE guild_id = $1 AND station_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM radio_fm_stations s WHERE s.id = radio_fm_settings.station_id)",
        [item.guildId]
      );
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
