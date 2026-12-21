import { env } from "../config/env.js";
import { pool } from "../database/database.js";
let busy=false;
export async function syncTemporaryVoiceConfigurations(client){
 if(!env.botStatsSecret||!env.temporaryVoiceConfigUrl||busy)return{skipped:true};
 busy=true;
 try{
  const response=await fetch(env.temporaryVoiceConfigUrl,{headers:{Authorization:`Bearer ${env.botStatsSecret}`,Accept:"application/json"},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error("NEXUS CONTROL respondió HTTP "+response.status);
  const data=await response.json();if(!Array.isArray(data?.configs))throw new Error("Configuración no válida");
  let applied=0;
  for(const item of data.configs){
   if(!/^\d{17,20}$/.test(item?.guildId||"")||!item.config||!item.updatedAt)continue;
   if(client&&!client.guilds.cache.has(item.guildId))continue;
   const c=item.config;const ids=Array.isArray(c.staff_role_ids)?c.staff_role_ids.filter(x=>/^\d{17,20}$/.test(x)):[];
   await pool.query(`INSERT INTO temporary_voice_settings(guild_id,enabled,lobby_channel_id,category_id,staff_role_ids,control_updated_at,updated_at)
    VALUES($1,$2,$3,$4,$5::jsonb,$6,NOW())
    ON CONFLICT(guild_id) DO UPDATE SET enabled=EXCLUDED.enabled,lobby_channel_id=EXCLUDED.lobby_channel_id,category_id=EXCLUDED.category_id,staff_role_ids=EXCLUDED.staff_role_ids,control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW()
    WHERE temporary_voice_settings.control_updated_at IS NULL OR temporary_voice_settings.control_updated_at<EXCLUDED.control_updated_at`,
   [item.guildId,c.enabled===true,/^\d{17,20}$/.test(c.lobby_channel_id||"")?c.lobby_channel_id:null,/^\d{17,20}$/.test(c.category_id||"")?c.category_id:null,JSON.stringify(ids),item.updatedAt]);
   applied++;
  }
  return{success:true,applied};
 }catch(error){console.error("[SALAS TEMPORALES] Error sincronizando configuración:",error);return{success:false};}
 finally{busy=false;}
}
