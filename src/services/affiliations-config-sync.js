import { env } from "../config/env.js";
import { applyAffiliationsControlConfig, publishAffiliationsPanel } from "./affiliations.js";
let busy=false;
function endpoint(){
 if(!env.controlStatsUrl||!env.botStatsSecret)return null;
 try{const u=new URL(env.controlStatsUrl);if(!u.pathname.endsWith("/api/internal/bot-stats"))return null;u.pathname=u.pathname.replace(/\/api\/internal\/bot-stats$/,"/api/internal/affiliations-config");u.search="";u.hash="";return u.toString();}catch{return null;}
}
export async function syncAffiliationsConfigurations(client){
 const url=endpoint();if(!url||busy)return {skipped:true};busy=true;
 try{
  const response=await fetch(url,{headers:{Authorization:"Bearer "+env.botStatsSecret},signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw new Error("NEXUS CONTROL respondió HTTP "+response.status);
  const data=await response.json();if(!Array.isArray(data?.configs))throw new Error("Configuraciones de Afiliaciones no válidas");
  let applied=0;
  for(const item of data.configs){
   if(!/^\d{17,20}$/.test(item?.guildId||"")||!item.config||!item.updatedAt)continue;
   if(client&&!client.guilds.cache.has(item.guildId))continue;
   try{const changed=await applyAffiliationsControlConfig(item.guildId,item.config,item.updatedAt);if(changed){applied++;if(client)await publishAffiliationsPanel(client,item.guildId);}}
   catch(error){console.error("[AFILIACIONES] Configuración inválida para "+item.guildId+":",error);}
  }
  if(applied)console.log("[AFILIACIONES] Configuraciones sincronizadas: "+applied+" servidor(es).");
  return {success:true,applied};
 }catch(error){console.error("[AFILIACIONES] Error sincronizando NEXUS CONTROL:",error);return {success:false};}
 finally{busy=false;}
}
