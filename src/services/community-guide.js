import { pool } from "../database/database.js";

let publishing = false;

export async function publishPendingCommunityGuide(client) {
  if (publishing) return { skipped: true };
  publishing = true;
  let published = 0;

  try {
    const result = await pool.query(`
      SELECT guild_id, guide_channel_id, guide_content, guide_image_url, guide_publish_requested_at
      FROM community_settings
      WHERE guide_enabled = TRUE
        AND guide_channel_id IS NOT NULL
        AND guide_content <> ''
        AND guide_publish_requested_at IS NOT NULL
        AND (
          guide_published_at IS NULL
          OR guide_publish_requested_at > guide_published_at
        )
      ORDER BY guide_publish_requested_at ASC
      LIMIT 25
    `);

    for (const guide of result.rows) {
      try {
        const channel = await client.channels.fetch(guide.guide_channel_id);
        if (!channel?.isTextBased() || typeof channel.send !== "function") {
          console.warn(`[COMUNIDAD] El canal de la guía no es válido en ${guide.guild_id}.`);
          continue;
        }

        await channel.send({
          content: guide.guide_content,
          embeds: guide.guide_image_url ? [{ image: { url: guide.guide_image_url } }] : [],
          allowedMentions: { parse: [] }
        });

        await pool.query(
          `UPDATE community_settings
           SET guide_published_at = guide_publish_requested_at,
               updated_at = NOW()
           WHERE guild_id = $1
             AND guide_publish_requested_at = $2`,
          [guide.guild_id, guide.guide_publish_requested_at]
        );
        published += 1;
        console.log(`[COMUNIDAD] Guía del servidor publicada en ${guide.guild_id}.`);
      } catch (error) {
        console.error(`[COMUNIDAD] No se pudo publicar la guía en ${guide.guild_id}:`, error);
      }
    }

    return { success: true, published };
  } finally {
    publishing = false;
  }
}
