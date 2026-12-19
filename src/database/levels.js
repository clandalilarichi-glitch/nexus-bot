import { pool } from "./database.js";

async function ensureLevelsControlTimestampType() {
  // Resolver exactamente la tabla que utilizarán los INSERT/UPDATE posteriores.
  // information_schema + current_schemas podía seleccionar otra tabla homónima
  // y provocar conversiones entre TIMESTAMPTZ y JSONB incompatibles.
  await pool.query(`
    DO $nexus_levels_runtime$
    DECLARE
      target_table REGCLASS;
      existing_type OID;
    BEGIN
      target_table := to_regclass('levels_settings');
      IF target_table IS NULL THEN
        RAISE EXCEPTION 'No existe la tabla levels_settings en el search_path actual';
      END IF;

      SELECT a.atttypid
        INTO existing_type
      FROM pg_attribute a
      WHERE a.attrelid = target_table
        AND a.attname = 'control_updated_at'
        AND a.attnum > 0
        AND NOT a.attisdropped;

      IF existing_type = 'jsonb'::regtype THEN
        EXECUTE format(
          'ALTER TABLE %s ALTER COLUMN control_updated_at TYPE TIMESTAMPTZ USING CASE
             WHEN control_updated_at IS NULL THEN NULL
             WHEN jsonb_typeof(control_updated_at) = ''string''
               AND (control_updated_at #>> ''{}'') ~ ''^[0-9]{4}-[0-9]{2}-[0-9]{2}''
               THEN (control_updated_at #>> ''{}'')::TIMESTAMPTZ
             WHEN jsonb_typeof(control_updated_at) = ''number''
               THEN to_timestamp((control_updated_at #>> ''{}'')::DOUBLE PRECISION)
             ELSE NULL
           END',
          target_table
        );
        RAISE NOTICE 'NEXUS: levels_settings.control_updated_at migrado de JSONB a TIMESTAMPTZ';
      ELSIF existing_type <> 'timestamp with time zone'::regtype THEN
        RAISE EXCEPTION 'Tipo inesperado en levels_settings.control_updated_at: %', existing_type::regtype;
      END IF;
    END
    $nexus_levels_runtime$;
  `);
}

export async function applyLevelsControlConfig(guildId, config, updatedAt) {
  await ensureLevelsControlTimestampType();
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) throw new TypeError("La fecha de configuración de Niveles no es válida.");
  const settings = {
    enabled: config.enabled === true,
    xp_min: Number.isInteger(config.xp_min) ? config.xp_min : 15,
    xp_max: Number.isInteger(config.xp_max) ? config.xp_max : 25,
    message_cooldown_seconds: Number.isInteger(config.message_cooldown_seconds) ? config.message_cooldown_seconds : 60,
    level_up_channel_id: typeof config.level_up_channel_id === "string" ? config.level_up_channel_id : null,
    level_up_message: typeof config.level_up_message === "string" ? config.level_up_message : "¡{user} ha alcanzado el nivel {level}!",
    level_up_image_url: typeof config.level_up_image_url === "string" ? config.level_up_image_url : "",
    role_rewards: Array.isArray(config.role_rewards) ? config.role_rewards : [],
    control_updated_at: timestamp.toISOString()
  };
  if (settings.xp_max < settings.xp_min || settings.xp_min < 1 || settings.xp_max > 1000 ||
      settings.message_cooldown_seconds < 10 || settings.message_cooldown_seconds > 3600) {
    throw new TypeError("La configuración de XP recibida contiene valores fuera de rango.");
  }
  const current = await pool.query(
    `INSERT INTO levels_settings (guild_id) VALUES ($1)
     ON CONFLICT (guild_id) DO UPDATE SET guild_id = EXCLUDED.guild_id
     RETURNING control_updated_at`,
    [guildId]
  );
  const currentTimestamp = current.rows[0]?.control_updated_at;
  if (currentTimestamp && new Date(currentTimestamp).getTime() >= timestamp.getTime()) return false;
  const result = await pool.query(
    `UPDATE levels_settings SET
       enabled = $2, xp_min = $3, xp_max = $4, message_cooldown_seconds = $5,
       level_up_channel_id = $6, level_up_message = $7, level_up_image_url = $8, role_rewards = $9::JSONB,
       control_updated_at = $10::TIMESTAMPTZ, updated_at = NOW()
     WHERE guild_id = $1 AND (control_updated_at IS NULL OR control_updated_at < $10::TIMESTAMPTZ)
     RETURNING guild_id`,
    [guildId, settings.enabled, settings.xp_min, settings.xp_max, settings.message_cooldown_seconds,
      settings.level_up_channel_id, settings.level_up_message, settings.level_up_image_url, JSON.stringify(settings.role_rewards), settings.control_updated_at]
  );
  return result.rowCount > 0;
}
