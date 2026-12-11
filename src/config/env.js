import "dotenv/config";

const requiredVariables = ["DISCORD_TOKEN", "CLIENT_ID", "DATABASE_URL"];

const missingVariables = requiredVariables.filter((name) => {
  return !process.env[name]?.trim();
});

if (missingVariables.length > 0) {
  throw new Error(
    `Faltan variables de entorno obligatorias: ${missingVariables.join(", ")}. Revisa la configuración del entorno.`
  );
}

export const env = Object.freeze({
  discordToken: process.env.DISCORD_TOKEN.trim(),
  clientId: process.env.CLIENT_ID.trim(),
  databaseUrl: process.env.DATABASE_URL.trim(),
  botStatsSecret: process.env.BOT_STATS_SECRET?.trim() || "",
  controlStatsUrl:
    process.env.NEXUS_CONTROL_STATS_URL?.trim() ||
    "https://nexus-control-eot.pages.dev/api/internal/bot-stats",
  defaultLanguage: process.env.DEFAULT_LANGUAGE?.trim() || "es",
  defaultTimezone: process.env.DEFAULT_TIMEZONE?.trim() || "Europe/Madrid",
  nodeEnv: process.env.NODE_ENV?.trim() || "development"
});
