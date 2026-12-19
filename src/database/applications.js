import { pool } from "./database.js";

export async function initializeApplicationsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS applications (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      position_id VARCHAR(64) NOT NULL,
      position_name VARCHAR(80) NOT NULL,
      assigned_role_id VARCHAR(20),
      channel_id VARCHAR(20) NOT NULL UNIQUE,
      application_message_id VARCHAR(20),
      answers JSONB NOT NULL DEFAULT '[]'::JSONB,
      status VARCHAR(16) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open','claimed','interview','accepted','rejected','closed')),
      assigned_to VARCHAR(20),
      decision_reason VARCHAR(1000),
      interview_at TIMESTAMPTZ,
      interview_note VARCHAR(1000),
      interview_reminder_at TIMESTAMPTZ,
      interview_reminder_sent BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ
    );

    ALTER TABLE applications ADD COLUMN IF NOT EXISTS application_message_id VARCHAR(20);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_applications_one_active_per_position
      ON applications(guild_id,user_id,position_id)
      WHERE status IN ('open','claimed','interview');
    CREATE INDEX IF NOT EXISTS idx_applications_history
      ON applications(guild_id,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_applications_queue
      ON applications(guild_id,status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_applications_interview_reminders
      ON applications(status,interview_reminder_at)
      WHERE interview_reminder_sent=FALSE;

    CREATE TABLE IF NOT EXISTS application_events (
      id BIGSERIAL PRIMARY KEY,
      application_id BIGINT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(24) NOT NULL
        CHECK (event_type IN ('created','claimed','interview','accepted','rejected','closed')),
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_application_events_history
      ON application_events(application_id,created_at ASC);
  `);
  console.log("[POSTGRESQL] Esquema de Postulaciones preparado.");
}
