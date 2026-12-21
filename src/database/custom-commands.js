import { pool } from "./database.js";

export async function initializeCustomCommandsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS custom_commands_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      commands JSONB NOT NULL DEFAULT '[]'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS custom_commands_cooldowns (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      command_key VARCHAR(32) NOT NULL,
      user_id VARCHAR(20) NOT NULL,
      last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,command_key,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_custom_commands_cooldowns_last_used
      ON custom_commands_cooldowns(last_used_at);
    CREATE TABLE IF NOT EXISTS custom_commands_usage (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      command_key VARCHAR(32) NOT NULL,
      used_count BIGINT NOT NULL DEFAULT 0,
      last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,command_key)
    );
  `);
  console.log("[COMANDOS PERSONALIZADOS] Base de datos preparada.");
}
