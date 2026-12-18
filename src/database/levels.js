import { pool } from "./database.js";

export async function applyLevelsControlConfig(guildId, config, updatedAt) {
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) throw new TypeError("La fecha de configuración de Niveles no es válida.");
  const settings = {
    enabled: config.enabled === true,
    xp_min: Number.isInteger(config.xp_min) ? config.xp_min : 15,
    xp_max: Number.isInteger(config.xp_max) ? config.xp_max : 25,
    message_cooldown_seconds: Number.isInteger(config.message_cooldown_seconds) ? config.message_cooldown_seconds : 60,
    level_up_channel_id: typeof config.level_up_channel_id === "string" ? config.level_up_channel_id : null,
    level_up_message: typeof config.level_up_message === "string" ? config.level_up_message : "¡{user} ha alcanzado el nivel {level}!",
    level_up_image_url: typeof config.level_up_image_url === "string" ? config.level_up_image_url : "",
    role_rewards: Array.isArray(config.role_rewards) ? config.role_rewards : [],
    control_updated_at: timestamp.toISOString()
  };
  if (settings.xp_max < settings.xp_min || settings.xp_min < 1 || settings.xp_max > 1000 ||
      settings.message_cooldown_seconds < 10 || settings.message_cooldown_seconds > 3600) {
    throw new TypeError("La configuración de XP recibida contiene valores fuera de rango.");
  }
  const current = await pool.query(
    `INSERT INTO levels_settings (guild_id) VALUES ($1)
     ON CONFLICT (guild_id) DO UPDATE SET guild_id = EXCLUDED.guild_id
     RETURNING control_updated_at`,
    [guildId]
  );
  const currentTimestamp = current.rows[0]?.control_updated_at;
  if (currentTimestamp && new Date(currentTimestamp).getTime() >= timestamp.getTime()) return false;
  const result = await pool.query(
    `UPDATE levels_settings SET
       enabled = $2, xp_min = $3, xp_max = $4, message_cooldown_seconds = $5,
       level_up_channel_id = $6, level_up_message = $7, level_up_image_url = $8, role_rewards = $9::JSONB,
       control_updated_at = $10, updated_at = NOW()
     WHERE guild_id = $1 AND (control_updated_at IS NULL OR control_updated_at < $10)
     RETURNING guild_id`,
    [guildId, settings.enabled, settings.xp_min, settings.xp_max, settings.message_cooldown_seconds,
      settings.level_up_channel_id, settings.level_up_message, settings.level_up_image_url, JSON.stringify(settings.role_rewards), settings.control_updated_at]
  );
  return result.rowCount > 0;
}
