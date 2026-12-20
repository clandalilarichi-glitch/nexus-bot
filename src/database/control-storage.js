import { pool } from "./database.js";

/**
 * Additive shared-storage schema for NEXUS CONTROL.
 * This intentionally does not alter or delete existing BOT tables.
 * OAuth token material must be encrypted by CONTROL before it is written here.
 */
export async function initializeControlStorageDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS control_kv_records (
      namespace VARCHAR(40) NOT NULL,
      record_key TEXT NOT NULL,
      value TEXT NOT NULL,
      expires_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (namespace, record_key)
    );

    CREATE INDEX IF NOT EXISTS idx_control_kv_expiry
      ON control_kv_records(expires_at)
      WHERE expires_at IS NOT NULL;

    CREATE TABLE IF NOT EXISTS control_sessions (
      session_id VARCHAR(128) PRIMARY KEY,
      user_id VARCHAR(20) NOT NULL,
      encrypted_payload TEXT NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_control_sessions_user
      ON control_sessions(user_id, expires_at DESC);

    CREATE INDEX IF NOT EXISTS idx_control_sessions_expiry
      ON control_sessions(expires_at);

    CREATE TABLE IF NOT EXISTS control_web_analytics_events (
      id BIGSERIAL PRIMARY KEY,
      occurred_at TIMESTAMPTZ NOT NULL,
      event_date DATE NOT NULL,
      page_path VARCHAR(180) NOT NULL,
      referrer_host VARCHAR(120),
      device_type VARCHAR(20) NOT NULL DEFAULT 'unknown',
      country_code CHAR(2),
      visitor_hash VARCHAR(64) NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_control_web_analytics_date
      ON control_web_analytics_events(event_date);

    CREATE INDEX IF NOT EXISTS idx_control_web_analytics_path
      ON control_web_analytics_events(page_path);

    CREATE INDEX IF NOT EXISTS idx_control_web_analytics_country
      ON control_web_analytics_events(country_code);

    CREATE INDEX IF NOT EXISTS idx_control_web_analytics_visitor
      ON control_web_analytics_events(visitor_hash);

    CREATE INDEX IF NOT EXISTS idx_control_web_analytics_device
      ON control_web_analytics_events(device_type);

    CREATE TABLE IF NOT EXISTS control_storage_migrations (
      migration_key VARCHAR(120) PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      details JSONB NOT NULL DEFAULT '{}'::JSONB
    );
  `);

  console.log("[POSTGRESQL] Esquema compartido de NEXUS CONTROL preparado.");
}
