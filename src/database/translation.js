import { pool } from "./database.js";
export async function initializeTranslationDatabase(){
 await pool.query(`
 CREATE TABLE IF NOT EXISTS translation_settings(
  guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  control_updated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE TABLE IF NOT EXISTS translation_preferences(
  guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id VARCHAR(20) NOT NULL,
  language VARCHAR(8) NOT NULL CHECK(language IN ('es','en','fr','de','it','pt')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(guild_id,user_id)
 );
 CREATE TABLE IF NOT EXISTS translation_usage(
  guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
  user_id VARCHAR(20) NOT NULL,
  usage_date DATE NOT NULL DEFAULT CURRENT_DATE,
  count INTEGER NOT NULL DEFAULT 0 CHECK(count>=0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(guild_id,user_id,usage_date)
 );
 CREATE INDEX IF NOT EXISTS idx_translation_usage_date ON translation_usage(usage_date);
 `);
}
