import { env } from "../config/env.js";
import { getGuildUsageStats } from "../database/guilds.js";

let syncInProgress = false;

export async function publishGlobalStats(guildIds = []) {
  if (!env.controlStatsUrl || !env.botStatsSecret) {
    return { skipped: true, reason: "integration_not_configured" };
  }

  if (syncInProgress) {
    return { skipped: true, reason: "sync_in_progress" };
  }

  syncInProgress = true;

  try {
    const usage = await getGuildUsageStats();
    const guildCount = Number(usage.total_servers);
    const estimatedUserCount = Number(usage.estimated_users);

    if (
      !Number.isSafeInteger(guildCount) ||
      guildCount < 0 ||
      !Number.isSafeInteger(estimatedUserCount) ||
      estimatedUserCount < 0
    ) {
      throw new Error("Las estadísticas globales contienen valores no válidos.");
    }

    if (!Array.isArray(guildIds) || guildIds.some((id) => typeof id !== "string" || !/^\\d{17,20}$/.test(id))) {
      throw new Error("La lista de servidores contiene identificadores no válidos.");
    }

    const response = await fetch(env.controlStatsUrl, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.botStatsSecret}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ guildCount, estimatedUserCount, guildIds: [...new Set(guildIds)] }),
      signal: AbortSignal.timeout(10000)
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(
        `NEXUS CONTROL respondió HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`
      );
    }

    console.log(
      `[NEXUS CONTROL] Estadísticas globales publicadas: ${guildCount} servidores | ${estimatedUserCount} usuarios estimados.`
    );

    return { success: true, guildCount, estimatedUserCount };
  } catch (error) {
    console.error("[NEXUS CONTROL] No se pudieron publicar las estadísticas:", error);
    return { success: false, error };
  } finally {
    syncInProgress = false;
  }
}
