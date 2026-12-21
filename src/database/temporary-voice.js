import { pool } from "./database.js";
export async function initializeTemporaryVoiceDatabase(){
 await pool.query(`
 CREATE TABLE IF NOT EXISTS temporary_voice_settings(
  guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  lobby_channel_id VARCHAR(20),
  category_id VARCHAR(20),
  staff_role_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  control_updated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE TABLE IF NOT EXISTS temporary_voice_rooms(
  guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  channel_id VARCHAR(20) NOT NULL,
  owner_id VARCHAR(20) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(guild_id,channel_id)
 );
 CREATE INDEX IF NOT EXISTS idx_temporary_voice_owner ON temporary_voice_rooms(guild_id,owner_id);
 `);
}
