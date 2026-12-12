import { pool } from "./database.js";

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
  selectionMode = "single",
  roleOptions,
  maxValues = 1
}) {
  if (!Array.isArray(roleOptions) || roleOptions.length === 0 || roleOptions.length > 25) {
    throw new TypeError("El panel debe contener entre 1 y 25 roles.");
  }

  if (!["single", "multiple"].includes(selectionMode)) {
    throw new TypeError("Modo de selección no válido.");
  }

  const safeMax = Math.max(1, Math.min(25, Number(maxValues) || 1));
  const result = await pool.query(
    `INSERT INTO community_role_panels
       (guild_id, channel_id, message_id, selection_mode, role_options, max_values)
     VALUES ($1, $2, $3, $4, $5::JSONB, $6)
     ON CONFLICT (message_id) DO UPDATE SET
       guild_id = EXCLUDED.guild_id,
       channel_id = EXCLUDED.channel_id,
       selection_mode = EXCLUDED.selection_mode,
       role_options = EXCLUDED.role_options,
       max_values = EXCLUDED.max_values,
       enabled = TRUE,
       updated_at = NOW()
     RETURNING *`,
    [guildId, channelId, messageId, selectionMode, JSON.stringify(roleOptions), safeMax]
  );

  return result.rows[0];
}

export async function disableCommunityRolePanel(messageId) {
  await pool.query(
    "UPDATE community_role_panels SET enabled = FALSE, updated_at = NOW() WHERE message_id = $1",
    [messageId]
  );
}
