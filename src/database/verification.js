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

export async function getVerificationChallenge(guildId, userId) {
  const result = await pool.query(
    `SELECT guild_id, user_id, answer_hash, answer_salt, prompt,
            expires_at, attempts, max_attempts, auto_kick, locked_until
       FROM verification_challenges
      WHERE guild_id=$1 AND user_id=$2`,
    [guildId, userId]
  );
  return result.rows[0] || null;
}

export async function saveVerificationChallenge(guildId, userId, challenge) {
  await pool.query(
    `INSERT INTO verification_challenges
       (guild_id,user_id,answer_hash,answer_salt,prompt,expires_at,attempts,max_attempts,auto_kick,locked_until,updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,NULL,NOW())
     ON CONFLICT (guild_id,user_id) DO UPDATE SET
       answer_hash=EXCLUDED.answer_hash,
       answer_salt=EXCLUDED.answer_salt,
       prompt=EXCLUDED.prompt,
       expires_at=EXCLUDED.expires_at,
       attempts=0,
       max_attempts=EXCLUDED.max_attempts,
       auto_kick=EXCLUDED.auto_kick,
       locked_until=NULL,
       updated_at=NOW()`,
    [guildId,userId,challenge.answerHash,challenge.answerSalt,challenge.prompt,challenge.expiresAt,challenge.maxAttempts,challenge.autoKick]
  );
}

export async function incrementVerificationChallengeAttempts(guildId, userId, lockUntil) {
  const result = await pool.query(
    `UPDATE verification_challenges
        SET attempts=attempts+1,
            locked_until=CASE WHEN attempts+1 >= max_attempts THEN $3 ELSE locked_until END,
            updated_at=NOW()
      WHERE guild_id=$1 AND user_id=$2
        AND locked_until IS NULL
        AND attempts < max_attempts
      RETURNING attempts,max_attempts,auto_kick,locked_until,expires_at`,
    [guildId,userId,lockUntil]
  );
  return result.rows[0] || null;
}

export async function deleteVerificationChallenge(guildId, userId) {
  await pool.query(
    "DELETE FROM verification_challenges WHERE guild_id=$1 AND user_id=$2",
    [guildId,userId]
  );
}

export async function deleteExpiredVerificationChallenges() {
  const result = await pool.query(
    `DELETE FROM verification_challenges
      WHERE expires_at < NOW()
        AND (locked_until IS NULL OR locked_until < NOW())`
  );
  return result.rowCount;
}
