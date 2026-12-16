import { env } from "../config/env.js";
import { applyTicketsControlConfig } from "../database/tickets.js";
import { publishTicketPanel } from "./tickets.js";

let syncInProgress = false;

function getTicketsConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/tickets-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncTicketsConfigurations(client) {
  const url = getTicketsConfigUrl();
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
    if (!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió configuraciones de Tickets no válidas.");
    let applied = 0, skipped = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt) { skipped++; continue; }
      if (client && !client.guilds.cache.has(entry.guildId)) { skipped++; continue; }
      try {
        const changed = await applyTicketsControlConfig(entry.guildId, entry.config, entry.updatedAt);
        if (changed) applied++; else skipped++;
        if (client && changed) await publishTicketPanel(client, entry.guildId);
      } catch (error) {
        skipped++;
        console.error("[TICKETS] Configuración inválida para " + entry.guildId + ":", error);
      }
    }
    if (applied) console.log(`[TICKETS] Configuraciones sincronizadas: ${applied} servidor(es).`);
    return { success: true, applied, skipped };
  } catch (error) {
    console.error("[TICKETS] No se pudieron sincronizar los ajustes:", error);
    return { success: false, error };
  } finally { syncInProgress = false; }
}
