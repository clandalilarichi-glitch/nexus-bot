import { pool } from "./database.js";

export async function initializeGiveawaysDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS giveaways_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      announcement_channel_id VARCHAR(20),
      staff_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      premium_options JSONB NOT NULL DEFAULT '{}'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS giveaways (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      channel_id VARCHAR(20) NOT NULL,
      message_id VARCHAR(20),
      prize VARCHAR(200) NOT NULL,
      description VARCHAR(1000) NOT NULL DEFAULT '',
      winner_count SMALLINT NOT NULL DEFAULT 1 CHECK (winner_count BETWEEN 1 AND 10),
      status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled','no_entries')),
      ends_at TIMESTAMPTZ NOT NULL,
      created_by VARCHAR(20) NOT NULL,
      required_role_id VARCHAR(20),
      min_account_age_days SMALLINT NOT NULL DEFAULT 0 CHECK (min_account_age_days BETWEEN 0 AND 3650),
      min_server_age_days SMALLINT NOT NULL DEFAULT 0 CHECK (min_server_age_days BETWEEN 0 AND 3650),
      winners JSONB NOT NULL DEFAULT '[]'::JSONB,
      previous_winners JSONB NOT NULL DEFAULT '[]'::JSONB,
      closed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS giveaway_entries (
      giveaway_id BIGINT NOT NULL REFERENCES giveaways(id) ON DELETE CASCADE,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (giveaway_id,user_id)
    );

    CREATE TABLE IF NOT EXISTS giveaway_events (
      id BIGSERIAL PRIMARY KEY,
      giveaway_id BIGINT NOT NULL REFERENCES giveaways(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(30) NOT NULL,
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_giveaways_due ON giveaways(status,ends_at);
    CREATE INDEX IF NOT EXISTS idx_giveaways_guild_status ON giveaways(guild_id,status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_giveaway_entries_user ON giveaway_entries(guild_id,user_id);
  `);
}
