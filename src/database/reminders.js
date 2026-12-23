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


export async function applyRemindersControlConfig(guildId, config, updatedAt) {
  if (!/^\\d{17,20}$/.test(String(guildId || ""))) {
    throw new Error("ID de servidor no válido.");
  }
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("Configuración de Recordatorios no válida.");
  }
  const allowed = new Set(["enabled", "announcement_channel_id", "staff_role_ids", "free_user_limit", "premium_user_limit"]);
  for (const key of Object.keys(config)) {
    if (!allowed.has(key)) throw new Error("Campo de Recordatorios no permitido: " + key);
  }
  const enabled = config.enabled ?? false;
  const channelId = config.announcement_channel_id ?? null;
  const staffRoleIds = config.staff_role_ids ?? [];
  const freeLimit = config.free_user_limit ?? 10;
  const premiumLimit = config.premium_user_limit ?? 50;
  const timestamp = new Date(updatedAt);
  if (typeof enabled !== "boolean") throw new Error("enabled debe ser booleano.");
  if (channelId !== null && (typeof channelId !== "string" || !/^\\d{17,20}$/.test(channelId))) {
    throw new Error("Canal de Recordatorios no válido.");
  }
  if (!Array.isArray(staffRoleIds) || staffRoleIds.length > 30 || staffRoleIds.some(id => typeof id !== "string" || !/^\\d{17,20}$/.test(id))) {
    throw new Error("Roles de Recordatorios no válidos.");
  }
  if (!Number.isInteger(freeLimit) || freeLimit < 1 || freeLimit > 10) {
    throw new Error("Límite FREE de Recordatorios no válido.");
  }
  if (!Number.isInteger(premiumLimit) || premiumLimit < 10 || premiumLimit > 100) {
    throw new Error("Límite PREMIUM de Recordatorios no válido.");
  }
  if (Number.isNaN(timestamp.getTime())) throw new Error("Fecha de configuración no válida.");

  const result = await pool.query(
    `INSERT INTO reminders_settings
      (guild_id, enabled, announcement_channel_id, staff_role_ids, free_user_limit, premium_user_limit, control_updated_at, updated_at)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,NOW())
     ON CONFLICT (guild_id) DO UPDATE SET
       enabled=EXCLUDED.enabled,
       announcement_channel_id=EXCLUDED.announcement_channel_id,
       staff_role_ids=EXCLUDED.staff_role_ids,
       free_user_limit=EXCLUDED.free_user_limit,
       premium_user_limit=EXCLUDED.premium_user_limit,
       control_updated_at=EXCLUDED.control_updated_at,
       updated_at=NOW()
     WHERE reminders_settings.control_updated_at IS NULL
        OR reminders_settings.control_updated_at < EXCLUDED.control_updated_at
     RETURNING guild_id`,
    [guildId, enabled, channelId, JSON.stringify(staffRoleIds), freeLimit, premiumLimit, timestamp.toISOString()]
  );
  return result.rowCount > 0;
}
