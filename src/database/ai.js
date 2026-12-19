import { pool } from "./database.js";
import { env } from "../config/env.js";

export const DEFAULT_AI_CONFIG = Object.freeze({
  enabled: false,
  channel_id: null,
  free_daily_limit: 5,
  premium_daily_limit: 50,
  premium_system_prompt: "",
  premium_temperature: 0.7
});

function resolveTimeZone(value) {
  const candidate = typeof value === "string" && value.trim()
    ? value.trim()
    : env.defaultTimezone || "Europe/Madrid";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate });
    return candidate;
  } catch {
    return "Europe/Madrid";
  }
}

export async function initializeAiDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ai_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      config JSONB NOT NULL DEFAULT '{"enabled":false,"channel_id":null,"free_daily_limit":5,"premium_daily_limit":50,"premium_system_prompt":"","premium_temperature":0.7}'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS ai_usage (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      usage_date DATE NOT NULL,
      request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id, usage_date)
    );
    CREATE INDEX IF NOT EXISTS idx_ai_usage_date ON ai_usage(usage_date);
  `);
}

const CONFIG_CACHE_TTL_MS = 30_000;
const configCache = new Map();

export async function getAiConfig(guildId) {
  const cached = configCache.get(guildId);
  if (cached && Date.now() - cached.cachedAt < CONFIG_CACHE_TTL_MS) return cached.config;
  const result = await pool.query(
    `SELECT ai_settings.config,
            COALESCE(guild_settings.premium_status, 'free') AS premium_status,
            guild_settings.timezone
     FROM guilds
     LEFT JOIN ai_settings ON ai_settings.guild_id = guilds.id
     LEFT JOIN guild_settings ON guild_settings.guild_id = guilds.id
     WHERE guilds.id = $1`,
    [guildId]
  );
  const row = result.rows[0] || {};
  const config = {
    ...DEFAULT_AI_CONFIG,
    ...(row.config || {}),
    isPremium: row.premium_status === "premium_permanent",
    timeZone: resolveTimeZone(row.timezone)
  };
  configCache.set(guildId, { config, cachedAt: Date.now() });
  return config;
}

export async function applyAiControlConfig(guildId, config, updatedAt) {
  const result = await pool.query(
    `INSERT INTO ai_settings (guild_id, config, control_updated_at, updated_at)
     VALUES ($1, $2::JSONB, $3::TIMESTAMPTZ, NOW())
     ON CONFLICT (guild_id) DO UPDATE
       SET config = EXCLUDED.config,
           control_updated_at = EXCLUDED.control_updated_at,
           updated_at = NOW()
     WHERE ai_settings.control_updated_at IS NULL
        OR ai_settings.control_updated_at < EXCLUDED.control_updated_at
     RETURNING guild_id`,
    [guildId, JSON.stringify({ ...DEFAULT_AI_CONFIG, ...config }), updatedAt]
  );
  if (result.rowCount > 0) configCache.delete(guildId);
  return result.rowCount > 0;
}

export async function consumeAiUsage(guildId, userId, dailyLimit, timeZone = "Europe/Madrid") {
  const zone = resolveTimeZone(timeZone);
  const result = await pool.query(
    `WITH local_day AS (
       SELECT (NOW() AT TIME ZONE $4)::DATE AS usage_date
     )
     INSERT INTO ai_usage (guild_id, user_id, usage_date, request_count, updated_at)
     SELECT $1, $2, local_day.usage_date, 1, NOW()
     FROM local_day
     ON CONFLICT (guild_id, user_id, usage_date)
     DO UPDATE SET request_count = ai_usage.request_count + 1, updated_at = NOW()
       WHERE ai_usage.request_count < $3
     RETURNING request_count, usage_date::TEXT AS usage_date`,
    [guildId, userId, dailyLimit, zone]
  );
  const row = result.rows[0];
  return row ? { requestCount: row.request_count, usageDate: row.usage_date } : null;
}

export async function refundAiUsage(guildId, userId, usageDate) {
  if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(usageDate || "")) return false;
  const result = await pool.query(
    `UPDATE ai_usage
     SET request_count = GREATEST(0, request_count - 1), updated_at = NOW()
     WHERE guild_id = $1 AND user_id = $2 AND usage_date = $3::DATE
     RETURNING request_count`,
    [guildId, userId, usageDate]
  );
  return result.rowCount > 0;
}
