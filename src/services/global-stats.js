import { env } from "../config/env.js";

let interval = null;
let sending = false;

export function startGlobalStatsReporting(client) {
  if (!env.botStatsSecret) {
    console.warn(
      "[NEXUS CONTROL] BOT_STATS_SECRET no está configurada. Se omite el envío de estadísticas."
    );
    return;
  }

  const send = async () => {
    if (sending || !client.isReady()) return;
    sending = true;

    try {
      const guildIds = client.guilds.cache.map((guild) => guild.id);
      const guildCount = guildIds.length;
      const estimatedUserCount = client.guilds.cache.reduce((total, guild) => {
        return total + (Number.isSafeInteger(guild.memberCount) ? guild.memberCount : 0);
      }, 0);
      const response = await fetch(env.controlStatsUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.botStatsSecret}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ guildCount, estimatedUserCount, guildIds }),
        signal: AbortSignal.timeout(10000)
      });

      if (!response.ok) {
        throw new Error(`NEXUS CONTROL respondió con HTTP ${response.status}`);
      }

      console.log(`[NEXUS CONTROL] Estadísticas enviadas: ${guildCount} servidores.`);
    } catch (error) {
      console.error("[NEXUS CONTROL] No se pudieron enviar las estadísticas:", error.message);
    } finally {
      sending = false;
    }
  };

  void send();
  interval = setInterval(() => void send(), 5 * 60 * 1000);
}

export function stopGlobalStatsReporting() {
  if (interval) {
    clearInterval(interval);
    interval = null;
  }
}
