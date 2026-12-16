import { env } from "../config/env.js";
import { applyVerificationControlConfig, getVerificationSettings } from "../database/verification.js";
import { publishVerificationPanel } from "./verification.js";

let syncInProgress = false;

function getVerificationConfigUrl() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.replace(/\/api\/internal\/bot-stats$/, "/api/internal/verification-config");
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncVerificationConfigurations(client) {
  const url = getVerificationConfigUrl();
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
    if (!Array.isArray(payload?.configs)) throw new Error("NEXUS CONTROL devolvió una lista de Verificación no válida.");
    let applied = 0, skipped = 0, published = 0, failed = 0;
    for (const entry of payload.configs) {
      if (!/^\d{17,20}$/.test(entry?.guildId || "") || !entry?.config || !entry?.updatedAt ||
          !client.guilds.cache.has(entry.guildId)) { skipped++; continue; }
      try {
        await applyVerificationControlConfig(entry.guildId, entry.config, entry.updatedAt);
        applied++;
        const settings = await getVerificationSettings(entry.guildId);
        const result = await publishVerificationPanel(client, entry.guildId);
        if (result?.success) published++;
        else if (result?.reason !== "module_disabled") {
          failed++;
          console.warn(`[VERIFICACIÓN] Panel no publicado en ${entry.guildId}: ${result?.reason || "motivo desconocido"}.`);
        }
      } catch (error) {
        failed++;
        console.error("[VERIFICACIÓN] Configuración inválida para " + entry.guildId + ":", error);
      }
    }
    if (applied || failed) console.log(`[VERIFICACIÓN] Sincronización: ${applied} configuraciones, ${published} paneles publicados, ${failed} errores, ${skipped} omitidos.`);
    return { success: true, applied, published, failed, skipped };
  } catch (error) {
    console.error("[VERIFICACIÓN] No se pudieron sincronizar los ajustes:", error);
    return { success: false, error };
  } finally { syncInProgress = false; }
}
