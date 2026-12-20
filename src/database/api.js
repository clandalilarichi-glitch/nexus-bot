import { pool } from "./database.js";

const DEFAULT_API_CONFIG = Object.freeze({ webhooks: [] });
const CONFIG_CACHE_TTL_MS = 30_000;
const configCache = new Map();
let lastLogCleanupAt = 0;

export async function initializeApiDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS api_integrations (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      config JSONB NOT NULL DEFAULT '{"webhooks":[]}'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS api_delivery_logs (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      webhook_id VARCHAR(64) NOT NULL,
      event_name VARCHAR(80) NOT NULL,
      status VARCHAR(16) NOT NULL,
      http_status INTEGER,
      error_message VARCHAR(500),
      duration_ms INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_api_delivery_logs_guild_created
      ON api_delivery_logs(guild_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_api_delivery_logs_created
      ON api_delivery_logs(created_at);
    DELETE FROM api_delivery_logs WHERE created_at < NOW() - INTERVAL '30 days';
  `);
}

export async function applyApiControlConfig(guildId, config, updatedAt) {
  const result = await pool.query(
    `INSERT INTO api_integrations (guild_id, config, control_updated_at, updated_at)
     VALUES ($1, $2::JSONB, $3::TIMESTAMPTZ, NOW())
     ON CONFLICT (guild_id) DO UPDATE
       SET config = EXCLUDED.config,
           control_updated_at = EXCLUDED.control_updated_at,
           updated_at = NOW()
     WHERE api_integrations.control_updated_at IS NULL
        OR api_integrations.control_updated_at < EXCLUDED.control_updated_at
     RETURNING guild_id`,
    [guildId, JSON.stringify({ ...DEFAULT_API_CONFIG, ...config }), updatedAt]
  );
  if (result.rowCount > 0) configCache.delete(guildId);
  return result.rowCount > 0;
}

export async function getApiConfig(guildId) {
  const cached = configCache.get(guildId);
  if (cached && Date.now() - cached.cachedAt < CONFIG_CACHE_TTL_MS) return cached.value;
  const result = await pool.query(
    `SELECT COALESCE(api_integrations.config, '{"webhooks":[]}'::JSONB) AS config,
            COALESCE(guild_settings.premium_status, 'free') AS premium_status
       FROM guilds
       LEFT JOIN api_integrations ON api_integrations.guild_id = guilds.id
       LEFT JOIN guild_settings ON guild_settings.guild_id = guilds.id
      WHERE guilds.id = $1`,
    [guildId]
  );
  const row = result.rows[0];
  const value = {
    ...DEFAULT_API_CONFIG,
    ...(row?.config || {}),
    isPremium: row?.premium_status === "premium_permanent"
  };
  configCache.set(guildId, { value, cachedAt: Date.now() });
  return value;
}

export async function recordApiDelivery(entry) {
  if (Date.now() - lastLogCleanupAt > 24 * 60 * 60 * 1000) {
    lastLogCleanupAt = Date.now();
    await pool.query("DELETE FROM api_delivery_logs WHERE created_at < NOW() - INTERVAL '30 days'").catch(error => console.error("[API] No se pudieron depurar los registros antiguos:", error));
  }
  await pool.query(
    `INSERT INTO api_delivery_logs
      (guild_id, webhook_id, event_name, status, http_status, error_message, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      entry.guildId,
      entry.webhookId,
      entry.eventName,
      entry.status,
      entry.httpStatus || null,
      String(entry.errorMessage || "").slice(0, 500) || null,
      Math.max(0, Math.min(120000, Number(entry.durationMs) || 0))
    ]
  );
}
