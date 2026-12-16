import { env } from "../config/env.js";
import { pool } from "../database/database.js";

let syncInProgress = false;

function getVotesConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/votes-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

function validateConfig(config) {
  return Boolean(config && typeof config.enabled === "boolean" &&
    (config.vote_channel_id == null || /^\d{17,20}$/.test(config.vote_channel_id)) &&
    typeof config.image_url === "string" && config.image_url.length <= 2048 &&
    (!config.image_url || /^https:\/\//i.test(config.image_url)) &&
    typeof config.show_public_notice === "boolean");
}

export async function syncVotesConfigurations() {
  const url = getVotesConfigUrl();
  if (!url) return { skipped: true, reason: "integration_not_configured" };
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };
  syncInProgress = true;
  try {
    const response = await fetch(url,{headers:{Authorization:"Bearer "+env.botStatsSecret},signal:AbortSignal.timeout(15000)});
    if(!response.ok) throw new Error("NEXUS CONTROL respondió HTTP "+response.status);
    const payload=await response.json();
    if(!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió configuraciones de Votos no válidas.");
    let applied=0,skipped=0;
    for(const entry of payload.configs){
      if(!/^\d{17,20}$/.test(entry?.guildId||"")||!entry?.updatedAt||!validateConfig(entry?.config)){skipped++;continue;}
      const c=entry.config;
      const result=await pool.query(
        "INSERT INTO votes_settings(guild_id,enabled,vote_channel_id,image_url,show_public_notice,control_updated_at,updated_at) VALUES($1,$2,$3,$4,$5,$6::timestamptz,NOW()) ON CONFLICT(guild_id) DO UPDATE SET enabled=EXCLUDED.enabled,vote_channel_id=EXCLUDED.vote_channel_id,image_url=EXCLUDED.image_url,show_public_notice=EXCLUDED.show_public_notice,control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW() WHERE votes_settings.control_updated_at IS NULL OR votes_settings.control_updated_at<EXCLUDED.control_updated_at RETURNING guild_id",
        [entry.guildId,c.enabled,c.vote_channel_id||null,c.image_url,c.show_public_notice,entry.updatedAt]
      );
      if(result.rowCount)applied++;else skipped++;
    }
    if(applied)console.log("[VOTOS] Configuraciones sincronizadas: "+applied+" servidor(es).");
    return {success:true,applied,skipped};
  }catch(error){
    console.error("[VOTOS] No se pudieron sincronizar los ajustes:",error);
    return {success:false,error};
  }finally{syncInProgress=false;}
}
