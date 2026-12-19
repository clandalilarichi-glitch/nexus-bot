import { pool } from "./database.js";

export async function initializeAudioDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS music_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      max_playlist_tracks INTEGER NOT NULL DEFAULT 100 CHECK (max_playlist_tracks BETWEEN 1 AND 500),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS radio_fm_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      always_on BOOLEAN NOT NULL DEFAULT FALSE,
      station_id BIGINT,
      voice_channel_id VARCHAR(20),
      text_channel_id VARCHAR(20),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE radio_fm_settings ADD COLUMN IF NOT EXISTS always_on BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE radio_fm_settings ADD COLUMN IF NOT EXISTS station_id BIGINT;
    ALTER TABLE radio_fm_settings ADD COLUMN IF NOT EXISTS voice_channel_id VARCHAR(20);
    ALTER TABLE radio_fm_settings ADD COLUMN IF NOT EXISTS text_channel_id VARCHAR(20);

    CREATE TABLE IF NOT EXISTS radio_fm_stations (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      name VARCHAR(80) NOT NULL,
      stream_url TEXT NOT NULL,
      added_by VARCHAR(20) NOT NULL,
      source VARCHAR(12) NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'control')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (guild_id, name)
    );

    ALTER TABLE radio_fm_stations ADD COLUMN IF NOT EXISTS source VARCHAR(12) NOT NULL DEFAULT 'manual';

    CREATE INDEX IF NOT EXISTS idx_radio_fm_stations_guild
      ON radio_fm_stations(guild_id, name);

    CREATE TABLE IF NOT EXISTS radio_fm_favorites (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      station_id BIGINT NOT NULL REFERENCES radio_fm_stations(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id, station_id)
    );
  `);
  console.log("[AUDIO] Tablas de Música y Radio FM preparadas.");
}
