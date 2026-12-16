import { pool } from "./database.js";

export async function applyVerificationControlConfig(guildId, config, updatedAt) {
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) throw new TypeError("La fecha de Verificación no es válida.");
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new TypeError("La configuración de Verificación no es válida.");
  const settings = {
    enabled: config.enabled === true,
    verification_channel_id: config.verification_channel_id || null,
    verified_role_id: typeof config.verified_role_id === "string" ? config.verified_role_id : "",
    unverified_role_id: typeof config.unverified_role_id === "string" ? config.unverified_role_id : "",
    log_channel_id: config.log_channel_id || null,
    method: ["buttons", "captcha", "questions"].includes(config.method) ? config.method : "buttons",
    question_prompt: typeof config.question_prompt === "string" ? config.question_prompt : "¿Cuánto es 3 + 4?",
    question_answer: typeof config.question_answer === "string" ? config.question_answer.trim().toLowerCase() : "",
    max_attempts: Number.isInteger(config.max_attempts) ? config.max_attempts : 3,
    timeout_minutes: Number.isInteger(config.timeout_minutes) ? config.timeout_minutes : 10,
    auto_kick: config.auto_kick === true,
    block_suspicious_accounts: config.block_suspicious_accounts === true,
    min_account_age_days: Number.isInteger(config.min_account_age_days) ? config.min_account_age_days : 7
  };
  if (settings.max_attempts < 1 || settings.max_attempts > 10 ||
      settings.timeout_minutes < 1 || settings.timeout_minutes > 1440 ||
      settings.min_account_age_days < 0 || settings.min_account_age_days > 365 ||
      settings.question_prompt.length > 300 || settings.question_answer.length > 100) {
    throw new TypeError("La configuración de Verificación contiene valores fuera de rango.");
  }
  if (settings.enabled && (!/^\d{17,20}$/.test(settings.verification_channel_id || "") ||
      !/^\d{17,20}$/.test(settings.verified_role_id || "") ||
      !/^\d{17,20}$/.test(settings.unverified_role_id || "") ||
      settings.verified_role_id === settings.unverified_role_id)) {
    throw new TypeError("Verificación requiere un canal y un rol válidos.");
  }
  if (settings.method === "questions" && settings.enabled && !settings.question_answer) {
    throw new TypeError("La verificación por preguntas requiere una respuesta configurada.");
  }
  const current = await pool.query(
    `INSERT INTO verification_settings (guild_id) VALUES ($1)
     ON CONFLICT (guild_id) DO UPDATE SET guild_id = EXCLUDED.guild_id
     RETURNING control_updated_at`,
    [guildId]
  );
  const currentTimestamp = current.rows[0]?.control_updated_at;
  if (currentTimestamp && new Date(currentTimestamp).getTime() >= timestamp.getTime()) return false;
  const result = await pool.query(
    `UPDATE verification_settings
     SET enabled=$2, config=$3::JSONB, control_updated_at=$4, updated_at=NOW()
     WHERE guild_id=$1 AND (control_updated_at IS NULL OR control_updated_at < $4)
     RETURNING guild_id`,
    [guildId, settings.enabled, JSON.stringify(settings), timestamp.toISOString()]
  );
  return result.rowCount > 0;
}

export async function getVerificationSettings(guildId) {
  const result = await pool.query(
    "SELECT * FROM verification_settings WHERE guild_id=$1",
    [guildId]
  );
  const row = result.rows[0];
  return row ? { ...row, ...(row.config || {}) } : null;
}

export async function setVerificationPanelMessage(guildId, channelId, messageId) {
  await pool.query(
    "UPDATE verification_settings SET panel_channel_id=$2, panel_message_id=$3, updated_at=NOW() WHERE guild_id=$1",
    [guildId, channelId, messageId]
  );
}

export async function clearVerificationPanelMessage(guildId) {
  await pool.query(
    "UPDATE verification_settings SET panel_channel_id=NULL, panel_message_id=NULL, updated_at=NOW() WHERE guild_id=$1",
    [guildId]
  );
}
