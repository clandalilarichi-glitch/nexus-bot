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
    CREATE TABLE IF NOT EXISTS backups_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      scheduled_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      interval_hours INTEGER NOT NULL DEFAULT 24 CHECK (interval_hours IN (24,168)),
      retention_count INTEGER NOT NULL DEFAULT 5 CHECK (retention_count IN (5,10,20)),
      control_updated_at TIMESTAMPTZ,
      next_run_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
  console.log("[COPIAS] Almacenamiento de copias preparado.");
}
