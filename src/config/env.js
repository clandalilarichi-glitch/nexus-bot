import "dotenv/config";

const requiredVariables = [
  "DISCORD_TOKEN",
  "CLIENT_ID",
  "DATABASE_URL"
];

const missingVariables = requiredVariables.filter(
  (name) => !process.env[name]?.trim()
);

if (missingVariables.length > 0) {
  throw new Error(
    `Faltan variables obligatorias: ${missingVariables.join(", ")}`
  );
}

export const env = Object.freeze({
  discordToken: process.env.DISCORD_TOKEN.trim(),
  clientId: process.env.CLIENT_ID.trim(),
  databaseUrl: process.env.DATABASE_URL.trim(),
  controlStatsUrl: process.env.CONTROL_STATS_URL?.trim() || "",
  controlPremiumEntitlementsUrl: process.env.CONTROL_PREMIUM_ENTITLEMENTS_URL?.trim() || "https://nexus-control-eot.pages.dev/api/internal/premium-entitlements",
  botStatsSecret: process.env.BOT_STATS_SECRET?.trim() || "",
  defaultLanguage: process.env.DEFAULT_LANGUAGE?.trim() || "es",
  defaultTimezone: process.env.DEFAULT_TIMEZONE?.trim() || "Europe/Madrid",
  nodeEnv: process.env.NODE_ENV?.trim() || "production",
  lavalinkHost: process.env.LAVALINK_HOST?.trim() || "",
  lavalinkPort: Number(process.env.LAVALINK_PORT || 2333),
  lavalinkPassword: process.env.LAVALINK_PASSWORD?.trim() || "",
  lavalinkSecure: process.env.LAVALINK_SECURE?.trim().toLowerCase() === "true",
  lavalinkClientName: process.env.LAVALINK_CLIENT_NAME?.trim() || "NEXUS-BOT/1.0",
  controlMusicConfigUrl: process.env.CONTROL_MUSIC_CONFIG_URL?.trim() || "https://nexus-control-eot.pages.dev/api/internal/music-config",
  controlRadioFmConfigUrl: process.env.CONTROL_RADIO_FM_CONFIG_URL?.trim() || "https://nexus-control-eot.pages.dev/api/internal/radio-fm-config"
});
