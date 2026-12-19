import { pool } from "./database.js";

export const DEFAULT_AFK_CONFIG = Object.freeze({
  enabled: false,
  notify_mentions: true,
  auto_clear_on_message: true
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
      config JSONB NOT NULL DEFAULT '{\"enabled\":false,\"notify_mentions\":true,\"auto_clear_on_message\":true}'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

export async function getAfkConfig(guildId) {
  const result = await pool.query("SELECT config FROM afk_settings WHERE guild_id = $1", [guildId]);
  return { ...DEFAULT_AFK_CONFIG, ...(result.rows[0]?.config || {}) };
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
  return result.rowCount > 0;
}
