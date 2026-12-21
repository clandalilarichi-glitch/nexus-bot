import { pool } from "./database.js";

export async function initializeStarboardDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS starboard_messages (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      source_message_id VARCHAR(20) NOT NULL,
      source_channel_id VARCHAR(20) NOT NULL,
      starboard_message_id VARCHAR(20),
      star_count INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, source_message_id)
    );
    CREATE INDEX IF NOT EXISTS idx_starboard_messages_channel
      ON starboard_messages(guild_id, source_channel_id, updated_at DESC);
  `);
}
