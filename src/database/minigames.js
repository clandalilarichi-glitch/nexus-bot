import { pool } from "./database.js";

export async function initializeMinigamesDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS minigame_sessions (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      game_type VARCHAR(24) NOT NULL
        CHECK (game_type IN ('dice','rps','guess','trivia','calculation')),
      payload JSONB NOT NULL DEFAULT '{}'::JSONB,
      result JSONB NOT NULL DEFAULT '{}'::JSONB,
      status VARCHAR(16) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active','completed','expired')),
      channel_id VARCHAR(20),
      message_id VARCHAR(20),
      reward_coins INTEGER NOT NULL DEFAULT 0,
      reward_xp INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_minigame_sessions_daily
      ON minigame_sessions(guild_id,user_id,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_minigame_sessions_leaderboard
      ON minigame_sessions(guild_id,status,reward_coins DESC,reward_xp DESC);
    CREATE INDEX IF NOT EXISTS idx_minigame_sessions_expiration
      ON minigame_sessions(status,expires_at);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_minigame_one_active_per_user
      ON minigame_sessions(guild_id,user_id)
      WHERE status='active';

    CREATE TABLE IF NOT EXISTS minigame_events (
      id BIGSERIAL PRIMARY KEY,
      session_id BIGINT NOT NULL REFERENCES minigame_sessions(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(16) NOT NULL
        CHECK (event_type IN ('created','completed','expired')),
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_minigame_events_history
      ON minigame_events(session_id,created_at ASC);
  `);
  console.log("[POSTGRESQL] Esquema de Minijuegos preparado.");
}
