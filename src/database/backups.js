import { pool } from "./database.js";

export async function initializeBackupsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guild_backups (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      created_by VARCHAR(20) NOT NULL,
      label VARCHAR(80) NOT NULL DEFAULT 'Copia manual',
      snapshot JSONB NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_guild_backups_guild_created
      ON guild_backups(guild_id, created_at DESC);
  `);
  console.log("[COPIAS] Almacenamiento de copias preparado.");
}
