import { pool } from "./database.js";

export async function initializeConfessionsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS confessions (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      author_id VARCHAR(20) NOT NULL,
      content VARCHAR(4000) NOT NULL,
      content_hash CHAR(64) NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','published','rejected')),
      review_channel_id VARCHAR(20),
      review_message_id VARCHAR(20),
      published_channel_id VARCHAR(20),
      published_message_id VARCHAR(20),
      rejection_reason VARCHAR(1000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      published_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_confessions_review_queue
      ON confessions(guild_id,status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_confessions_author
      ON confessions(guild_id,author_id,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_confessions_duplicate
      ON confessions(guild_id,content_hash,created_at DESC);

    CREATE TABLE IF NOT EXISTS confession_events (
      id BIGSERIAL PRIMARY KEY,
      confession_id BIGINT NOT NULL REFERENCES confessions(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(16) NOT NULL
        CHECK (event_type IN ('submitted','published','rejected')),
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_confession_events_history
      ON confession_events(confession_id,created_at ASC);
  `);
  console.log("[POSTGRESQL] Esquema de Confesiones preparado.");
}
