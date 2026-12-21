import { pool } from "./database.js";

export async function applyRemindersControlConfig(guildId, config, updatedAt) {
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) throw new TypeError("Fecha de configuración de Recordatorios no válida.");
  if (!config || typeof config.enabled !== "boolean" ||
      (config.announcement_channel_id !== null && config.announcement_channel_id !== undefined && !/^\\d{17,20}$/.test(config.announcement_channel_id)) ||
      !Array.isArray(config.staff_role_ids) || config.staff_role_ids.length > 30 ||
      config.staff_role_ids.some(id => !/^\\d{17,20}$/.test(id)) ||
      !Number.isInteger(config.free_user_limit) || config.free_user_limit < 1 || config.free_user_limit > 10 ||
      !Number.isInteger(config.premium_user_limit) || config.premium_user_limit < 10 || config.premium_user_limit > 100) {
    throw new TypeError("Configuración de Recordatorios no válida.");
  }
  const current = await pool.query("SELECT control_updated_at FROM reminders_settings WHERE guild_id=$1", [guildId]);
  if (current.rows[0]?.control_updated_at && new Date(current.rows[0].control_updated_at).getTime() >= timestamp.getTime()) return false;
  await pool.query(
    `INSERT INTO reminders_settings
      (guild_id,enabled,announcement_channel_id,staff_role_ids,free_user_limit,premium_user_limit,control_updated_at,updated_at)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,NOW())
     ON CONFLICT (guild_id) DO UPDATE SET enabled=EXCLUDED.enabled,
       announcement_channel_id=EXCLUDED.announcement_channel_id,
       staff_role_ids=EXCLUDED.staff_role_ids,
       free_user_limit=EXCLUDED.free_user_limit,
       premium_user_limit=EXCLUDED.premium_user_limit,
       control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW()`,
    [guildId,config.enabled,config.announcement_channel_id || null,JSON.stringify(config.staff_role_ids),config.free_user_limit,config.premium_user_limit,timestamp.toISOString()]
  );
  return true;
}
