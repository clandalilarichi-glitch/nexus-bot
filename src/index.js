import { Client, GatewayIntentBits } from "discord.js";
import { env } from "./config/env.js";
import {
  closeDatabase,
  connectDatabase
} from "./database/database.js";
import { initializeDatabase } from "./database/schema.js";
import {
  markGuildAsLeft,
  registerGuild
} from "./database/guilds.js";

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

let isShuttingDown = false;

client.once("ready", async (readyClient) => {
  console.log(`[DISCORD] Conectado como ${readyClient.user.tag}`);
  console.log(`[NEXUS BOT] Entorno: ${env.nodeEnv}`);

  for (const guild of readyClient.guilds.cache.values()) {
    try {
      await registerGuild(guild);
    } catch (error) {
      console.error(
        `[GUILD] No se pudo sincronizar ${guild.name} (${guild.id}):`,
        error
      );
    }
  }

  console.log(
    `[GUILD] Sincronización completada: ${readyClient.guilds.cache.size} servidores.`
  );
});

client.on("guildCreate", async (guild) => {
  try {
    await registerGuild(guild);
  } catch (error) {
    console.error("[GUILD] Error al registrar nuevo servidor:", error);
  }
});

client.on("guildDelete", async (guild) => {
  try {
    await markGuildAsLeft(guild.id);
  } catch (error) {
    console.error("[GUILD] Error al registrar salida del servidor:", error);
  }
});

client.on("error", (error) => {
  console.error("[DISCORD] Error:", error);
});

async function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  console.log(`[NEXUS BOT] Cerrando por ${signal}...`);
  client.destroy();

  try {
    await closeDatabase();
    process.exit(0);
  } catch (error) {
    console.error("[NEXUS BOT] Error al cerrar:", error);
    process.exit(1);
  }
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

async function start() {
  try {
    await connectDatabase();
    await initializeDatabase();
    await client.login(env.discordToken);
  } catch (error) {
    console.error("[NEXUS BOT] No se pudo iniciar:", error);
    client.destroy();
    await closeDatabase().catch(console.error);
    process.exitCode = 1;
  }
}

void start();
