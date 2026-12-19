import { pool } from "./database.js";

export async function initializeSuggestionsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS suggestions (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      author_id VARCHAR(20) NOT NULL,
      category VARCHAR(50) NOT NULL DEFAULT 'general',
      content VARCHAR(2000) NOT NULL,
      is_anonymous BOOLEAN NOT NULL DEFAULT FALSE,
      status VARCHAR(16) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','review','accepted','rejected','implemented','closed')),
      channel_id VARCHAR(20),
      message_id VARCHAR(20),
      decision_reason VARCHAR(1000),
      decided_by VARCHAR(20),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ
    );

    ALTER TABLE suggestions ADD COLUMN IF NOT EXISTS is_anonymous BOOLEAN NOT NULL DEFAULT FALSE;

    CREATE INDEX IF NOT EXISTS idx_suggestions_queue
      ON suggestions(guild_id,status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_suggestions_author
      ON suggestions(guild_id,author_id,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_suggestions_category
      ON suggestions(guild_id,category,created_at DESC);

    CREATE TABLE IF NOT EXISTS suggestion_votes (
      suggestion_id BIGINT NOT NULL REFERENCES suggestions(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      vote SMALLINT NOT NULL CHECK (vote IN (-1,1)),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (suggestion_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_suggestion_votes_score
      ON suggestion_votes(suggestion_id,vote);

    CREATE TABLE IF NOT EXISTS suggestion_events (
      id BIGSERIAL PRIMARY KEY,
      suggestion_id BIGINT NOT NULL REFERENCES suggestions(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(24) NOT NULL
        CHECK (event_type IN ('created','voted','review','accepted','rejected','implemented','closed')),
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_suggestion_events_history
      ON suggestion_events(suggestion_id,created_at ASC);
  `);
  console.log("[POSTGRESQL] Esquema de Sugerencias preparado.");
}
