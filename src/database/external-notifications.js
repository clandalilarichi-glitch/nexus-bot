import { pool } from "./database.js";

export async function initializeExternalNotificationsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS external_notifications_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      sources JSONB NOT NULL DEFAULT '[]'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS external_notifications_source_state (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      source_id VARCHAR(40) NOT NULL,
      initialized_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,source_id)
    );
    CREATE TABLE IF NOT EXISTS external_notifications_deliveries (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      source_id VARCHAR(40) NOT NULL,
      item_id VARCHAR(500) NOT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('baseline','pending','delivered','failed')),
      attempts SMALLINT NOT NULL DEFAULT 1,
      http_status INTEGER,
      last_error TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      delivered_at TIMESTAMPTZ,
      PRIMARY KEY (guild_id,source_id,item_id)
    );
    CREATE INDEX IF NOT EXISTS idx_external_notifications_deliveries_created
      ON external_notifications_deliveries(guild_id,created_at DESC);
  `);
  console.log("[NOTIFICACIONES EXTERNAS] Base de datos preparada.");
}
