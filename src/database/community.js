import { pool } from "./database.js";

const JSON_FIELDS = new Set([
  "autorole_role_ids",
  "community_links",
  "featured_channel_ids"
]);

const ALLOWED_FIELDS = new Set([
  "enabled",
  "welcome_enabled",
  "welcome_channel_id",
  "welcome_message",
  "welcome_image_url",
  "welcome_embed_title", "welcome_embed_description", "welcome_embed_color", "welcome_embed_thumbnail_url",
  "goodbye_enabled",
  "goodbye_channel_id",
  "goodbye_message",
  "goodbye_image_url",
  "goodbye_embed_title", "goodbye_embed_description", "goodbye_embed_color", "goodbye_embed_thumbnail_url",
  "autorole_enabled",
  "autorole_role_ids",
  "presentation_enabled",
  "presentation_channel_id",
  "presentation_prompt",
  "presentation_questions",
  "community_description",
  "community_links",
  "featured_channel_ids",
  "announcements_channel_id",
  "announcements_enabled",
  "announcement_message",
  "announcement_publish_requested_at",
  "rules_enabled",
  "rules_channel_id",
  "rules_content",
  "rules_publish_requested_at",
  "guide_enabled",
  "guide_channel_id",
  "guide_content",
  "guide_publish_requested_at",
  "announcement_image_url", "rules_image_url", "guide_image_url", "daily_questions_image_url",
  "daily_questions_enabled", "daily_questions_channel_id", "daily_questions_frequency", "daily_questions_time", "daily_questions_custom",
  "control_updated_at"
]);

let embedColumnsReady;
async function ensureCommunityEmbedColumns() {
  if (!embedColumnsReady) {
    embedColumnsReady = pool.query("ALTER TABLE community_settings " +
      "ADD COLUMN IF NOT EXISTS welcome_embed_title VARCHAR(256) NOT NULL DEFAULT '👋 ¡Bienvenido/a!', " +
      "ADD COLUMN IF NOT EXISTS welcome_embed_description TEXT NOT NULL DEFAULT '', " +
      "ADD COLUMN IF NOT EXISTS welcome_embed_color VARCHAR(7) NOT NULL DEFAULT '#5865F2', " +
      "ADD COLUMN IF NOT EXISTS welcome_embed_thumbnail_url TEXT, " +
      "ADD COLUMN IF NOT EXISTS goodbye_embed_title VARCHAR(256) NOT NULL DEFAULT '💙 Hasta pronto', " +
      "ADD COLUMN IF NOT EXISTS goodbye_embed_description TEXT NOT NULL DEFAULT '', " +
      "ADD COLUMN IF NOT EXISTS goodbye_embed_color VARCHAR(7) NOT NULL DEFAULT '#5865F2', " +
      "ADD COLUMN IF NOT EXISTS goodbye_embed_thumbnail_url TEXT"
    ).catch(error => { embedColumnsReady = null; throw error; });
  }
  await embedColumnsReady;
}

export async function ensureCommunitySettings(guildId) {
  await ensureCommunityEmbedColumns();
  const result = await pool.query(
    `
      INSERT INTO community_settings (guild_id)
      VALUES ($1)
      ON CONFLICT (guild_id) DO UPDATE
        SET guild_id = EXCLUDED.guild_id
      RETURNING *
    `,
    [guildId]
  );

  return result.rows[0];
}

export async function getCommunitySettings(guildId) {
  const result = await pool.query(
    `
      SELECT *
      FROM community_settings
      WHERE guild_id = $1
    `,
    [guildId]
  );

  return result.rows[0] ?? null;
}

export async function updateCommunitySettings(guildId, settings) {
  const entries = Object.entries(settings).filter(([key]) =>
    ALLOWED_FIELDS.has(key)
  );

  if (entries.length === 0) {
    throw new Error("No hay ajustes válidos del módulo Comunidad.");
  }

  const values = [guildId];
  const assignments = entries.map(([key, value], index) => {
    if (JSON_FIELDS.has(key)) {
      if (!Array.isArray(value)) {
        throw new TypeError(`${key} debe ser una lista.`);
      }
      values.push(JSON.stringify(value));
      return `${key} = $${index + 2}::JSONB`;
    }

    values.push(value);
    return `${key} = $${index + 2}`;
  });

  assignments.push("updated_at = NOW()");

  const result = await pool.query(
    `
      UPDATE community_settings
      SET ${assignments.join(", ")}
      WHERE guild_id = $1
      RETURNING *
    `,
    values
  );

  return result.rows[0] ?? null;
}

