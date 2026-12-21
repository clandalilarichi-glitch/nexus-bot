import { env } from "../config/env.js";
import { applyScheduledPostsControlConfig } from "../database/scheduled-posts-config.js";
let syncing=false;
function endpoint(){
 if(!env.controlStatsUrl||!env.botStatsSecret)return null;
 try{const url=new URL(env.controlStatsUrl);if(!url.pathname.endsWith("/api/internal/bot-stats"))return null;
 url.pathname=url.pathname.replace(/\/api\/internal\/bot-stats$/,"/api/internal/scheduled-posts-config");url.search="";url.hash="";return url.toString();}
 catch{return null;}
}
export async function syncScheduledPostsConfigurations(client=null){
 const url=endpoint();if(!url)return {skipped:true,reason:"integration_not_configured"};if(syncing)return {skipped:true,reason:"sync_in_progress"};syncing=true;
 try{
  const response=await fetch(url,{headers:{Authorization:"Bearer "+env.botStatsSecret},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error("NEXUS CONTROL respondió HTTP "+response.status);
  const payload=await response.json();if(!Array.isArray(payload?.configs))throw new Error("Respuesta de Publicaciones programadas no válida.");
  let applied=0,skipped=0;
  for(const entry of payload.configs){
   if(!/^\d{17,20}$/.test(entry?.guildId||"")||!entry.config||!entry.updatedAt||(client&&!client.guilds.cache.has(entry.guildId))){skipped++;continue;}
   try{if(await applyScheduledPostsControlConfig(entry.guildId,entry.config,entry.updatedAt))applied++;else skipped++;}
   catch(error){skipped++;console.error("[PUBLICACIONES] Configuración inválida para "+entry.guildId+":",error);}
  }
  if(applied)console.log("[PUBLICACIONES] Configuraciones sincronizadas: "+applied+" servidor(es).");
  return {success:true,applied,skipped};
 }catch(error){console.error("[PUBLICACIONES] Error sincronizando CONTROL:",error);return {success:false,error};}
 finally{syncing=false;}
}
