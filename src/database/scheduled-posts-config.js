import { pool } from "./database.js";
export async function applyScheduledPostsControlConfig(guildId,config,updatedAt){
 const timestamp=new Date(updatedAt);
 if(Number.isNaN(timestamp.getTime()))throw new TypeError("Fecha de configuración no válida.");
 if(!config||typeof config.enabled!=="boolean"||
   (config.default_channel_id!==null&&config.default_channel_id!==undefined&&!/^\d{17,20}$/.test(config.default_channel_id))||
   !Array.isArray(config.staff_role_ids)||config.staff_role_ids.length>30||config.staff_role_ids.some(id=>!/^\d{17,20}$/.test(id))||
   !Number.isInteger(config.free_pending_limit)||config.free_pending_limit<1||config.free_pending_limit>10||
   !Number.isInteger(config.premium_pending_limit)||config.premium_pending_limit<10||config.premium_pending_limit>100)
   throw new TypeError("Configuración de Publicaciones programadas no válida.");
 const current=await pool.query("SELECT control_updated_at FROM scheduled_posts_settings WHERE guild_id=$1",[guildId]);
 if(current.rows[0]?.control_updated_at&&new Date(current.rows[0].control_updated_at).getTime()>=timestamp.getTime())return false;
 await pool.query(`INSERT INTO scheduled_posts_settings(guild_id,enabled,default_channel_id,staff_role_ids,free_pending_limit,premium_pending_limit,control_updated_at,updated_at)
 VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,NOW())
 ON CONFLICT(guild_id) DO UPDATE SET enabled=EXCLUDED.enabled,default_channel_id=EXCLUDED.default_channel_id,
 staff_role_ids=EXCLUDED.staff_role_ids,free_pending_limit=EXCLUDED.free_pending_limit,premium_pending_limit=EXCLUDED.premium_pending_limit,
 control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW()`,
 [guildId,config.enabled,config.default_channel_id||null,JSON.stringify(config.staff_role_ids),config.free_pending_limit,config.premium_pending_limit,timestamp.toISOString()]);
 return true;
}
