import { env } from "../config/env.js";
import { applyTournamentsControlConfig } from "./tournaments.js";

let busy=false;
function getUrl(){
  if(!env.controlStatsUrl||!env.botStatsSecret)return null;
  try{
    const url=new URL(env.controlStatsUrl);
    if(!url.pathname.endsWith("/api/internal/bot-stats"))return null;
    url.pathname=url.pathname.replace(/\/api\/internal\/bot-stats$/,"/api/internal/tournaments-config");
    url.search="";url.hash="";
    return url.toString();
  }catch{return null;}
}
export async function syncTournamentsConfigurations(client){
  const url=getUrl();
  if(!url||busy)return {skipped:true};
  busy=true;
  try{
    const response=await fetch(url,{headers:{Authorization:"Bearer "+env.botStatsSecret},signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw new Error("NEXUS CONTROL respondió HTTP "+response.status);
    const data=await response.json();
    if(!Array.isArray(data?.configs))throw new Error("Configuraciones de Torneos no válidas.");
    let applied=0;
    for(const item of data.configs){
      if(!/^\d{17,20}$/.test(item?.guildId||"")||!item.config||!item.updatedAt)continue;
      if(client&&!client.guilds.cache.has(item.guildId))continue;
      try{if(await applyTournamentsControlConfig(item.guildId,item.config,item.updatedAt))applied++;}
      catch(error){console.error("[TORNEOS] Configuración inválida para "+item.guildId+":",error);}
    }
    if(applied)console.log("[TORNEOS] Configuraciones sincronizadas: "+applied+" servidor(es).");
    return {success:true,applied};
  }catch(error){console.error("[TORNEOS] Error sincronizando NEXUS CONTROL:",error);return {success:false};}
  finally{busy=false;}
}
