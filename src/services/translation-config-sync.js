import { env } from "../config/env.js";
import { pool } from "../database/database.js";
let busy=false;
export async function syncTranslationConfigurations(client){
 if(!env.botStatsSecret||!env.translationConfigUrl||busy)return{skipped:true};
 busy=true;
 try{
  const response=await fetch(env.translationConfigUrl,{headers:{Authorization:`Bearer ${env.botStatsSecret}`,Accept:"application/json"},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error("NEXUS CONTROL respondió HTTP "+response.status);
  const data=await response.json();if(!Array.isArray(data?.configs))throw new Error("Configuración no válida");
  let applied=0;
  for(const item of data.configs){
   if(!/^\d{17,20}$/.test(item?.guildId||"")||!item.config||!item.updatedAt)continue;
   if(client&&!client.guilds.cache.has(item.guildId))continue;
   await pool.query(`INSERT INTO translation_settings(guild_id,enabled,control_updated_at,updated_at)
    VALUES($1,$2,$3,NOW())
    ON CONFLICT(guild_id) DO UPDATE SET enabled=EXCLUDED.enabled,control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW()
    WHERE translation_settings.control_updated_at IS NULL OR translation_settings.control_updated_at<EXCLUDED.control_updated_at`,
   [item.guildId,item.config.enabled===true,item.updatedAt]);
   applied++;
  }
  return{success:true,applied};
 }catch(error){console.error("[TRADUCCIÓN] Error sincronizando configuración:",error);return{success:false};}
 finally{busy=false;}
}
