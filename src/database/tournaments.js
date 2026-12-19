import { pool } from "./database.js";

export async function initializeTournamentsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS tournaments_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      registration_channel_id VARCHAR(20),
      announcement_channel_id VARCHAR(20),
      staff_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      premium_options JSONB NOT NULL DEFAULT '{}'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS tournaments (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      title VARCHAR(120) NOT NULL,
      description VARCHAR(1000) NOT NULL DEFAULT '',
      game VARCHAR(80) NOT NULL DEFAULT '',
      format VARCHAR(24) NOT NULL CHECK (format IN ('single_elimination','round_robin')),
      status VARCHAR(24) NOT NULL DEFAULT 'registration'
        CHECK (status IN ('registration','in_progress','completed','cancelled')),
      max_participants INTEGER NOT NULL CHECK (max_participants BETWEEN 2 AND 64),
      prize_text VARCHAR(500) NOT NULL DEFAULT '',
      created_by VARCHAR(20) NOT NULL,
      starts_at TIMESTAMPTZ,
      registration_message_id VARCHAR(20),
      registration_channel_id VARCHAR(20),
      winner_user_id VARCHAR(20),
      metadata JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      finished_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS tournament_participants (
      id BIGSERIAL PRIMARY KEY,
      tournament_id BIGINT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      display_name VARCHAR(100) NOT NULL,
      seed INTEGER,
      status VARCHAR(20) NOT NULL DEFAULT 'registered'
        CHECK (status IN ('registered','active','eliminated','winner','withdrawn')),
      registered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(tournament_id,user_id)
    );

    CREATE TABLE IF NOT EXISTS tournament_matches (
      id BIGSERIAL PRIMARY KEY,
      tournament_id BIGINT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      round_number INTEGER NOT NULL CHECK (round_number > 0),
      match_number INTEGER NOT NULL CHECK (match_number > 0),
      participant_a_id BIGINT REFERENCES tournament_participants(id) ON DELETE SET NULL,
      participant_b_id BIGINT REFERENCES tournament_participants(id) ON DELETE SET NULL,
      score_a INTEGER,
      score_b INTEGER,
      winner_participant_id BIGINT REFERENCES tournament_participants(id) ON DELETE SET NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','reported','confirmed','bye','cancelled')),
      reported_by VARCHAR(20),
      confirmed_by VARCHAR(20),
      scheduled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(tournament_id,round_number,match_number)
    );

    CREATE TABLE IF NOT EXISTS tournament_events (
      id BIGSERIAL PRIMARY KEY,
      tournament_id BIGINT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(40) NOT NULL,
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_tournaments_guild_status ON tournaments(guild_id,status,created_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tournaments_one_active_per_guild
      ON tournaments(guild_id) WHERE status IN ('registration','in_progress');
    CREATE INDEX IF NOT EXISTS idx_tournament_participants_user ON tournament_participants(user_id,tournament_id);
    CREATE INDEX IF NOT EXISTS idx_tournament_matches_status ON tournament_matches(tournament_id,status,round_number,match_number);
  `);
}
