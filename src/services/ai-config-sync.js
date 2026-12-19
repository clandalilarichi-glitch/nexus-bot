import { env } from "../config/env.js";
import { applyAiControlConfig } from "../database/ai.js";

let syncInProgress = false;

function getConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/ai-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncAiConfigurations(discordClient = null) {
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
    if (!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió una lista IA no válida.");
    let applied = 0;
    let skipped = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt) { skipped += 1; continue; }
      if (discordClient && !discordClient.guilds.cache.has(entry.guildId)) { skipped += 1; continue; }
      try {
        if (await applyAiControlConfig(entry.guildId, entry.config, entry.updatedAt)) applied += 1;
        else skipped += 1;
      } catch (error) {
        skipped += 1;
        console.error("[IA] Configuración inválida para " + entry.guildId + ":", error);
      }
    }
    return { success: true, applied, skipped };
  } catch (error) {
    console.error("[IA] No se pudieron sincronizar los ajustes desde NEXUS CONTROL:", error);
    return { success: false, error };
  } finally { syncInProgress = false; }
}
