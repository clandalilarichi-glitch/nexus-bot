import { pool } from "./database.js";

export async function initializeBoostersDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS booster_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      announcement_channel_id VARCHAR(20),
      benefits_channel_id VARCHAR(20),
      booster_role_id VARCHAR(20),
      boost_start_message TEXT NOT NULL DEFAULT '¡Gracias {user} por impulsar {server}! Ahora tenemos {boost_count} boosts.',
      boost_end_message TEXT NOT NULL DEFAULT 'Gracias por haber impulsado {server}, {user}. ¡Esperamos verte pronto de nuevo!',
      premium_rewards_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      reward_coins INTEGER NOT NULL DEFAULT 0 CHECK (reward_coins BETWEEN 0 AND 1000000),
      reward_xp INTEGER NOT NULL DEFAULT 0 CHECK (reward_xp BETWEEN 0 AND 1000000),
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE booster_settings ADD COLUMN IF NOT EXISTS booster_role_id VARCHAR(20);
    CREATE TABLE IF NOT EXISTS booster_members (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      active BOOLEAN NOT NULL DEFAULT FALSE,
      boost_started_at TIMESTAMPTZ,
      first_boosted_at TIMESTAMPTZ,
      last_boosted_at TIMESTAMPTZ,
      total_boosts INTEGER NOT NULL DEFAULT 0 CHECK (total_boosts >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_booster_members_active ON booster_members(guild_id,active,total_boosts DESC);
    CREATE TABLE IF NOT EXISTS booster_events (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      event_type VARCHAR(12) NOT NULL CHECK (event_type IN ('started','ended')),
      boost_started_at TIMESTAMPTZ NOT NULL,
      coins_awarded INTEGER NOT NULL DEFAULT 0,
      xp_awarded INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE(guild_id,user_id,event_type,boost_started_at)
    );
    CREATE INDEX IF NOT EXISTS idx_booster_events_guild_created ON booster_events(guild_id,created_at DESC);
  `);
}
