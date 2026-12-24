import { pool } from "./database.js";

export async function applyTicketsControlConfig(guildId, config, updatedAt) {
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) throw new TypeError("La fecha de configuración de Tickets no es válida.");
  const settings = {
    enabled: config.enabled === true,
    panel_channel_id: config.panel_channel_id || null,
    category_id: config.category_id || null,
    open_channel_id: config.open_channel_id || null,
    closed_channel_id: config.closed_channel_id || null,
    staff_role_ids: Array.isArray(config.staff_role_ids) ? config.staff_role_ids : [],
    management_role_ids: Array.isArray(config.management_role_ids) ? config.management_role_ids : [],
    support_role_ids: Array.isArray(config.support_role_ids) ? config.support_role_ids : [],
    reports_role_ids: Array.isArray(config.reports_role_ids) ? config.reports_role_ids : [],
    questions_role_ids: Array.isArray(config.questions_role_ids) ? config.questions_role_ids : [],
    partners_role_ids: Array.isArray(config.partners_role_ids) ? config.partners_role_ids : [],
    category_roles_configured: config.category_roles_configured === true,
    log_channel_id: config.log_channel_id || null,
    image_url: typeof config.image_url === "string" ? config.image_url : "",
    panel_title: typeof config.panel_title === "string" ? config.panel_title : "Centro de tickets",
    panel_description: typeof config.panel_description === "string" ? config.panel_description : "Selecciona el tipo de solicitud que necesitas abrir.",
    support_enabled: config.support_enabled !== false,
    reports_enabled: config.reports_enabled !== false,
    questions_enabled: config.questions_enabled !== false,
    partners_enabled: config.partners_enabled === true
  };
  const roleLists = [settings.staff_role_ids, settings.management_role_ids, settings.support_role_ids, settings.reports_role_ids, settings.questions_role_ids, settings.partners_role_ids];
  if (roleLists.some(list => list.length > 20 || list.some(id => !/^\d{17,20}$/.test(id)) || new Set(list).size !== list.length)) {
    throw new TypeError("Los roles de staff de Tickets no son válidos.");
  }
  const current = await pool.query(
    `INSERT INTO tickets_settings (guild_id) VALUES ($1)
     ON CONFLICT (guild_id) DO UPDATE SET guild_id = EXCLUDED.guild_id
     RETURNING control_updated_at`,
    [guildId]
  );
  const currentTimestamp = current.rows[0]?.control_updated_at;
  if (currentTimestamp && new Date(currentTimestamp).getTime() >= timestamp.getTime()) return false;
  const result = await pool.query(
    `UPDATE tickets_settings SET enabled=$2,panel_channel_id=$3,category_id=$4,
      open_channel_id=$5,closed_channel_id=$6,staff_role_ids=$7::JSONB,log_channel_id=$8,image_url=$9,panel_title=$10,
      panel_description=$11,support_enabled=$12,reports_enabled=$13,questions_enabled=$14,partners_enabled=$19,
      support_role_ids=$15::JSONB,reports_role_ids=$16::JSONB,questions_role_ids=$17::JSONB,
      category_roles_configured=$18,partners_role_ids=$20::JSONB,management_role_ids=$21::JSONB,control_updated_at=$22,updated_at=NOW()
     WHERE guild_id=$1 AND (control_updated_at IS NULL OR control_updated_at < $22)
     RETURNING guild_id`,
    [guildId,settings.enabled,settings.panel_channel_id,settings.category_id,
     settings.open_channel_id,settings.closed_channel_id,JSON.stringify(settings.staff_role_ids),settings.log_channel_id,settings.image_url,
     settings.panel_title,settings.panel_description,settings.support_enabled,
     settings.reports_enabled,settings.questions_enabled,JSON.stringify(settings.support_role_ids),
     JSON.stringify(settings.reports_role_ids),JSON.stringify(settings.questions_role_ids),settings.category_roles_configured,settings.partners_enabled,JSON.stringify(settings.partners_role_ids),JSON.stringify(settings.management_role_ids),timestamp.toISOString()]
  );
  return result.rowCount > 0;
}
