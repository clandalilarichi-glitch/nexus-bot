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

const defaultLavalinkNodes = [
  {
    // Public Lavalink 4.2.2 node; DAVE support is checked at runtime.
    identifier: "nazha-v4",
    host: "lavalink.nazha.online",
    port: 443,
    password: "nazhafreelava",
    secure: true
  },
  {
    // Public Lavalink 4.2.1 node; DAVE support is checked at runtime.
    identifier: "vinster-v4",
    host: "freelavalinkvinster.in",
    port: 443,
    password: "youshallnotpass",
    secure: true
  },
  {
    // TriniumHost public Lavalink v4 SSL node.
    identifier: "triniumhost-v4-ssl",
    host: "lavalink-v4.triniumhost.com",
    port: 443,
    password: "free",
    secure: true
  },
  {
    // Serenetia public Lavalink v4 node; use the credential currently listed by its provider.
    identifier: "serenetia-v4",
    host: "lavalinkv4.serenetia.com",
    port: 443,
    password: "https://seretia.link/discord",
    secure: true
  },
  {
    // TriniumHost public Lavalink v4 non-SSL fallback.
    identifier: "triniumhost-v4",
    host: "lavalink.triniumhost.com",
    port: 4333,
    password: "free",
    secure: false
  }
];

function mergeLavalinkFallbacks(primaryNodes) {
  const seen = new Set();
  return [...primaryNodes, ...defaultLavalinkNodes].filter(node => {
    const key = `${String(node.host).toLowerCase()}:${Number(node.port)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function resolveLavalinkNodes() {
  const configuredNodes = process.env.LAVALINK_NODES?.trim();
  if (configuredNodes) {
    let parsed;
    try {
      parsed = JSON.parse(configuredNodes);
    } catch {
      throw new Error("LAVALINK_NODES debe ser un JSON válido con una lista de nodos Lavalink.");
    }
    if (!Array.isArray(parsed) || parsed.length === 0) {
      throw new Error("LAVALINK_NODES debe contener al menos un nodo.");
    }
    const customNodes = parsed.map((node, index) => {
      const host = String(node.host ?? "").trim();
      const password = String(node.password ?? "").trim();
      const port = Number(node.port ?? 443);
      if (!host || !password || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`El nodo Lavalink número ${index + 1} tiene datos incompletos.`);
      }
      return {
        identifier: String(node.identifier ?? `custom-${index + 1}`),
        host,
        port,
        password,
        secure: node.secure !== false
      };
    });
    // An explicit LAVALINK_NODES list is authoritative; do not append failed defaults.
    return customNodes;
  }

  const legacyHost = process.env.LAVALINK_HOST?.trim();
  if (legacyHost) {
    const legacyNodes = [{
      identifier: "legacy-custom",
      host: legacyHost,
      port: Number(process.env.LAVALINK_PORT || 443),
      password: process.env.LAVALINK_PASSWORD?.trim() || "",
      secure: process.env.LAVALINK_SECURE
        ? process.env.LAVALINK_SECURE.trim().toLowerCase() === "true"
        : true
    }].filter(node => node.password);
    return mergeLavalinkFallbacks(legacyNodes);
  }

  return defaultLavalinkNodes;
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
  aiApiKey: process.env.AI_API_KEY?.trim() || "",
  aiModel: process.env.AI_MODEL?.trim() || "",
  aiApiUrl: process.env.AI_API_URL?.trim() || "https://api.openai.com/v1/chat/completions",
  nodeEnv: process.env.NODE_ENV?.trim() || "production",
  nexusOfficialGuildId: process.env.NEXUS_OFFICIAL_GUILD_ID?.trim() || "",
  lavalinkNodes: resolveLavalinkNodes(),
  lavalinkClientName: process.env.LAVALINK_CLIENT_NAME?.trim() || "NEXUS-BOT/1.0",
  controlMusicConfigUrl: process.env.CONTROL_MUSIC_CONFIG_URL?.trim() || "https://nexus-control-eot.pages.dev/api/internal/music-config",
  controlRadioFmConfigUrl: process.env.CONTROL_RADIO_FM_CONFIG_URL?.trim() || "https://nexus-control-eot.pages.dev/api/internal/radio-fm-config",
  staffStatisticsConfigUrl: process.env.CONTROL_STAFF_STATISTICS_CONFIG_URL?.trim() || "https://nexus-control-eot.pages.dev/api/internal/staff-statistics-config",
  starboardConfigUrl: process.env.CONTROL_STARBOARD_CONFIG_URL?.trim() || "https://nexus-control-eot.pages.dev/api/internal/starboard-config",
  temporaryVoiceConfigUrl: process.env.CONTROL_TEMPORARY_VOICE_CONFIG_URL?.trim() || "https://nexus-control-eot.pages.dev/api/internal/temporary-voice-config",
  translationConfigUrl: process.env.CONTROL_TRANSLATION_CONFIG_URL?.trim() || "https://nexus-control-eot.pages.dev/api/internal/translation-config"
});