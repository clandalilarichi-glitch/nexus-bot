import { pool } from "./database.js";

export async function initializeAlliancesDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS alliances_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      request_channel_id VARCHAR(20),
      review_channel_id VARCHAR(20),
      announcement_channel_id VARCHAR(20),
      staff_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      embed_config JSONB NOT NULL DEFAULT '{}'::JSONB,
      panel_message_id VARCHAR(20),
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS alliances_applications (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      requester_id VARCHAR(20) NOT NULL,
      server_name VARCHAR(100) NOT NULL,
      target_guild_id VARCHAR(20),
      invite_url TEXT NOT NULL,
      representative_user_id VARCHAR(20) NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','active','rejected')),
      reviewed_by VARCHAR(20),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE alliances_applications ADD COLUMN IF NOT EXISTS representative_accepted BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE alliances_applications ADD COLUMN IF NOT EXISTS staff_approved BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE alliances_applications ADD COLUMN IF NOT EXISTS target_bot_installed BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE alliances_applications ADD COLUMN IF NOT EXISTS target_staff_approved BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE alliances_applications ADD COLUMN IF NOT EXISTS end_reason TEXT;
    ALTER TABLE alliances_applications ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;
    ALTER TABLE alliances_applications DROP CONSTRAINT IF EXISTS alliances_applications_status_check;
    ALTER TABLE alliances_applications ADD CONSTRAINT alliances_applications_status_check CHECK (status IN ('pending','active','rejected','ended'));
    CREATE INDEX IF NOT EXISTS idx_alliances_applications_pending
      ON alliances_applications(guild_id,status,created_at DESC);
    CREATE TABLE IF NOT EXISTS alliances_events (
      id BIGSERIAL PRIMARY KEY,
      application_id BIGINT NOT NULL REFERENCES alliances_applications(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(40) NOT NULL,
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}
