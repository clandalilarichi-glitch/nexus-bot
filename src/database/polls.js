import { pool } from "./database.js";

export async function initializePollsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS polls (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      creator_id VARCHAR(20) NOT NULL,
      question VARCHAR(1000) NOT NULL,
      options JSONB NOT NULL,
      multi_select BOOLEAN NOT NULL DEFAULT FALSE,
      anonymous BOOLEAN NOT NULL DEFAULT FALSE,
      channel_id VARCHAR(20),
      message_id VARCHAR(20),
      status VARCHAR(16) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active','closed','expired')),
      ends_at TIMESTAMPTZ NOT NULL,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_polls_active
      ON polls(guild_id,status,ends_at);
    CREATE INDEX IF NOT EXISTS idx_polls_history
      ON polls(guild_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS poll_votes (
      poll_id BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      option_index SMALLINT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY(poll_id,user_id,option_index)
    );
    CREATE INDEX IF NOT EXISTS idx_poll_votes_option
      ON poll_votes(poll_id,option_index);

    CREATE TABLE IF NOT EXISTS poll_events (
      id BIGSERIAL PRIMARY KEY,
      poll_id BIGINT NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(16) NOT NULL
        CHECK (event_type IN ('created','voted','changed','closed','expired')),
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_poll_events_history
      ON poll_events(poll_id,created_at ASC);
  `);
  console.log("[POSTGRESQL] Esquema de Encuestas preparado.");
}
