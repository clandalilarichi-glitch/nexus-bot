import { pool } from "./database.js";

export async function initializeBirthdaysDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS birthdays_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      channel_id VARCHAR(20),
      role_id VARCHAR(20),
      reward_coins INTEGER NOT NULL DEFAULT 100 CHECK (reward_coins BETWEEN 0 AND 1000000),
      role_duration_hours INTEGER NOT NULL DEFAULT 24 CHECK (role_duration_hours BETWEEN 1 AND 168),
      timezone VARCHAR(80) NOT NULL DEFAULT 'Europe/Madrid',
      message_title VARCHAR(256) NOT NULL DEFAULT '¡Feliz cumpleaños!',
      message_description VARCHAR(4000) NOT NULL DEFAULT 'Hoy celebramos el cumpleaños de {user}. ¡Que tengas un día increíble!',
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS birthdays_members (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      day SMALLINT NOT NULL CHECK (day BETWEEN 1 AND 31),
      month SMALLINT NOT NULL CHECK (month BETWEEN 1 AND 12),
      is_public BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_birthdays_members_date
      ON birthdays_members(guild_id,month,day);
    CREATE TABLE IF NOT EXISTS birthdays_deliveries (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      birthday_year INTEGER NOT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','failed')),
      attempts SMALLINT NOT NULL DEFAULT 0,
      last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      delivered_at TIMESTAMPTZ,
      PRIMARY KEY (guild_id,user_id,birthday_year)
    );
    CREATE TABLE IF NOT EXISTS birthdays_role_assignments (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      role_id VARCHAR(20) NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_birthdays_roles_due
      ON birthdays_role_assignments(expires_at);
  `);
  console.log("[CUMPLEAÑOS] Base de datos preparada.");
}
