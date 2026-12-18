import { pool } from "./database.js";

export async function getCommunityRolePanel(messageId) {
  const result = await pool.query(
    `SELECT * FROM community_role_panels
      WHERE message_id = $1 AND enabled = TRUE`,
    [messageId]
  );
  return result.rows[0] ?? null;
}

export async function saveCommunityRolePanel({ guildId, channelId, messageId, panelType = "buttons", selectionMode = "single", roleOptions, maxValues = 1 }) {
  if (!Array.isArray(roleOptions) || roleOptions.length < 1 || roleOptions.length > 25) throw new TypeError("El panel debe contener entre 1 y 25 roles.");
  if (!["buttons", "menu", "reactions"].includes(panelType)) throw new TypeError("Tipo de panel no válido.");
  if (panelType === "reactions" && roleOptions.some(option => typeof option?.emoji !== "string" || !option.emoji.trim())) {
    throw new TypeError("Cada rol de un panel por reacciones debe tener un emoji.");
  }
  if (!["single", "multiple"].includes(selectionMode)) throw new TypeError("Modo de selección no válido.");
  const safeMax = Math.max(1, Math.min(25, Number(maxValues) || 1));
  const result = await pool.query(
    `INSERT INTO community_role_panels (guild_id, channel_id, message_id, panel_type, selection_mode, role_options, max_values)
     VALUES ($1,$2,$3,$4,$5,$6::JSONB,$7)
     ON CONFLICT (message_id) DO UPDATE SET guild_id=EXCLUDED.guild_id, channel_id=EXCLUDED.channel_id,
       panel_type=EXCLUDED.panel_type, selection_mode=EXCLUDED.selection_mode, role_options=EXCLUDED.role_options,
       max_values=EXCLUDED.max_values, enabled=TRUE, updated_at=NOW() RETURNING *`,
    [guildId, channelId, messageId, panelType, selectionMode, JSON.stringify(roleOptions), safeMax]
  );
  return result.rows[0];
}

export async function disableCommunityRolePanel(messageId) {
  await pool.query("UPDATE community_role_panels SET enabled=FALSE, updated_at=NOW() WHERE message_id=$1", [messageId]);
}

export async function applyCommunityRolePanelConfig(guildId, panel, updatedAt) {
  if (!panel || typeof panel !== "object" || typeof panel.id !== "string" || !/^[a-zA-Z0-9_-]{1,40}$/.test(panel.id)) {
    throw new TypeError("El identificador del panel de roles no es válido.");
  }
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) throw new TypeError("La fecha del panel de roles no es válida.");
  if (panel.enabled !== true && panel.enabled !== false) throw new TypeError("El estado del panel no es válido.");
  if (panel.enabled === true && (!Array.isArray(panel.role_options) || panel.role_options.length < 1 || panel.role_options.length > 25)) {
    throw new TypeError("El panel debe incluir entre 1 y 25 roles.");
  }
  const panelType = panel.type || "buttons";
  if (!["buttons", "menu", "reactions"].includes(panelType)) throw new TypeError("Tipo de panel no válido.");
  if (panel.enabled === true && panelType === "reactions" &&
      panel.role_options.some(option => typeof option?.emoji !== "string" || !option.emoji.trim())) {
    throw new TypeError("Cada rol de un panel por reacciones debe tener un emoji.");
  }
  const result = await pool.query(
    `INSERT INTO community_role_panel_configs_v2
      (guild_id,panel_id,channel_id,title,panel_type,selection_mode,role_options,image_url,control_updated_at,enabled)
     VALUES ($1,$2,$3,$4,$5,$6,$7::JSONB,$8,$9,$10)
     ON CONFLICT (guild_id,panel_id) DO UPDATE SET
       channel_id=EXCLUDED.channel_id,title=EXCLUDED.title,panel_type=EXCLUDED.panel_type,
       selection_mode=EXCLUDED.selection_mode,role_options=EXCLUDED.role_options,image_url=EXCLUDED.image_url,
       control_updated_at=EXCLUDED.control_updated_at,enabled=EXCLUDED.enabled,updated_at=NOW()
     WHERE community_role_panel_configs_v2.control_updated_at < EXCLUDED.control_updated_at
     RETURNING *`,
    [guildId,panel.id,panel.channel_id || null,panel.title || "Elige tus roles",panelType,
     panel.selection_mode || "single",JSON.stringify(panel.role_options || []),panel.image_url || null,
     timestamp.toISOString(),panel.enabled]
  );
  return result.rows[0] ?? null;
}

export async function disableCommunityRolePanelConfig(guildId, panelId, updatedAt) {
  const timestamp = new Date(updatedAt);
  if (Number.isNaN(timestamp.getTime())) throw new TypeError("La fecha de desactivación del panel no es válida.");
  const result = await pool.query(
    `UPDATE community_role_panel_configs_v2 SET enabled=FALSE,control_updated_at=$3,updated_at=NOW()
      WHERE guild_id=$1 AND panel_id=$2 AND control_updated_at < $3 RETURNING *`,
    [guildId,panelId,timestamp.toISOString()]
  );
  const panel = result.rows[0] ?? null;
  if (panel?.message_id) await disableCommunityRolePanel(panel.message_id);
  return panel;
}

export async function getCommunityRolePanelConfig(guildId, panelId) {
  const result = await pool.query(
    `SELECT * FROM community_role_panel_configs_v2
      WHERE guild_id=$1 AND panel_id=$2 AND enabled=TRUE`,
    [guildId,panelId]
  );
  return result.rows[0] ?? null;
}

export async function listCommunityRolePanelConfigs(guildId) {
  const result = await pool.query(
    "SELECT * FROM community_role_panel_configs_v2 WHERE guild_id=$1",
    [guildId]
  );
  return result.rows;
}

export async function setCommunityRolePanelMessage(guildId, panelId, channelId, messageId, publishedHash) {
  await pool.query(
    `UPDATE community_role_panel_configs_v2
       SET message_id=$4,published_channel_id=$3,published_hash=$5,updated_at=NOW()
       WHERE guild_id=$1 AND panel_id=$2`,
    [guildId,panelId,channelId,messageId,publishedHash]
  );
}
