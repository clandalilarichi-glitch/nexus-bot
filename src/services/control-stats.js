import { env } from "../config/env.js";

let syncInProgress = false;

export async function publishGlobalStats(client) {
  if (!env.controlStatsUrl || !env.botStatsSecret) {
    return { skipped: true, reason: "integration_not_configured" };
  }

  if (syncInProgress) {
    return { skipped: true, reason: "sync_in_progress" };
  }

  syncInProgress = true;

  try {
    if (!client?.isReady?.()) {
      throw new Error("El cliente de Discord todavía no está listo.");
    }

    const guildIds = client.guilds.cache.map((guild) => guild.id);
    const guildCount = guildIds.length;
    const estimatedUserCount = client.guilds.cache.reduce((total, guild) => {
      return total + (Number.isSafeInteger(guild.memberCount) ? guild.memberCount : 0);
    }, 0);

    if (
      !Number.isSafeInteger(guildCount) ||
      guildCount < 0 ||
      !Number.isSafeInteger(estimatedUserCount) ||
      estimatedUserCount < 0 ||
      guildIds.some((id) => !/^\d{17,20}$/.test(id)) ||
      new Set(guildIds).size !== guildIds.length
    ) {
      throw new Error("Las estadísticas globales contienen valores no válidos.");
    }

    const response = await fetch(env.controlStatsUrl, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + env.botStatsSecret,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ guildCount, estimatedUserCount, guildIds }),
      signal: AbortSignal.timeout(10000)
    });

    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(
        "NEXUS CONTROL respondió HTTP " + response.status +
        (detail ? ": " + detail.slice(0, 200) : "")
      );
    }

    console.log(
      "[NEXUS CONTROL] Estadísticas globales publicadas: " +
      guildCount + " servidores | " + estimatedUserCount + " usuarios estimados."
    );

    return { success: true, guildCount, estimatedUserCount };
  } catch (error) {
    console.error("[NEXUS CONTROL] No se pudieron publicar las estadísticas:", error);
    return { success: false, error };
  } finally {
    syncInProgress = false;
  }
}
