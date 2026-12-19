import { pool } from "./database.js";

export const DEFAULT_AFK_CONFIG = Object.freeze({
  enabled: false,
  notify_mentions: true,
  auto_clear_on_message: true,
  mention_message: "",
  return_message: ""
});

export async function initializeAfkDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS afk_status (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      reason VARCHAR(300) NOT NULL DEFAULT 'Sin motivo indicado',
      since TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_afk_status_guild_since
      ON afk_status(guild_id, since);
    CREATE TABLE IF NOT EXISTS afk_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      config JSONB NOT NULL DEFAULT '{"enabled":false,"notify_mentions":true,"auto_clear_on_message":true}'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

const AFK_CONFIG_CACHE_TTL_MS = 5_000;
const afkConfigCache = new Map();

export async function getAfkConfig(guildId) {
  const cached = afkConfigCache.get(guildId);
  if (cached && Date.now() - cached.cachedAt < AFK_CONFIG_CACHE_TTL_MS) {
    return cached.config;
  }

  const result = await pool.query(
    `SELECT afk_settings.config, COALESCE(guild_settings.premium_status, 'free') AS premium_status
     FROM guilds
     LEFT JOIN afk_settings ON afk_settings.guild_id = guilds.id
     LEFT JOIN guild_settings ON guild_settings.guild_id = guilds.id
     WHERE guilds.id = $1`,
    [guildId]
  );
  const row = result.rows[0] || {};
  const config = {
    ...DEFAULT_AFK_CONFIG,
    ...(row.config || {}),
    isPremium: row.premium_status === "premium_permanent"
  };
  afkConfigCache.set(guildId, { config, cachedAt: Date.now() });
  return config;
}

export async function applyAfkControlConfig(guildId, config, updatedAt) {
  const result = await pool.query(
    `INSERT INTO afk_settings (guild_id, config, control_updated_at, updated_at)
     VALUES ($1, $2::JSONB, $3::TIMESTAMPTZ, NOW())
     ON CONFLICT (guild_id) DO UPDATE
       SET config = EXCLUDED.config,
           control_updated_at = EXCLUDED.control_updated_at,
           updated_at = NOW()
     WHERE afk_settings.control_updated_at IS NULL
        OR afk_settings.control_updated_at < EXCLUDED.control_updated_at
     RETURNING guild_id`,
    [guildId, JSON.stringify({ ...DEFAULT_AFK_CONFIG, ...config }), updatedAt]
  );
  if (result.rowCount > 0) afkConfigCache.delete(guildId);
  return result.rowCount > 0;
}
