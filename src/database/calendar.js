import { pool } from "./database.js";

export async function initializeCalendarDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS calendar_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      announcement_channel_id VARCHAR(20),
      staff_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      premium_options JSONB NOT NULL DEFAULT '{}'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS calendar_events (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      channel_id VARCHAR(20) NOT NULL,
      message_id VARCHAR(20),
      title VARCHAR(180) NOT NULL,
      description VARCHAR(1500) NOT NULL DEFAULT '',
      starts_at TIMESTAMPTZ NOT NULL,
      ends_at TIMESTAMPTZ NOT NULL,
      created_by VARCHAR(20) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled','started','completed','cancelled')),
      capacity INTEGER CHECK (capacity IS NULL OR capacity BETWEEN 1 AND 10000),
      reminder_sent_at TIMESTAMPTZ,
      started_at TIMESTAMPTZ,
      started_message_updated_at TIMESTAMPTZ,
      start_announcement_sent_at TIMESTAMPTZ,
      completed_message_updated_at TIMESTAMPTZ,
      cancelled_at TIMESTAMPTZ,
      cancel_reason VARCHAR(500),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (ends_at > starts_at)
    );
    ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS started_message_updated_at TIMESTAMPTZ;
    ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS start_announcement_sent_at TIMESTAMPTZ;
    ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS completed_message_updated_at TIMESTAMPTZ;

    CREATE TABLE IF NOT EXISTS calendar_event_rsvps (
      event_id BIGINT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'going' CHECK (status IN ('going','maybe')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (event_id,user_id)
    );
    CREATE TABLE IF NOT EXISTS calendar_event_logs (
      id BIGSERIAL PRIMARY KEY,
      event_id BIGINT NOT NULL REFERENCES calendar_events(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      action VARCHAR(30) NOT NULL,
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_calendar_events_due ON calendar_events(status,starts_at);
    CREATE INDEX IF NOT EXISTS idx_calendar_events_guild ON calendar_events(guild_id,status,starts_at);
    CREATE INDEX IF NOT EXISTS idx_calendar_rsvps_guild_user ON calendar_event_rsvps(guild_id,user_id);
  `);
}
