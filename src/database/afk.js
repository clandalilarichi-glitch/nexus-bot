import { pool } from "./database.js";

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
  `);
}
