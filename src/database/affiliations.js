import { pool } from "./database.js";

export async function initializeAffiliationsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS affiliations_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      request_channel_id VARCHAR(20),
      review_channel_id VARCHAR(20),
      announcement_channel_id VARCHAR(20),
      staff_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      embed_config JSONB NOT NULL DEFAULT '{}'::JSONB,
      panel_message_id VARCHAR(20),
      premium_options JSONB NOT NULL DEFAULT '{}'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS affiliations_applications (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      requester_id VARCHAR(20) NOT NULL,
      server_name VARCHAR(100) NOT NULL,
      invite_url TEXT NOT NULL,
      representative_user_id VARCHAR(20) NOT NULL,
      server_id VARCHAR(20),
      proposal TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending','approved','rejected','closed')),
      reviewed_by VARCHAR(20),
      requires_partner_approval BOOLEAN NOT NULL DEFAULT FALSE,
      requester_approved_by VARCHAR(20),
      partner_approved_by VARCHAR(20),
      requester_review_message_id VARCHAR(20),
      partner_review_message_id VARCHAR(20),
      last_reminder_at TIMESTAMPTZ,
      end_reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ
    );
    ALTER TABLE affiliations_applications ADD COLUMN IF NOT EXISTS requires_partner_approval BOOLEAN NOT NULL DEFAULT FALSE;
    ALTER TABLE affiliations_applications ADD COLUMN IF NOT EXISTS requester_approved_by VARCHAR(20);
    ALTER TABLE affiliations_applications ADD COLUMN IF NOT EXISTS partner_approved_by VARCHAR(20);
    ALTER TABLE affiliations_applications ADD COLUMN IF NOT EXISTS requester_review_message_id VARCHAR(20);
    ALTER TABLE affiliations_applications ADD COLUMN IF NOT EXISTS partner_review_message_id VARCHAR(20);
    ALTER TABLE affiliations_applications ADD COLUMN IF NOT EXISTS last_reminder_at TIMESTAMPTZ;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_affiliations_one_pending_per_guild ON affiliations_applications(guild_id) WHERE status='pending';
    CREATE INDEX IF NOT EXISTS idx_affiliations_guild_status
      ON affiliations_applications(guild_id,status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_affiliations_cooldown
      ON affiliations_applications(guild_id,created_at DESC);
    CREATE TABLE IF NOT EXISTS affiliations_events (
      id BIGSERIAL PRIMARY KEY,
      application_id BIGINT NOT NULL REFERENCES affiliations_applications(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(40) NOT NULL,
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}
