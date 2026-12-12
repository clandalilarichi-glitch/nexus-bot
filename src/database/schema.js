import { pool } from "./database.js";

export async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS guilds (
      id VARCHAR(20) PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      owner_id VARCHAR(20),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS guild_settings (
      guild_id VARCHAR(20) PRIMARY KEY
        REFERENCES guilds(id) ON DELETE CASCADE,
      language VARCHAR(10) NOT NULL DEFAULT 'es',
      timezone VARCHAR(60) NOT NULL DEFAULT 'Europe/Madrid',
      premium_status VARCHAR(20) NOT NULL DEFAULT 'free',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS module_settings (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL
        REFERENCES guilds(id) ON DELETE CASCADE,
      module_key VARCHAR(60) NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      settings JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (guild_id, module_key)
    );

    CREATE INDEX IF NOT EXISTS idx_module_settings_guild
      ON module_settings(guild_id);
  `);

  console.log("[POSTGRESQL] Esquema inicial preparado.");
}
