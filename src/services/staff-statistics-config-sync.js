import { env } from "../config/env.js";
import { replaceStaffStatisticsConfigurations } from "./staff-statistics.js";
let syncing = false;
export async function syncStaffStatisticsConfigurations() {
  if (!env.botStatsSecret || !env.staffStatisticsConfigUrl) return { skipped: true };
  if (syncing) return { skipped: true, reason: "sync_in_progress" };
  syncing = true;
  try {
    const response = await fetch(env.staffStatisticsConfigUrl, { headers: { Authorization: `Bearer ${env.botStatsSecret}`, Accept: "application/json" }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`NEXUS CONTROL respondió HTTP ${response.status}.`);
    const payload = await response.json();
    if (!payload || !Array.isArray(payload.configs)) throw new Error("La configuración de Estadísticas del staff no es válida.");
    replaceStaffStatisticsConfigurations(payload.configs);
    console.log(`[STAFF STATS] Configuraciones sincronizadas: ${payload.configs.length} servidores.`);
    return { success: true, count: payload.configs.length };
  } catch (error) {
    console.error("[STAFF STATS] Error sincronizando configuración:", error);
    return { success: false, error };
  } finally { syncing = false; }
}
