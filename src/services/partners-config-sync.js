import { env } from "../config/env.js";
import { applyPartnersControlConfig } from "./partners.js";
let busy=false;
export async function syncPartnersConfigurations(){
 if(!env.controlStatsUrl||!env.botStatsSecret||busy)return {skipped:true};busy=true;
 try{const u=new URL(env.controlStatsUrl);if(!u.pathname.endsWith("/api/internal/bot-stats"))return {skipped:true};u.pathname=u.pathname.replace(/\/api\/internal\/bot-stats$/,"/api/internal/partners-config");u.search="";u.hash="";
 const r=await fetch(u,{headers:{Authorization:"Bearer "+env.botStatsSecret},signal:AbortSignal.timeout(15000)});if(!r.ok)throw new Error("CONTROL HTTP "+r.status);const data=await r.json();if(!Array.isArray(data?.configs))throw new Error("Configuración Socios no válida");let count=0;
 for(const x of data.configs)if(/^\d{17,20}$/.test(x?.guildId||"")&&x.config&&x.updatedAt&&await applyPartnersControlConfig(x.guildId,x.config,x.updatedAt))count++;
 if(count)console.log("[SOCIOS] Configuraciones sincronizadas: "+count);return {success:true,applied:count};
 }catch(e){console.error("[SOCIOS] Error sincronizando CONTROL:",e);return {success:false};}finally{busy=false;}
}