export async function applyCommunityControlConfig(guildId, config, updatedAt) {
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) {
    throw new TypeError("La fecha de configuración de Comunidad no es válida.");
  }

  const settings = {
    enabled: Boolean(config.welcome_enabled || config.goodbye_enabled || config.autorole_enabled || config.presentation_enabled || config.announcements_enabled || config.rules_enabled || config.guide_enabled || config.daily_questions_enabled),
    welcome_enabled: Boolean(config.welcome_enabled),
    welcome_channel_id: config.welcome_channel_id || null,
    welcome_message: typeof config.welcome_message === "string" ? config.welcome_message : "¡Bienvenido/a {user} a {server}!",
    welcome_image_url: typeof config.welcome_image_url === "string" ? config.welcome_image_url : null,
    welcome_embed_title: typeof config.welcome_embed_title === "string" ? config.welcome_embed_title : "👋 ¡Bienvenido/a!",
    welcome_embed_description: typeof config.welcome_embed_description === "string" ? config.welcome_embed_description : "",
    welcome_embed_color: /^#[0-9a-fA-F]{6}$/.test(config.welcome_embed_color || "") ? config.welcome_embed_color : "#5865F2",
    welcome_embed_thumbnail_url: typeof config.welcome_embed_thumbnail_url === "string" ? config.welcome_embed_thumbnail_url : null,
    goodbye_enabled: Boolean(config.goodbye_enabled),
    goodbye_channel_id: config.goodbye_channel_id || null,
    goodbye_message: typeof config.goodbye_message === "string" ? config.goodbye_message : "¡{username} ha salido de {server}.",
    goodbye_image_url: typeof config.goodbye_image_url === "string" ? config.goodbye_image_url : null,
    goodbye_embed_title: typeof config.goodbye_embed_title === "string" ? config.goodbye_embed_title : "💙 Hasta pronto",
    goodbye_embed_description: typeof config.goodbye_embed_description === "string" ? config.goodbye_embed_description : "",
    goodbye_embed_color: /^#[0-9a-fA-F]{6}$/.test(config.goodbye_embed_color || "") ? config.goodbye_embed_color : "#5865F2",
    goodbye_embed_thumbnail_url: typeof config.goodbye_embed_thumbnail_url === "string" ? config.goodbye_embed_thumbnail_url : null,
    autorole_enabled: Boolean(config.autorole_enabled),
    autorole_role_ids: Array.isArray(config.autorole_role_ids) ? config.autorole_role_ids : [],
    presentation_enabled: Boolean(config.presentation_enabled),
    presentation_channel_id: config.presentation_channel_id || null,
    presentation_prompt: typeof config.presentation_prompt === "string" ? config.presentation_prompt : "¡Demos la bienvenida a {username}! Cuando quieras, cuéntanos algo sobre ti.",
    presentation_questions: typeof config.presentation_questions === "string" ? config.presentation_questions : "",
    community_description: typeof config.community_description === "string" ? config.community_description : "",
    community_links: Array.isArray(config.community_links) ? config.community_links : [],
    featured_channel_ids: Array.isArray(config.featured_channel_ids) ? config.featured_channel_ids : [],
    announcements_channel_id: config.announcements_channel_id || null,
    announcements_enabled: Boolean(config.announcements_enabled),
    announcement_message: typeof config.announcement_message === "string" ? config.announcement_message : "",
    announcement_publish_requested_at: config.announcement_publish_requested_at ? new Date(config.announcement_publish_requested_at).toISOString() : null,
    announcement_image_url: typeof config.announcement_image_url === "string" ? config.announcement_image_url : null,
    rules_enabled: Boolean(config.rules_enabled),
    rules_channel_id: config.rules_channel_id || null,
    rules_content: typeof config.rules_content === "string" ? config.rules_content : "",
    rules_publish_requested_at: config.rules_publish_requested_at ? new Date(config.rules_publish_requested_at).toISOString() : null,
    rules_image_url: typeof config.rules_image_url === "string" ? config.rules_image_url : null,
    guide_enabled: Boolean(config.guide_enabled),
    guide_channel_id: config.guide_channel_id || null,
    guide_content: typeof config.guide_content === "string" ? config.guide_content : "",
    guide_publish_requested_at: config.guide_publish_requested_at ? new Date(config.guide_publish_requested_at).toISOString() : null,
    guide_image_url: typeof config.guide_image_url === "string" ? config.guide_image_url : null,
    daily_questions_enabled: Boolean(config.daily_questions_enabled),
    daily_questions_channel_id: config.daily_questions_channel_id || null,
    daily_questions_frequency: config.daily_questions_frequency === "weekly" ? "weekly" : "daily",
    daily_questions_time: typeof config.daily_questions_time === "string" ? config.daily_questions_time : "18:00",
    daily_questions_custom: typeof config.daily_questions_custom === "string" ? config.daily_questions_custom : "",
    daily_questions_image_url: typeof config.daily_questions_image_url === "string" ? config.daily_questions_image_url : null,
    control_updated_at: timestamp.toISOString()
  };

  // Crea la fila antes de aplicar la configuración remota. Así los servidores
  // recién registrados reciben sus ajustes sin esperar a que entre un miembro.
  const current = await ensureCommunitySettings(guildId);
  if (current.control_updated_at && new Date(current.control_updated_at).getTime() >= timestamp.getTime()) {
    return null;
  }

  const result = await updateCommunitySettings(guildId, settings);
  return result;
}
