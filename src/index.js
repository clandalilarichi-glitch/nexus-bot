import { Client, GatewayIntentBits } from "discord.js";
import { env } from "./config/env.js";
import { closeDatabase, connectDatabase } from "./database/database.js";
import {
  startGlobalStatsReporting,
  stopGlobalStatsReporting
} from "./services/global-stats.js";

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

let isShuttingDown = false;

client.once("ready", (readyClient) => {
  console.log(`[DISCORD] Conectado como ${readyClient.user.tag}`);
  console.log(`[NEXUS BOT] Entorno: ${env.nodeEnv}`);
  startGlobalStatsReporting(client);
});

client.on("error", (error) => {
  console.error("[DISCORD] Error del cliente:", error);
});

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  stopGlobalStatsReporting();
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
