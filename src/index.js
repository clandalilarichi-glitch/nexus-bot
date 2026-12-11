import { Client, GatewayIntentBits } from "discord.js";
import { env } from "./config/env.js";
import { closeDatabase, connectDatabase } from "./database/database.js";

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

let isShuttingDown = false;
let statsInterval = null;
let isSendingStats = false;

async function sendGlobalStats() {
  if (!env.botStatsSecret || isSendingStats || !client.isReady()) return;

  isSendingStats = true;
  try {
    const response = await fetch(env.controlStatsUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.botStatsSecret}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ guildCount: client.guilds.cache.size }),
      signal: AbortSignal.timeout(10000)
    });

    if (!response.ok) {
      throw new Error(`NEXUS CONTROL respondió con HTTP ${response.status}`);
    }

    console.log(
      `[NEXUS CONTROL] Estadísticas enviadas: ${client.guilds.cache.size} servidores.`
    );
  } catch (error) {
    console.error("[NEXUS CONTROL] No se pudieron enviar las estadísticas:", error.message);
  } finally {
    isSendingStats = false;
  }
}

function startGlobalStatsReporting() {
  if (!env.botStatsSecret) {
    console.warn(
      "[NEXUS CONTROL] BOT_STATS_SECRET no está configurada. Se omite el envío de estadísticas."
    );
    return;
  }

  void sendGlobalStats();
  statsInterval = setInterval(() => {
    void sendGlobalStats();
  }, 5 * 60 * 1000);
}

client.once("ready", (readyClient) => {
  console.log(`[DISCORD] Conectado como ${readyClient.user.tag}`);
  console.log(`[NEXUS BOT] Entorno: ${env.nodeEnv}`);
  startGlobalStatsReporting();
});

client.on("error", (error) => {
  console.error("[DISCORD] Error del cliente:", error);
});

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  if (statsInterval) clearInterval(statsInterval);

  console.log(`[NEXUS BOT] Recibida señal ${signal}. Cerrando...`);
  client.destroy();

  try {
    await closeDatabase();
    process.exit(0);
  } catch (error) {
    console.error("[NEXUS BOT] Error durante el cierre:", error);
    process.exit(1);
  }
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

async function start() {
  try {
    await connectDatabase();
    await client.login(env.discordToken);
  } catch (error) {
    console.error("[NEXUS BOT] No se pudo iniciar:", error);
    client.destroy();
    await closeDatabase().catch((closeError) => {
      console.error("[POSTGRESQL] Error al cerrar:", closeError);
    });
    process.exitCode = 1;
  }
}

void start();
