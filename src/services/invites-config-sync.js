import { env } from "../config/env.js";
import { applyInvitesControlConfig } from "../database/invites.js";

let syncInProgress = false;

function getInvitesConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/invites-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncInvitesConfigurations() {
  const url = getInvitesConfigUrl();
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
      throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}${detail ? `: ${detail.slice(0,200)}` : ""}`);
    }
    const payload = await response.json();
    if (!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió una lista de configuraciones no válida.");
    let applied=0, skipped=0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt) { skipped++; continue; }
      try {
        if (await applyInvitesControlConfig(entry.guildId, entry.config, entry.updatedAt)) applied++;
        else skipped++;
      } catch (error) {
        skipped++;
        console.error("[INVITACIONES] Configuración inválida para " + entry.guildId + ":", error);
      }
    }
    if (applied) console.log(`[INVITACIONES] Configuraciones sincronizadas: ${applied} servidor(es).`);
    return { success:true, applied, skipped };
  } catch (error) {
    console.error("[INVITACIONES] No se pudieron sincronizar los ajustes:", error);
    return { success:false, error };
  } finally { syncInProgress=false; }
}
