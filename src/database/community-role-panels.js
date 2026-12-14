import { pool } from "./database.js";

export async function isGuildPremium(guildId) {
  const result = await pool.query(
    `SELECT COALESCE(gs.premium_status, 'free') <> 'free' AS is_premium
       FROM guilds g
       LEFT JOIN guild_settings gs ON gs.guild_id = g.id
      WHERE g.id = $1`,
    [guildId]
  );
  return result.rows[0]?.is_premium === true;
}

export async function getCommunityRolePanel(messageId) {
  const result = await pool.query(
    `SELECT *
       FROM community_role_panels
       WHERE message_id = $1 AND enabled = TRUE`,
    [messageId]
  );

  return result.rows[0] ?? null;
}

export async function saveCommunityRolePanel({
  guildId,
  channelId,
  messageId,
  panelType = "buttons",
  selectionMode = "single",
  roleOptions,
  maxValues = 1
}) {
  if (!Array.isArray(roleOptions) || roleOptions.length === 0 || roleOptions.length > 25) {
    throw new TypeError("El panel debe contener entre 1 y 25 roles.");
  }

  if (!["buttons", "menu"].includes(panelType)) {
    throw new TypeError("Tipo de panel no válido.");
  }

  if (!["single", "multiple"].includes(selectionMode)) {
    throw new TypeError("Modo de selección no válido.");
  }

  const safeMax = Math.max(1, Math.min(25, Number(maxValues) || 1));
  const result = await pool.query(
    `INSERT INTO community_role_panels
       (guild_id, channel_id, message_id, panel_type, selection_mode, role_options, max_values)
     VALUES ($1, $2, $3, $4, $5, $6::JSONB, $7)
     ON CONFLICT (message_id) DO UPDATE SET
       guild_id = EXCLUDED.guild_id,
       channel_id = EXCLUDED.channel_id,
       panel_type = EXCLUDED.panel_type,
       selection_mode = EXCLUDED.selection_mode,
       role_options = EXCLUDED.role_options,
       max_values = EXCLUDED.max_values,
       enabled = TRUE,
       updated_at = NOW()
     RETURNING *`,
    [guildId, channelId, messageId, panelType, selectionMode, JSON.stringify(roleOptions), safeMax]
  );

  return result.rows[0];
}

export async function disableCommunityRolePanel(messageId) {
  await pool.query(
    "UPDATE community_role_panels SET enabled = FALSE, updated_at = NOW() WHERE message_id = $1",
    [messageId]
  );
}


export async function applyCommunityRolePanelConfig(guildId, panel, updatedAt) {
  if (!panel || typeof panel !== "object" || panel.enabled !== true) return null;
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) {
    throw new TypeError("La fecha del panel de roles no es válida.");
  }
  const result = await pool.query(
    `INSERT INTO community_role_panel_configs
       (guild_id, channel_id, title, panel_type, selection_mode, role_options, image_url, control_updated_at, enabled)
     VALUES ($1, $2, $3, $4, $5, $6::JSONB, $7, $8, TRUE)
     ON CONFLICT (guild_id) DO UPDATE SET
       channel_id = EXCLUDED.channel_id,
       title = EXCLUDED.title,
       panel_type = EXCLUDED.panel_type,
       selection_mode = EXCLUDED.selection_mode,
       role_options = EXCLUDED.role_options,
       image_url = EXCLUDED.image_url,
       control_updated_at = EXCLUDED.control_updated_at,
       enabled = TRUE,
       updated_at = NOW()
     WHERE community_role_panel_configs.control_updated_at < EXCLUDED.control_updated_at
     RETURNING *`,
    [
      guildId,
      panel.channel_id,
      panel.title,
      panel.type,
      panel.selection_mode,
      JSON.stringify(panel.role_options),
      panel.image_url || null,
      timestamp.toISOString()
    ]
  );
  return result.rows[0] ?? null;
}

export async function disableCommunityRolePanelConfig(guildId, updatedAt) {
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) {
    throw new TypeError("La fecha de desactivación del panel no es válida.");
  }
  const result = await pool.query(
    `UPDATE community_role_panel_configs
        SET enabled = FALSE, control_updated_at = $2, updated_at = NOW()
      WHERE guild_id = $1 AND control_updated_at < $2
      RETURNING *`,
    [guildId, timestamp.toISOString()]
  );
  const panel = result.rows[0] ?? null;
  if (panel?.message_id) {
    await disableCommunityRolePanel(panel.message_id);
  }
  return panel;
}

export async function getCommunityRolePanelConfig(guildId) {
  const result = await pool.query(
    `SELECT * FROM community_role_panel_configs
      WHERE guild_id = $1 AND enabled = TRUE`,
    [guildId]
  );
  return result.rows[0] ?? null;
}

export async function setCommunityRolePanelMessage(guildId, channelId, messageId, publishedHash) {
  await pool.query(
    `UPDATE community_role_panel_configs
       SET message_id = $3, published_channel_id = $2, published_hash = $4, updated_at = NOW()
       WHERE guild_id = $1`,
    [guildId, channelId, messageId, publishedHash]
  );
}
