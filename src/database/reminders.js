import { pool } from "./database.js";

export async function initializeRemindersDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reminders_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      announcement_channel_id VARCHAR(20),
      staff_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      free_user_limit INTEGER NOT NULL DEFAULT 10,
      premium_user_limit INTEGER NOT NULL DEFAULT 50,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS reminders (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      delivery_type VARCHAR(12) NOT NULL DEFAULT 'personal' CHECK (delivery_type IN ('personal','channel')),
      channel_id VARCHAR(20),
      message TEXT NOT NULL CHECK (char_length(message) BETWEEN 1 AND 1000),
      due_at TIMESTAMPTZ NOT NULL,
      recurrence VARCHAR(10) NOT NULL DEFAULT 'none' CHECK (recurrence IN ('none','daily','weekly','monthly')),
      status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','cancelled','failed')),
      sent_at TIMESTAMPTZ,
      last_error VARCHAR(500),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK ((delivery_type='personal' AND channel_id IS NULL) OR (delivery_type='channel' AND channel_id IS NOT NULL))
    );
    CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(status,due_at);
    CREATE INDEX IF NOT EXISTS idx_reminders_user ON reminders(guild_id,user_id,status,due_at);
    CREATE INDEX IF NOT EXISTS idx_reminders_channel ON reminders(guild_id,channel_id,status);
  `);
}
