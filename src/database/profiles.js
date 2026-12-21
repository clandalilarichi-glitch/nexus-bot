import { pool } from "./database.js";

export async function applyProfilesControlConfig(guildId, config, updatedAt) {
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) throw new TypeError("La fecha de configuración de Perfiles no es válida.");
  if (!config || typeof config.enabled !== "boolean" ||
      (config.reputation_enabled !== undefined && typeof config.reputation_enabled !== "boolean")) {
    throw new TypeError("La configuración de Perfiles contiene valores no válidos.");
  }
  const current = await pool.query(
    "SELECT control_updated_at FROM profiles_settings WHERE guild_id = $1",
    [guildId]
  );
  const previous = current.rows[0]?.control_updated_at;
  if (previous && new Date(previous).getTime() >= timestamp.getTime()) return false;
  await pool.query(
    `INSERT INTO profiles_settings (guild_id, enabled, reputation_enabled, control_updated_at, updated_at)
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (guild_id) DO UPDATE SET enabled = EXCLUDED.enabled,
       reputation_enabled = EXCLUDED.reputation_enabled,
       control_updated_at = EXCLUDED.control_updated_at, updated_at = NOW()`,
    [guildId, config.enabled, config.reputation_enabled !== false, timestamp.toISOString()]
  );
  return true;
}
