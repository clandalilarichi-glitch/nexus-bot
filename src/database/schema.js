import { pool } from "./database.js";

export async function initializeDatabase() {
  // Fail before running any DDL when DATABASE_URL points to a database
  // whose shared table names belong to NEXUS CONTROL rather than NEXUS BOT.
  const requiredColumns = {
    guilds: ["id", "name", "owner_id"],
    guild_settings: ["guild_id", "language", "timezone", "premium_status"],
    module_settings: ["id", "guild_id", "module_key", "enabled", "settings"]
  };
  const existingColumns = await pool.query(
    `
      SELECT table_name, column_name
      FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = ANY($1::TEXT[])
    `,
    [Object.keys(requiredColumns)]
  );
  const columnsByTable = new Map();
  for (const row of existingColumns.rows) {
    if (!columnsByTable.has(row.table_name)) columnsByTable.set(row.table_name, new Set());
    columnsByTable.get(row.table_name).add(row.column_name);
  }
  for (const [tableName, columns] of Object.entries(requiredColumns)) {
    const actual = columnsByTable.get(tableName);
    if (!actual) continue;
    const missing = columns.filter((column) => !actual.has(column));
    if (missing.length > 0) {
      throw new Error(
        `[POSTGRESQL] Esquema incompatible en la tabla "${tableName}". Faltan columnas de NEXUS BOT: ${missing.join(", ")}. Comprueba DATABASE_URL: parece apuntar a una base compartida de NEXUS CONTROL y no a la base de datos de NEXUS BOT.`
      );
    }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS guilds (
      id VARCHAR(20) PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      owner_id VARCHAR(20),
      member_count INTEGER NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      bot_joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      bot_left_at TIMESTAMPTZ,
      last_seen_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE guilds
      ADD COLUMN IF NOT EXISTS member_count INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
      ADD COLUMN IF NOT EXISTS bot_joined_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS bot_left_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

    UPDATE guilds
    SET bot_joined_at = COALESCE(bot_joined_at, created_at),
        last_seen_at = COALESCE(last_seen_at, updated_at)
    WHERE bot_joined_at IS NULL OR last_seen_at IS NULL;

    CREATE INDEX IF NOT EXISTS idx_guilds_active
      ON guilds(is_active);

    CREATE TABLE IF NOT EXISTS verification_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      config JSONB NOT NULL DEFAULT '{}'::JSONB,
      panel_channel_id VARCHAR(20),
      panel_message_id VARCHAR(20),
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS verification_challenges (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      answer_hash VARCHAR(64) NOT NULL,
      answer_salt VARCHAR(64) NOT NULL,
      prompt VARCHAR(300) NOT NULL,
      expires_at TIMESTAMPTZ NOT NULL,
      attempts SMALLINT NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      max_attempts SMALLINT NOT NULL CHECK (max_attempts BETWEEN 1 AND 10),
      auto_kick BOOLEAN NOT NULL DEFAULT FALSE,
      locked_until TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_verification_challenges_expiry
      ON verification_challenges(expires_at);

    CREATE TABLE IF NOT EXISTS guild_settings (
      guild_id VARCHAR(20) PRIMARY KEY
        REFERENCES guilds(id) ON DELETE CASCADE,
      language VARCHAR(10) NOT NULL DEFAULT 'es',
      timezone VARCHAR(60) NOT NULL DEFAULT 'Europe/Madrid',
      premium_status VARCHAR(20) NOT NULL DEFAULT 'free',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS control_premium_entitlements (
      guild_id VARCHAR(20) PRIMARY KEY
        REFERENCES guilds(id) ON DELETE CASCADE,
      status VARCHAR(30) NOT NULL DEFAULT 'premium_permanent',
      expires_at TIMESTAMPTZ,
      trial_used BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE control_premium_entitlements
      ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS trial_used BOOLEAN NOT NULL DEFAULT FALSE;

    CREATE TABLE IF NOT EXISTS module_settings (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL
        REFERENCES guilds(id) ON DELETE CASCADE,
      module_key VARCHAR(60) NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      settings JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (guild_id, module_key)
    );

    CREATE INDEX IF NOT EXISTS idx_module_settings_guild
      ON module_settings(guild_id);

    CREATE TABLE IF NOT EXISTS community_role_panels (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL
        REFERENCES guilds(id) ON DELETE CASCADE,
      channel_id VARCHAR(20) NOT NULL,
      message_id VARCHAR(20) NOT NULL UNIQUE,
      panel_type VARCHAR(10) NOT NULL DEFAULT 'buttons'
        CHECK (panel_type IN ('buttons', 'menu', 'reactions')),
      selection_mode VARCHAR(10) NOT NULL DEFAULT 'single'
        CHECK (selection_mode IN ('single', 'multiple')),
      role_options JSONB NOT NULL DEFAULT '[]'::JSONB,
      max_values SMALLINT NOT NULL DEFAULT 1
        CHECK (max_values BETWEEN 1 AND 25),
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE community_role_panels
      ADD COLUMN IF NOT EXISTS panel_type VARCHAR(10) NOT NULL DEFAULT 'buttons';

    CREATE INDEX IF NOT EXISTS idx_community_role_panels_guild
      ON community_role_panels(guild_id);

    CREATE TABLE IF NOT EXISTS community_role_panel_configs (
      guild_id VARCHAR(20) PRIMARY KEY
        REFERENCES guilds(id) ON DELETE CASCADE,
      channel_id VARCHAR(20) NOT NULL,
      title VARCHAR(80) NOT NULL DEFAULT 'Elige tus roles',
      panel_type VARCHAR(10) NOT NULL DEFAULT 'buttons'
        CHECK (panel_type IN ('buttons', 'menu', 'reactions')),
      selection_mode VARCHAR(10) NOT NULL DEFAULT 'single'
        CHECK (selection_mode IN ('single', 'multiple')),
      role_options JSONB NOT NULL DEFAULT '[]'::JSONB,
      control_updated_at TIMESTAMPTZ NOT NULL,
      message_id VARCHAR(20),
      published_channel_id VARCHAR(20),
      published_hash VARCHAR(64),
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE community_role_panel_configs
      ADD COLUMN IF NOT EXISTS published_channel_id VARCHAR(20),
      ADD COLUMN IF NOT EXISTS published_hash VARCHAR(64),
      ADD COLUMN IF NOT EXISTS image_url TEXT;

    CREATE TABLE IF NOT EXISTS community_role_panel_configs_v2 (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      panel_id VARCHAR(40) NOT NULL,
      channel_id VARCHAR(20),
      title VARCHAR(80) NOT NULL DEFAULT 'Elige tus roles',
      panel_type VARCHAR(10) NOT NULL DEFAULT 'buttons' CHECK (panel_type IN ('buttons','menu','reactions')),
      selection_mode VARCHAR(10) NOT NULL DEFAULT 'single' CHECK (selection_mode IN ('single','multiple')),
      role_options JSONB NOT NULL DEFAULT '[]'::JSONB,
      image_url TEXT,
      control_updated_at TIMESTAMPTZ NOT NULL,
      message_id VARCHAR(20),
      published_channel_id VARCHAR(20),
      published_hash VARCHAR(64),
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id,panel_id)
    );

    CREATE INDEX IF NOT EXISTS idx_community_role_panel_configs_v2_guild
      ON community_role_panel_configs_v2(guild_id, enabled);

    -- Compatibilidad con paneles de roles mediante reacciones.
    ALTER TABLE community_role_panels
      DROP CONSTRAINT IF EXISTS community_role_panels_panel_type_check;
    ALTER TABLE community_role_panels
      ADD CONSTRAINT community_role_panels_panel_type_check
      CHECK (panel_type IN ('buttons', 'menu', 'reactions'));

    ALTER TABLE community_role_panel_configs
      DROP CONSTRAINT IF EXISTS community_role_panel_configs_panel_type_check;
    ALTER TABLE community_role_panel_configs
      ADD CONSTRAINT community_role_panel_configs_panel_type_check
      CHECK (panel_type IN ('buttons', 'menu', 'reactions'));

    ALTER TABLE community_role_panel_configs_v2
      DROP CONSTRAINT IF EXISTS community_role_panel_configs_v2_panel_type_check;
    ALTER TABLE community_role_panel_configs_v2
      ADD CONSTRAINT community_role_panel_configs_v2_panel_type_check
      CHECK (panel_type IN ('buttons', 'menu', 'reactions'));

    INSERT INTO community_role_panel_configs_v2
      (guild_id,panel_id,channel_id,title,panel_type,selection_mode,role_options,image_url,
       control_updated_at,message_id,published_channel_id,published_hash,enabled,updated_at)
    SELECT guild_id,'default',channel_id,title,panel_type,selection_mode,role_options,image_url,
           control_updated_at,message_id,published_channel_id,published_hash,enabled,updated_at
      FROM community_role_panel_configs
    ON CONFLICT (guild_id,panel_id) DO NOTHING;

    CREATE TABLE IF NOT EXISTS community_settings (
      guild_id VARCHAR(20) PRIMARY KEY
        REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      welcome_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      welcome_channel_id VARCHAR(20),
      welcome_message TEXT NOT NULL DEFAULT '¡Bienvenido/a {user} a {server}!',
      welcome_image_url TEXT,
      goodbye_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      goodbye_channel_id VARCHAR(20),
      goodbye_message TEXT NOT NULL DEFAULT '¡{username} ha salido de {server}.',
      goodbye_image_url TEXT,
      autorole_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      autorole_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      presentation_channel_id VARCHAR(20),
      presentation_prompt TEXT NOT NULL DEFAULT '¡Preséntate a la comunidad!',
      community_description TEXT NOT NULL DEFAULT '',
      community_links JSONB NOT NULL DEFAULT '[]'::JSONB,
      featured_channel_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      announcements_channel_id VARCHAR(20),
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE community_settings
      ADD COLUMN IF NOT EXISTS control_updated_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS welcome_image_url TEXT,
      ADD COLUMN IF NOT EXISTS goodbye_image_url TEXT,
      ADD COLUMN IF NOT EXISTS presentation_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS presentation_questions TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS community_description TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS community_links JSONB NOT NULL DEFAULT '[]'::JSONB,
      ADD COLUMN IF NOT EXISTS featured_channel_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      ADD COLUMN IF NOT EXISTS announcements_channel_id VARCHAR(20),
      ADD COLUMN IF NOT EXISTS announcements_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS announcement_message TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS announcement_publish_requested_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS announcement_published_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS announcement_image_url TEXT,
      ADD COLUMN IF NOT EXISTS rules_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS rules_channel_id VARCHAR(20),
      ADD COLUMN IF NOT EXISTS rules_content TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS rules_publish_requested_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS rules_published_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS rules_image_url TEXT,
      ADD COLUMN IF NOT EXISTS guide_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS guide_channel_id VARCHAR(20),
      ADD COLUMN IF NOT EXISTS guide_content TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS guide_publish_requested_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS guide_published_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS guide_image_url TEXT,
      ADD COLUMN IF NOT EXISTS daily_questions_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS daily_questions_channel_id VARCHAR(20),
      ADD COLUMN IF NOT EXISTS daily_questions_frequency VARCHAR(10) NOT NULL DEFAULT 'daily',
      ADD COLUMN IF NOT EXISTS daily_questions_time VARCHAR(5) NOT NULL DEFAULT '18:00',
      ADD COLUMN IF NOT EXISTS daily_questions_custom TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS daily_questions_last_sent_date DATE,
      ADD COLUMN IF NOT EXISTS daily_questions_image_url TEXT;

    CREATE TABLE IF NOT EXISTS moderation_actions (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      action VARCHAR(20) NOT NULL CHECK (action IN ('warn', 'kick', 'timeout', 'ban', 'unban')),
      target_id VARCHAR(20) NOT NULL,
      target_tag VARCHAR(100),
      moderator_id VARCHAR(20) NOT NULL,
      moderator_tag VARCHAR(100),
      reason TEXT NOT NULL,
      duration_minutes INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_moderation_actions_guild_created
      ON moderation_actions(guild_id, created_at DESC);

    ALTER TABLE moderation_actions
      ADD COLUMN IF NOT EXISTS appeal_status VARCHAR(12) NOT NULL DEFAULT 'none'
      CHECK (appeal_status IN ('none','pending','accepted','rejected'));

    CREATE TABLE IF NOT EXISTS moderation_temporary_bans (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      user_tag VARCHAR(100),
      moderator_id VARCHAR(20) NOT NULL,
      moderator_tag VARCHAR(100),
      reason TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL CHECK (duration_minutes BETWEEN 1 AND 40320),
      expires_at TIMESTAMPTZ NOT NULL,
      status VARCHAR(12) NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'expired', 'cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      unbanned_at TIMESTAMPTZ,
      PRIMARY KEY (guild_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_moderation_temporary_bans_due
      ON moderation_temporary_bans(status, expires_at);

    CREATE TABLE IF NOT EXISTS moderation_server_config (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      config JSONB NOT NULL DEFAULT '{}'::JSONB,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS moderation_embed_publications (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      embed_key VARCHAR(30) NOT NULL,
      channel_id VARCHAR(20) NOT NULL,
      message_id VARCHAR(20) NOT NULL,
      content_hash VARCHAR(64) NOT NULL,
      publish_requested_at TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, embed_key)
    );

    CREATE TABLE IF NOT EXISTS moderation_appeals (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      sanction_id VARCHAR(20) NOT NULL,
      user_id VARCHAR(20) NOT NULL,
      user_tag VARCHAR(100),
      sanction_type VARCHAR(20) NOT NULL CHECK (sanction_type IN ('warn','kick','timeout','tempban','ban')),
      reason TEXT NOT NULL,
      evidence TEXT,
      status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected')),
      reviewer_id VARCHAR(20),
      reviewer_tag VARCHAR(100),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reviewed_at TIMESTAMPTZ
    );

    CREATE INDEX IF NOT EXISTS idx_moderation_appeals_pending
      ON moderation_appeals(guild_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_moderation_appeals_sanction
      ON moderation_appeals(guild_id, sanction_id, user_id, status);

    CREATE TABLE IF NOT EXISTS community_presentations (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS levels_settings (
      guild_id VARCHAR(20) PRIMARY KEY
        REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      xp_min INTEGER NOT NULL DEFAULT 15 CHECK (xp_min BETWEEN 1 AND 1000),
      xp_max INTEGER NOT NULL DEFAULT 25 CHECK (xp_max BETWEEN xp_min AND 1000),
      message_cooldown_seconds INTEGER NOT NULL DEFAULT 60
        CHECK (message_cooldown_seconds BETWEEN 10 AND 3600),
      level_up_channel_id VARCHAR(20),
      level_up_message TEXT NOT NULL DEFAULT '¡{user} ha alcanzado el nivel {level}!',
      level_up_image_url TEXT NOT NULL DEFAULT '',
      role_rewards JSONB NOT NULL DEFAULT '[]'::JSONB,
      voice_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE levels_settings ADD COLUMN IF NOT EXISTS level_up_image_url TEXT NOT NULL DEFAULT '';

    -- Corrige instalaciones antiguas donde control_updated_at quedó como JSONB.
    -- Conserva fechas ISO válidas y convierte valores numéricos Unix; otros valores pasan a NULL.
    DO $nexus_levels_migration$
    DECLARE
      target_schema TEXT;
      existing_type TEXT;
    BEGIN
      SELECT table_schema, data_type
        INTO target_schema, existing_type
      FROM information_schema.columns
      WHERE table_name = 'levels_settings'
        AND column_name = 'control_updated_at'
        AND table_schema = ANY(current_schemas(true))
      ORDER BY CASE WHEN table_schema = current_schema() THEN 0 ELSE 1 END
      LIMIT 1;

      IF existing_type = 'jsonb' THEN
        EXECUTE format(
          'ALTER TABLE %I.levels_settings ALTER COLUMN control_updated_at TYPE TIMESTAMPTZ USING CASE
             WHEN control_updated_at IS NULL THEN NULL
             WHEN jsonb_typeof(control_updated_at) = ''string''
               AND (control_updated_at #>> ''{}'') ~ ''^[0-9]{4}-[0-9]{2}-[0-9]{2}''
               THEN (control_updated_at #>> ''{}'')::TIMESTAMPTZ
             WHEN jsonb_typeof(control_updated_at) = ''number''
               THEN to_timestamp((control_updated_at #>> ''{}'')::DOUBLE PRECISION)
             ELSE NULL
           END',
          target_schema
        );
        RAISE NOTICE 'NEXUS: levels_settings.control_updated_at migrado de JSONB a TIMESTAMPTZ en %', target_schema;
      END IF;
    END
    $nexus_levels_migration$;

    CREATE TABLE IF NOT EXISTS levels_members (
      guild_id VARCHAR(20) NOT NULL
        REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      total_xp BIGINT NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
      current_level INTEGER NOT NULL DEFAULT 0 CHECK (current_level >= 0),
      current_streak INTEGER NOT NULL DEFAULT 0 CHECK (current_streak >= 0),
      longest_streak INTEGER NOT NULL DEFAULT 0 CHECK (longest_streak >= 0),
      last_xp_at TIMESTAMPTZ,
      last_active_date DATE,
      daily_xp BIGINT NOT NULL DEFAULT 0 CHECK (daily_xp >= 0),
      daily_period VARCHAR(10),
      weekly_xp BIGINT NOT NULL DEFAULT 0 CHECK (weekly_xp >= 0),
      weekly_period VARCHAR(10),
      monthly_xp BIGINT NOT NULL DEFAULT 0 CHECK (monthly_xp >= 0),
      monthly_period VARCHAR(7),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );

    ALTER TABLE levels_members
      ADD COLUMN IF NOT EXISTS daily_xp BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS daily_period VARCHAR(10),
      ADD COLUMN IF NOT EXISTS weekly_xp BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS weekly_period VARCHAR(10),
      ADD COLUMN IF NOT EXISTS monthly_xp BIGINT NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS monthly_period VARCHAR(7);

    CREATE INDEX IF NOT EXISTS idx_levels_members_leaderboard
      ON levels_members(guild_id, total_xp DESC, user_id);
    CREATE INDEX IF NOT EXISTS idx_levels_members_activity
      ON levels_members(guild_id, last_active_date DESC);

    CREATE TABLE IF NOT EXISTS levels_xp_audit (
      id BIGSERIAL PRIMARY KEY,
      action_id VARCHAR(64) NOT NULL UNIQUE,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      target_user_id VARCHAR(20) NOT NULL,
      actor_user_id VARCHAR(20) NOT NULL,
      operation VARCHAR(10) NOT NULL CHECK (operation IN ('add', 'remove', 'reset')),
      amount BIGINT NOT NULL DEFAULT 0 CHECK (amount >= 0),
      xp_before BIGINT NOT NULL CHECK (xp_before >= 0),
      xp_after BIGINT NOT NULL CHECK (xp_after >= 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_levels_xp_audit_guild_created
      ON levels_xp_audit(guild_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_levels_xp_audit_target
      ON levels_xp_audit(guild_id, target_user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS tickets_settings (
      guild_id VARCHAR(20) PRIMARY KEY
        REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      panel_channel_id VARCHAR(20),
      category_id VARCHAR(20),
      open_channel_id VARCHAR(20),
      closed_channel_id VARCHAR(20),
      staff_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      log_channel_id VARCHAR(20),
      image_url TEXT NOT NULL DEFAULT '',
      panel_title VARCHAR(100) NOT NULL DEFAULT 'Centro de tickets',
      panel_description TEXT NOT NULL DEFAULT 'Selecciona el tipo de solicitud que necesitas abrir.',
      support_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      reports_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      questions_enabled BOOLEAN NOT NULL DEFAULT TRUE,\n      partners_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      panel_message_id VARCHAR(20),
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE tickets_settings
      ADD COLUMN IF NOT EXISTS open_channel_id VARCHAR(20),
      ADD COLUMN IF NOT EXISTS closed_channel_id VARCHAR(20);

    ALTER TABLE tickets_settings
      ADD COLUMN IF NOT EXISTS support_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      ADD COLUMN IF NOT EXISTS reports_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      ADD COLUMN IF NOT EXISTS questions_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,\n      ADD COLUMN IF NOT EXISTS partners_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,\n      ADD COLUMN IF NOT EXISTS partners_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS management_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB,
      ADD COLUMN IF NOT EXISTS category_roles_configured BOOLEAN NOT NULL DEFAULT FALSE;

    CREATE TABLE IF NOT EXISTS tickets (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL
        REFERENCES guilds(id) ON DELETE CASCADE,
      channel_id VARCHAR(20) NOT NULL UNIQUE,
      user_id VARCHAR(20) NOT NULL,
      ticket_type VARCHAR(20) NOT NULL
        CHECK (ticket_type IN ('support', 'reports', 'questions', 'partner_renewal')),
      status VARCHAR(20) NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'awaiting_rating', 'closed')),
      claimed_by VARCHAR(20),
      rating SMALLINT CHECK (rating BETWEEN 1 AND 5),
      rating_comment VARCHAR(500),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      closed_at TIMESTAMPTZ,
      rated_at TIMESTAMPTZ
    );

    ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_ticket_type_check;\n    ALTER TABLE tickets ADD CONSTRAINT tickets_ticket_type_check CHECK (ticket_type IN ('support', 'reports', 'questions', 'partner_renewal'));\n\n    CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_one_active_per_user
      ON tickets(guild_id, user_id)
      WHERE status IN ('open', 'awaiting_rating');

    CREATE INDEX IF NOT EXISTS idx_tickets_inactivity
      ON tickets(status, last_activity_at);

    CREATE INDEX IF NOT EXISTS idx_tickets_staff_stats
      ON tickets(guild_id, claimed_by, rated_at DESC);

    CREATE TABLE IF NOT EXISTS ticket_events (
      id BIGSERIAL PRIMARY KEY,
      ticket_id BIGINT NOT NULL
        REFERENCES tickets(id) ON DELETE CASCADE,
      actor_id VARCHAR(20),
      event_type VARCHAR(30) NOT NULL
        CHECK (event_type IN ('opened', 'claimed', 'closed', 'rated')),
      details JSONB NOT NULL DEFAULT '{}'::JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_ticket_events_ticket_created
      ON ticket_events(ticket_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS bump_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      bump_channel_id VARCHAR(20),
      description TEXT NOT NULL DEFAULT '',
      invite_url TEXT NOT NULL DEFAULT '',
      cooldown_seconds INTEGER NOT NULL DEFAULT 7200 CHECK (cooldown_seconds BETWEEN 60 AND 604800),
      disboard_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      disboard_channel_id VARCHAR(20),
      premium_rewards_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      reward_role_id VARCHAR(20),
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE bump_settings
      ADD COLUMN IF NOT EXISTS reward_every INTEGER NOT NULL DEFAULT 5
      CHECK (reward_every BETWEEN 2 AND 100);

    ALTER TABLE bump_settings
      ADD COLUMN IF NOT EXISTS reward_milestones JSONB NOT NULL DEFAULT '[]'::JSONB;

    CREATE TABLE IF NOT EXISTS bump_events (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20),
      source VARCHAR(12) NOT NULL CHECK (source IN ('nexus', 'disboard')),
      channel_id VARCHAR(20),
      message_id VARCHAR(20),
      bumped_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      reminder_at TIMESTAMPTZ,
      reminder_sent_at TIMESTAMPTZ,
      UNIQUE (source, message_id)
    );

    ALTER TABLE bump_events
      ADD COLUMN IF NOT EXISTS reminder_at TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ;

    CREATE INDEX IF NOT EXISTS idx_bump_events_pending_reminders
      ON bump_events(reminder_at)
      WHERE source = 'disboard' AND user_id IS NOT NULL AND reminder_sent_at IS NULL;

    CREATE INDEX IF NOT EXISTS idx_bump_events_guild_time
      ON bump_events(guild_id, bumped_at DESC);
    CREATE INDEX IF NOT EXISTS idx_bump_events_user_time
      ON bump_events(guild_id, user_id, bumped_at DESC);

    CREATE TABLE IF NOT EXISTS invites_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      welcome_image_url TEXT NOT NULL DEFAULT '',
      welcome_channel_id VARCHAR(20),
      log_channel_id VARCHAR(20),
      welcome_message TEXT NOT NULL DEFAULT '¡Bienvenido/a {user}! Invitado por {inviter}.',
      invite_milestones JSONB NOT NULL DEFAULT '[]'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE invites_settings
      ADD COLUMN IF NOT EXISTS invite_milestones JSONB NOT NULL DEFAULT '[]'::JSONB;

    CREATE TABLE IF NOT EXISTS guild_invites (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      invite_code VARCHAR(32) NOT NULL,
      inviter_id VARCHAR(20),
      uses INTEGER NOT NULL DEFAULT 0,
      max_uses INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ,
      is_vanity BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, invite_code)
    );

    CREATE TABLE IF NOT EXISTS invite_uses (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      invite_code VARCHAR(32) NOT NULL,
      inviter_id VARCHAR(20),
      invited_user_id VARCHAR(20) NOT NULL,
      invite_type VARCHAR(12) NOT NULL DEFAULT 'regular'
        CHECK (invite_type IN ('regular', 'vanity', 'unknown')),
      joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      account_created_at TIMESTAMPTZ,
      left_at TIMESTAMPTZ,
      rejoin_count INTEGER NOT NULL DEFAULT 0,
      UNIQUE (guild_id, invited_user_id, joined_at)
    );

    CREATE INDEX IF NOT EXISTS idx_invite_uses_inviter
      ON invite_uses(guild_id, inviter_id, joined_at DESC);
    CREATE INDEX IF NOT EXISTS idx_invite_uses_member
      ON invite_uses(guild_id, invited_user_id, joined_at DESC);

    ALTER TABLE invite_uses ADD COLUMN IF NOT EXISTS account_created_at TIMESTAMPTZ;

    CREATE TABLE IF NOT EXISTS community_reward_claims (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      source VARCHAR(12) NOT NULL CHECK (source IN ('bump','invite')),
      user_id VARCHAR(20) NOT NULL,
      threshold INTEGER NOT NULL CHECK (threshold > 0),
      coins BIGINT NOT NULL DEFAULT 0 CHECK (coins >= 0),
      xp BIGINT NOT NULL DEFAULT 0 CHECK (xp >= 0),
      claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (guild_id, source, user_id, threshold)
    );

    CREATE INDEX IF NOT EXISTS idx_community_reward_claims_user
      ON community_reward_claims(guild_id, user_id, claimed_at DESC);

    CREATE TABLE IF NOT EXISTS invite_reward_role_history (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      role_id VARCHAR(20) NOT NULL,
      first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, role_id)
    );

    CREATE TABLE IF NOT EXISTS invite_reward_levels (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      required_invites INTEGER NOT NULL CHECK (required_invites > 0),
      role_id VARCHAR(20) NOT NULL,
      reward_text VARCHAR(500) NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, required_invites),
      UNIQUE (guild_id, role_id)
    );

    CREATE TABLE IF NOT EXISTS vanity_progress (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      vanity_code VARCHAR(32),
      total_uses INTEGER NOT NULL DEFAULT 0 CHECK (total_uses >= 0),
      current_level SMALLINT NOT NULL DEFAULT 0 CHECK (current_level BETWEEN 0 AND 3),
      season_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_verified_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS vanity_level_rewards (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      level SMALLINT NOT NULL CHECK (level BETWEEN 1 AND 3),
      required_uses INTEGER NOT NULL CHECK (required_uses > 0),
      role_id VARCHAR(20),
      reward_text VARCHAR(500) NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, level)
    );

    ALTER TABLE invites_settings
      ADD COLUMN IF NOT EXISTS welcome_image_url TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS welcome_channel_id VARCHAR(20),
      ADD COLUMN IF NOT EXISTS log_channel_id VARCHAR(20),
      ADD COLUMN IF NOT EXISTS control_updated_at TIMESTAMPTZ;
    ALTER TABLE invites_settings
      ADD COLUMN IF NOT EXISTS vanity_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS vanity_levels JSONB NOT NULL DEFAULT '[]'::JSONB;
    ALTER TABLE vanity_progress
      ADD COLUMN IF NOT EXISTS last_discord_uses INTEGER NOT NULL DEFAULT 0;

    CREATE TABLE IF NOT EXISTS votes_user_stats (
      user_id VARCHAR(20) PRIMARY KEY,
      total_votes BIGINT NOT NULL DEFAULT 0 CHECK (total_votes >= 0),
      current_streak INTEGER NOT NULL DEFAULT 0 CHECK (current_streak >= 0),
      longest_streak INTEGER NOT NULL DEFAULT 0 CHECK (longest_streak >= 0),
      last_vote_at TIMESTAMPTZ,
      current_week_key VARCHAR(10),
      weekly_votes INTEGER NOT NULL DEFAULT 0 CHECK (weekly_votes >= 0),
      weekly_reward_claimed BOOLEAN NOT NULL DEFAULT FALSE,
      total_coins BIGINT NOT NULL DEFAULT 0 CHECK (total_coins >= 0),
      total_xp BIGINT NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS votes_events (
      event_id VARCHAR(128) PRIMARY KEY,
      user_id VARCHAR(20) NOT NULL,
      vote_type VARCHAR(20) NOT NULL DEFAULT 'upvote',
      is_weekend BOOLEAN NOT NULL DEFAULT FALSE,
      vote_units SMALLINT NOT NULL DEFAULT 1 CHECK (vote_units BETWEEN 1 AND 2),
      voted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      coins_awarded BIGINT NOT NULL DEFAULT 0 CHECK (coins_awarded >= 0),
      xp_awarded BIGINT NOT NULL DEFAULT 0 CHECK (xp_awarded >= 0),
      streak INTEGER NOT NULL DEFAULT 0,
      weekly_votes INTEGER NOT NULL DEFAULT 0,
      duplicate BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_votes_events_user_time ON votes_events(user_id, voted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_votes_events_time ON votes_events(voted_at DESC);
    CREATE TABLE IF NOT EXISTS votes_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      vote_channel_id VARCHAR(20),
      image_url TEXT NOT NULL DEFAULT '',
      show_public_notice BOOLEAN NOT NULL DEFAULT TRUE,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS partners_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE, request_channel_id VARCHAR(20), ticket_category_id VARCHAR(20), partner_category_id VARCHAR(20),
      staff_role_ids JSONB NOT NULL DEFAULT '[]'::JSONB, mention_everyone BOOLEAN NOT NULL DEFAULT TRUE,
      interval_days SMALLINT NOT NULL DEFAULT 7 CHECK(interval_days BETWEEN 1 AND 30), control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS partner_applications (
      id BIGSERIAL PRIMARY KEY, guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      requester_id VARCHAR(20) NOT NULL, server_name VARCHAR(100) NOT NULL, template TEXT NOT NULL, representative_user_id VARCHAR(20) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','failed')),
      ticket_channel_id VARCHAR(20), public_channel_id VARCHAR(20), approved_by VARCHAR(20),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_partner_applications_pending ON partner_applications(guild_id,status,created_at DESC);
    CREATE TABLE IF NOT EXISTS partners (
      id BIGSERIAL PRIMARY KEY, guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      application_id BIGINT UNIQUE REFERENCES partner_applications(id) ON DELETE SET NULL, server_name VARCHAR(100) NOT NULL,
      template TEXT NOT NULL, representative_user_id VARCHAR(20) NOT NULL, public_channel_id VARCHAR(20) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','ended')),
      next_reminder_at TIMESTAMPTZ NOT NULL, last_reminder_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_partners_due ON partners(status,next_reminder_at);
    CREATE TABLE IF NOT EXISTS partner_events (
      id BIGSERIAL PRIMARY KEY, partner_id BIGINT NOT NULL REFERENCES partners(id) ON DELETE CASCADE,
      actor_id VARCHAR(20), event_type VARCHAR(40) NOT NULL, details JSONB NOT NULL DEFAULT '{}'::JSONB, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_partner_events_history ON partner_events(partner_id,created_at DESC);

    CREATE TABLE IF NOT EXISTS profiles_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      reputation_enabled BOOLEAN NOT NULL DEFAULT TRUE,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS member_profiles (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      user_id VARCHAR(20) NOT NULL,
      biography VARCHAR(300) NOT NULL DEFAULT '',
      custom_title VARCHAR(40) NOT NULL DEFAULT '',
      accent_color VARCHAR(7) NOT NULL DEFAULT '#5865f2',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, user_id)
    );

    ALTER TABLE member_profiles ADD COLUMN IF NOT EXISTS custom_title VARCHAR(40) NOT NULL DEFAULT '';
    ALTER TABLE member_profiles ADD COLUMN IF NOT EXISTS accent_color VARCHAR(7) NOT NULL DEFAULT '#5865f2';

    CREATE TABLE IF NOT EXISTS reputation_cooldowns (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      giver_id VARCHAR(20) NOT NULL,
      last_given_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, giver_id)
    );

    CREATE TABLE IF NOT EXISTS reputation_events (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      giver_id VARCHAR(20) NOT NULL,
      receiver_id VARCHAR(20) NOT NULL,
      reason VARCHAR(200) NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (giver_id <> receiver_id)
    );

    CREATE INDEX IF NOT EXISTS idx_reputation_events_receiver
      ON reputation_events(guild_id, receiver_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_reputation_events_giver
      ON reputation_events(guild_id, giver_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS vanity_change_logs (
      id BIGSERIAL PRIMARY KEY,
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      previous_code VARCHAR(32),
      new_code VARCHAR(32),
      changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS automations_settings (
      guild_id VARCHAR(20) PRIMARY KEY REFERENCES guilds(id) ON DELETE CASCADE,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      rules JSONB NOT NULL DEFAULT '[]'::JSONB,
      control_updated_at TIMESTAMPTZ,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS automations_cooldowns (
      guild_id VARCHAR(20) NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
      rule_id VARCHAR(40) NOT NULL,
      user_id VARCHAR(20) NOT NULL,
      last_executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (guild_id, rule_id, user_id)
    );

    CREATE INDEX IF NOT EXISTS idx_automations_cooldowns_time
      ON automations_cooldowns(last_executed_at);
  `);

  console.log("[POSTGRESQL] Esquema inicial preparado.");
}
