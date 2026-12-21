import { pool } from "./database.js";

const MIGRATION_ID = "legacy-public-bot-data-v1";

const REQUIRED_LEGACY_COLUMNS = {
  guilds: ["guild_id", "guild_name", "created_at", "updated_at"],
  guild_settings: ["guild_id", "language", "timezone", "premium_status", "updated_at"],
  module_settings: ["guild_id", "module_key", "enabled", "updated_at"],
  moderation_cases: [
    "id", "guild_id", "target_user_id", "target_username", "action_type",
    "reason", "moderator_user_id", "moderator_username", "duration_minutes", "created_at"
  ]
};

function hasColumns(columnsByTable, tableName, requiredColumns) {
  const available = columnsByTable.get(tableName);
  return Boolean(available && requiredColumns.every((column) => available.has(column)));
}

/**
 * Preserve the previous BOT records that were stored in public before the
 * BOT and CONTROL schemas were separated. CONTROL's public tables are never
 * modified or deleted. The migration is transactional and runs only once.
 */
export async function migrateLegacyPublicBotData() {
  const db = await pool.connect();

  try {
    await db.query("BEGIN");
    await db.query("SET LOCAL search_path TO nexus_bot, public");
    await db.query(`
      CREATE TABLE IF NOT EXISTS nexus_bot.schema_migrations (
        migration_id TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const applied = await db.query(
      "SELECT migration_id FROM nexus_bot.schema_migrations WHERE migration_id = $1",
      [MIGRATION_ID]
    );

    if (applied.rowCount > 0) {
      await db.query("COMMIT");
      return { skipped: true, reason: "already_applied" };
    }

    const sourceColumns = await db.query(
      `
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ANY($1::TEXT[])
      `,
      [Object.keys(REQUIRED_LEGACY_COLUMNS)]
    );
    const columnsByTable = new Map();

    for (const row of sourceColumns.rows) {
      if (!columnsByTable.has(row.table_name)) {
        columnsByTable.set(row.table_name, new Set());
      }
      columnsByTable.get(row.table_name).add(row.column_name);
    }

    const migrated = {
      guilds: 0,
      guildSettings: 0,
      moduleSettings: 0,
      moderationHistory: 0
    };

    if (hasColumns(columnsByTable, "guilds", REQUIRED_LEGACY_COLUMNS.guilds)) {
      const result = await db.query(`
        INSERT INTO nexus_bot.guilds
          (id, name, member_count, is_active, bot_joined_at, last_seen_at, created_at, updated_at)
        SELECT
          guild_id,
          guild_name,
          0,
          TRUE,
          COALESCE(created_at, NOW()),
          COALESCE(updated_at, created_at, NOW()),
          COALESCE(created_at, NOW()),
          COALESCE(updated_at, created_at, NOW())
        FROM public.guilds
        WHERE guild_id ~ '^[0-9]{17,20}$'
          AND guild_name IS NOT NULL
        ON CONFLICT (id) DO NOTHING
      `);
      migrated.guilds = result.rowCount;
    }

    if (hasColumns(columnsByTable, "guild_settings", REQUIRED_LEGACY_COLUMNS.guild_settings)) {
      const result = await db.query(`
        INSERT INTO nexus_bot.guild_settings
          (guild_id, language, timezone, premium_status, updated_at)
        SELECT
          legacy.guild_id,
          COALESCE(legacy.language, 'es'),
          COALESCE(legacy.timezone, 'Europe/Madrid'),
          COALESCE(legacy.premium_status, 'free'),
          COALESCE(legacy.updated_at, NOW())
        FROM public.guild_settings AS legacy
        WHERE legacy.guild_id ~ '^[0-9]{17,20}$'
          AND EXISTS (
            SELECT 1 FROM nexus_bot.guilds AS guild
            WHERE guild.id = legacy.guild_id
          )
        ON CONFLICT (guild_id) DO NOTHING
      `);
      migrated.guildSettings = result.rowCount;
    }

    if (hasColumns(columnsByTable, "module_settings", REQUIRED_LEGACY_COLUMNS.module_settings)) {
      const result = await db.query(`
        INSERT INTO nexus_bot.module_settings
          (guild_id, module_key, enabled, settings, created_at, updated_at)
        SELECT
          legacy.guild_id,
          legacy.module_key,
          legacy.enabled,
          '{}'::JSONB,
          COALESCE(legacy.updated_at, NOW()),
          COALESCE(legacy.updated_at, NOW())
        FROM public.module_settings AS legacy
        WHERE legacy.guild_id ~ '^[0-9]{17,20}$'
          AND legacy.module_key IS NOT NULL
          AND length(legacy.module_key) <= 60
          AND EXISTS (
            SELECT 1 FROM nexus_bot.guilds AS guild
            WHERE guild.id = legacy.guild_id
          )
        ON CONFLICT (guild_id, module_key) DO NOTHING
      `);
      migrated.moduleSettings = result.rowCount;
    }

    if (hasColumns(columnsByTable, "moderation_cases", REQUIRED_LEGACY_COLUMNS.moderation_cases)) {
      const result = await db.query(`
        INSERT INTO nexus_bot.moderation_actions
          (id, guild_id, action, target_id, target_tag, moderator_id, moderator_tag, reason, duration_minutes, created_at)
        SELECT
          legacy.id,
          legacy.guild_id,
          legacy.action_type,
          legacy.target_user_id,
          legacy.target_username,
          legacy.moderator_user_id,
          legacy.moderator_username,
          legacy.reason,
          legacy.duration_minutes,
          COALESCE(legacy.created_at, NOW())
        FROM public.moderation_cases AS legacy
        WHERE legacy.action_type IN ('warn', 'kick', 'timeout', 'ban', 'unban')
          AND legacy.guild_id IS NOT NULL
          AND legacy.target_user_id IS NOT NULL
          AND legacy.moderator_user_id IS NOT NULL
          AND legacy.reason IS NOT NULL
        ON CONFLICT (id) DO NOTHING
      `);
      migrated.moderationHistory = result.rowCount;

      await db.query(`
        SELECT setval(
          pg_get_serial_sequence('nexus_bot.moderation_actions', 'id'),
          COALESCE((SELECT MAX(id) FROM nexus_bot.moderation_actions), 1),
          EXISTS (SELECT 1 FROM nexus_bot.moderation_actions)
        )
      `);
    }

    await db.query(
      "INSERT INTO nexus_bot.schema_migrations (migration_id) VALUES ($1) ON CONFLICT (migration_id) DO NOTHING",
      [MIGRATION_ID]
    );
    await db.query("COMMIT");

    const total = Object.values(migrated).reduce((sum, count) => sum + count, 0);
    console.log(
      "[POSTGRESQL] Migración histórica completada: " +
      "servidores=" + migrated.guilds +
      ", ajustes_servidor=" + migrated.guildSettings +
      ", módulos=" + migrated.moduleSettings +
      ", moderación=" + migrated.moderationHistory +
      ", total=" + total + "."
    );

    return { success: true, migrated };
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    console.error("[POSTGRESQL] No se pudieron migrar los datos históricos del BOT:", error);
    throw error;
  } finally {
    db.release();
  }
}


const MODERATION_MIGRATION_ID = "legacy-public-moderation-config-v1";

/**
 * Convert the previous SQL moderation settings into the durable CONTROL
 * configuration feed consumed by moderation-config.js. The legacy source
 * tables remain untouched, and an existing CONTROL config always wins.
 */
export async function migrateLegacyModerationConfig() {
  const db = await pool.connect();

  try {
    await db.query("BEGIN");
    await db.query("SET LOCAL search_path TO nexus_bot, public");
    await db.query(`
      CREATE TABLE IF NOT EXISTS nexus_bot.schema_migrations (
        migration_id TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);

    const applied = await db.query(
      "SELECT migration_id FROM nexus_bot.schema_migrations WHERE migration_id = $1",
      [MODERATION_MIGRATION_ID]
    );

    if (applied.rowCount > 0) {
      await db.query("COMMIT");
      return { skipped: true, reason: "already_applied" };
    }

    const sourceColumns = await db.query(
      `
        SELECT table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ANY($1::TEXT[])
      `,
      [["moderation_settings", "moderation_progressive_rules", "module_settings"]]
    );
    const columnsByTable = new Map();

    for (const row of sourceColumns.rows) {
      if (!columnsByTable.has(row.table_name)) {
        columnsByTable.set(row.table_name, new Set());
      }
      columnsByTable.get(row.table_name).add(row.column_name);
    }

    const required = {
      moderation_settings: ["guild_id", "progressive_enabled", "updated_at"],
      moderation_progressive_rules: [
        "id", "guild_id", "warning_count", "action_type",
        "duration_minutes", "enabled", "updated_at"
      ],
      module_settings: ["guild_id", "module_key", "enabled"]
    };
    const compatible = Object.entries(required).every(([table, columns]) =>
      hasColumns(columnsByTable, table, columns)
    );

    let migrated = 0;
    if (compatible) {
      const result = await db.query(`
        WITH legacy AS (
          SELECT
            settings.guild_id,
            COALESCE(module.enabled, FALSE) AS module_enabled,
            settings.progressive_enabled,
            COALESCE(
              jsonb_agg(
                jsonb_build_object(
                  'warnings', rules.warning_count,
                  'action', rules.action_type,
                  'duration_minutes', rules.duration_minutes
                ) ORDER BY rules.warning_count
              ) FILTER (
                WHERE rules.id IS NOT NULL
                  AND rules.enabled IS TRUE
                  AND rules.action_type IN ('timeout', 'kick', 'ban')
                  AND rules.warning_count > 0
                  AND rules.duration_minutes > 0
              ),
              '[]'::JSONB
            ) AS progressive_rules,
            COALESCE(GREATEST(settings.updated_at, MAX(rules.updated_at)), NOW()) AS updated_at
          FROM public.moderation_settings AS settings
          LEFT JOIN public.module_settings AS module
            ON module.guild_id = settings.guild_id
           AND module.module_key = 'moderation'
          LEFT JOIN public.moderation_progressive_rules AS rules
            ON rules.guild_id = settings.guild_id
          GROUP BY settings.guild_id, module.enabled, settings.progressive_enabled, settings.updated_at
        )
        INSERT INTO public.control_kv
          (namespace, key, value, metadata, expires_at)
        SELECT
          'AUTH_SESSIONS',
          'moderation:config:' || legacy.guild_id,
          jsonb_build_object(
            'guildId', legacy.guild_id,
            'config', jsonb_build_object(
              'enabled', legacy.module_enabled,
              'progressive_enabled', legacy.progressive_enabled,
              'progressive_rules', legacy.progressive_rules
            ),
            'updatedAt', legacy.updated_at::TEXT
          )::TEXT,
          NULL,
          NULL
        FROM legacy
        WHERE legacy.guild_id ~ '^[0-9]{17,20}$'
          AND EXISTS (
            SELECT 1 FROM nexus_bot.guilds AS guild
            WHERE guild.id = legacy.guild_id
          )
        ON CONFLICT (namespace, key) DO NOTHING
      `);
      migrated = result.rowCount;
    }

    await db.query(
      "INSERT INTO nexus_bot.schema_migrations (migration_id) VALUES ($1) ON CONFLICT (migration_id) DO NOTHING",
      [MODERATION_MIGRATION_ID]
    );
    await db.query("COMMIT");

    console.log("[POSTGRESQL] Configuración histórica de moderación migrada a CONTROL: " + migrated + " servidor(es).");
    return { success: true, migrated, compatible };
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    console.error("[POSTGRESQL] No se pudo migrar la configuración histórica de moderación:", error);
    throw error;
  } finally {
    db.release();
  }
}
