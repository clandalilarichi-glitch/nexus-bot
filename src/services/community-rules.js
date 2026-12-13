import { pool } from "../database/database.js";

let publishing = false;

export async function publishPendingCommunityRules(client) {
  if (publishing) return { skipped: true };
  publishing = true;
  let published = 0;

  try {
    const result = await pool.query(`
      SELECT guild_id, rules_channel_id, rules_content, rules_image_url, rules_publish_requested_at
      FROM community_settings
      WHERE rules_enabled = TRUE
        AND rules_channel_id IS NOT NULL
        AND rules_content <> ''
        AND rules_publish_requested_at IS NOT NULL
        AND (
          rules_published_at IS NULL
          OR rules_publish_requested_at > rules_published_at
        )
      ORDER BY rules_publish_requested_at ASC
      LIMIT 25
    `);

    for (const rules of result.rows) {
      try {
        const channel = await client.channels.fetch(rules.rules_channel_id);
        if (!channel?.isTextBased() || typeof channel.send !== "function") {
          console.warn(`[COMUNIDAD] El canal de normas no es válido en ${rules.guild_id}.`);
          continue;
        }

        await channel.send({
          content: rules.rules_content,
          embeds: rules.rules_image_url ? [{ image: { url: rules.rules_image_url } }] : [],
          allowedMentions: { parse: [] }
        });

        await pool.query(
          `UPDATE community_settings
           SET rules_published_at = rules_publish_requested_at,
               updated_at = NOW()
           WHERE guild_id = $1
             AND rules_publish_requested_at = $2`,
          [rules.guild_id, rules.rules_publish_requested_at]
        );
        published += 1;
        console.log(`[COMUNIDAD] Normas publicadas en el servidor ${rules.guild_id}.`);
      } catch (error) {
        console.error(`[COMUNIDAD] No se pudieron publicar las normas en ${rules.guild_id}:`, error);
      }
    }

    return { success: true, published };
  } finally {
    publishing = false;
  }
}
