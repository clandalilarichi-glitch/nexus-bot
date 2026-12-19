import { env } from "../config/env.js";
import { applyAfkControlConfig } from "../database/afk.js";

let syncInProgress = false;

function getConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/afk-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncAfkConfigurations(discordClient = null) {
  const url = getConfigUrl();
  if (!url) return { skipped: true, reason: "integration_not_configured" };
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };
  syncInProgress = true;
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${env.botStatsSecret}` },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}.`);
    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió una lista AFK no válida.");
    let applied = 0;
    let skipped = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt) { skipped += 1; continue; }
      if (discordClient && !discordClient.guilds.cache.has(entry.guildId)) { skipped += 1; continue; }
      try {
        if (await applyAfkControlConfig(entry.guildId, entry.config, entry.updatedAt)) applied += 1;
        else skipped += 1;
      } catch (error) {
        skipped += 1;
        console.error("[AFK] Configuración inválida para " + entry.guildId + ":", error);
      }
    }
    if (applied > 0) console.log(`[AFK] Configuraciones sincronizadas desde NEXUS CONTROL: ${applied} servidor(es).`);
    return { success: true, applied, skipped };
  } catch (error) {
    console.error("[AFK] No se pudieron sincronizar los ajustes desde NEXUS CONTROL:", error);
    return { success: false, error };
  } finally { syncInProgress = false; }
}
