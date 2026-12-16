import { env } from "../config/env.js";
import { applyLevelsControlConfig } from "../database/levels.js";

let syncInProgress = false;

function getLevelsConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/levels-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncLevelsConfigurations(discordClient = null) {
  const url = getLevelsConfigUrl();
  if (!url) return { skipped: true, reason: "integration_not_configured" };
  if (syncInProgress) return { skipped: true, reason: "sync_in_progress" };
  syncInProgress = true;
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${env.botStatsSecret}` },
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
    }
    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió una lista de configuraciones no válida.");
    let applied = 0;
    let skipped = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt) { skipped += 1; continue; }
      if (discordClient && !discordClient.guilds.cache.has(entry.guildId)) { skipped += 1; continue; }
      try {
        if (await applyLevelsControlConfig(entry.guildId, entry.config, entry.updatedAt)) applied += 1;
        else skipped += 1;
      } catch (error) {
        skipped += 1;
        console.error("[NIVELES] Configuración inválida para " + entry.guildId + ":", error);
      }
    }
    if (applied > 0) console.log(`[NIVELES] Configuraciones sincronizadas desde NEXUS CONTROL: ${applied} servidor(es).`);
    return { success: true, applied, skipped };
  } catch (error) {
    console.error("[NIVELES] No se pudieron sincronizar los ajustes desde NEXUS CONTROL:", error);
    return { success: false, error };
  } finally { syncInProgress = false; }
}
