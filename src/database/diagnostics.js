import { pool } from "./database.js";

export async function initializeDiagnosticsDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS diagnostics_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS diagnostics_reports (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      requested_by VARCHAR(20) NOT NULL,
      status VARCHAR(10) NOT NULL CHECK (status IN ('ok','warning','error')),
      summary JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_diagnostics_reports_guild_created
      ON diagnostics_reports(guild_id,created_at DESC);
  `);
  console.log("[DIAGNÓSTICO] Base de datos preparada.");
}
