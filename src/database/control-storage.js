import { controlPool } from "./database.js";

/**
 * Additive shared-storage schema for NEXUS CONTROL.
 * Names and columns intentionally match CONTROL's control-kv and auth adapters.
 * Existing BOT tables and production data are not altered or removed.
 */
export async function initializeControlStorageDatabase() {
  await controlPool.query(`
    CREATE TABLE IF NOT EXISTS control_kv (
      namespace TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      metadata JSONB,
      expires_at TIMESTAMPTZ,
      deleted_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (namespace, key)
    );

    ALTER TABLE control_kv ADD COLUMN IF NOT EXISTS metadata JSONB;
    ALTER TABLE control_kv ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

    CREATE INDEX IF NOT EXISTS idx_control_kv_expiry
      ON control_kv(expires_at)
      WHERE expires_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_control_kv_namespace_key
      ON control_kv(namespace, key);
    CREATE INDEX IF NOT EXISTS idx_control_kv_deleted
      ON control_kv(namespace, deleted_at)
      WHERE deleted_at IS NOT NULL;

    CREATE TABLE IF NOT EXISTS control_oauth_sessions (
      session_id VARCHAR(128) PRIMARY KEY,
      discord_user_id VARCHAR(20) NOT NULL,
      user_data JSONB NOT NULL,
      access_token_ciphertext TEXT NOT NULL,
      refresh_token_ciphertext TEXT,
      encryption_key_version VARCHAR(20) NOT NULL DEFAULT 'v1',
      token_expires_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_control_oauth_sessions_user
      ON control_oauth_sessions(discord_user_id, expires_at DESC);
    CREATE INDEX IF NOT EXISTS idx_control_oauth_sessions_expiry
      ON control_oauth_sessions(expires_at);

    CREATE TABLE IF NOT EXISTS control_web_analytics_events (
      id BIGSERIAL PRIMARY KEY,
      occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      event_date DATE NOT NULL DEFAULT CURRENT_DATE,
      page_path TEXT NOT NULL,
      referrer_host VARCHAR(120),
      device_type VARCHAR(20) NOT NULL DEFAULT 'unknown',
      country_code CHAR(2),
      visitor_hash CHAR(64) NOT NULL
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
