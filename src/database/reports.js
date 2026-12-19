import { pool } from "./database.js";

export async function initializeReportsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS member_reports (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      reporter_id VARCHAR(20) NOT NULL,
      target_user_id VARCHAR(20),
      message_url TEXT,
      category VARCHAR(50) NOT NULL,
      reason VARCHAR(1000) NOT NULL,
      evidence_url TEXT,
      status VARCHAR(16) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open','claimed','resolved','dismissed')),
      assigned_to VARCHAR(20),
      resolution_reason VARCHAR(1000),
      report_channel_id VARCHAR(20),
      report_message_id VARCHAR(20),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      resolved_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_member_reports_queue
      ON member_reports(guild_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_member_reports_reporter
      ON member_reports(guild_id, reporter_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_member_reports_target
      ON member_reports(guild_id, target_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS member_report_events (
      id BIGSERIAL PRIMARY KEY,
      report_id BIGINT NOT NULL REFERENCES member_reports(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(24) NOT NULL
        CHECK (event_type IN ('created','claimed','resolved','dismissed')),
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_member_report_events_history
      ON member_report_events(report_id, created_at ASC);
  `);
  console.log("[POSTGRESQL] Esquema de Reportes preparado.");
}
