import { env } from "../config/env.js";
import { applyProfilesControlConfig } from "../database/profiles.js";

let syncInProgress = false;

function getProfilesConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/profiles-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncProfilesConfigurations(discordClient = null) {
  const url = getProfilesConfigUrl();
  if (!url) return { skipped: true, reason: "integration_not_configured" };
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };
  syncInProgress = true;
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${env.botStatsSecret}` },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error("NEXUS CONTROL respondió HTTP " + response.status);
    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió configuraciones de Perfiles no válidas.");
    let applied = 0, skipped = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt) { skipped++; continue; }
      if (discordClient && !discordClient.guilds.cache.has(entry.guildId)) { skipped++; continue; }
      try {
        if (await applyProfilesControlConfig(entry.guildId, entry.config, entry.updatedAt)) applied++;
        else skipped++;
      } catch (error) {
        skipped++;
        console.error("[PERFILES] Configuración inválida para " + entry.guildId + ":", error);
      }
    }
    if (applied) console.log("[PERFILES] Configuraciones sincronizadas desde NEXUS CONTROL: " + applied + " servidor(es).");
    return { success: true, applied, skipped };
  } catch (error) {
    console.error("[PERFILES] No se pudieron sincronizar los ajustes desde NEXUS CONTROL:", error);
    return { success: false, error };
  } finally { syncInProgress = false; }
}
