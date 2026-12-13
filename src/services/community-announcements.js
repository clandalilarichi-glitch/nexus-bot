import { pool } from "../database/database.js";

let publishing = false;

export async function publishPendingCommunityAnnouncements(client) {
  if (publishing) return { skipped: true };
  publishing = true;
  let published = 0;

  try {
    const result = await pool.query(`
      SELECT guild_id, announcements_channel_id, announcement_message,
             announcement_image_url, announcement_publish_requested_at
      FROM community_settings
      WHERE announcements_enabled = TRUE
        AND announcements_channel_id IS NOT NULL
        AND announcement_message <> ''
        AND announcement_publish_requested_at IS NOT NULL
        AND (
          announcement_published_at IS NULL
          OR announcement_publish_requested_at > announcement_published_at
        )
      ORDER BY announcement_publish_requested_at ASC
      LIMIT 25
    `);

    for (const announcement of result.rows) {
      try {
        const channel = await client.channels.fetch(announcement.announcements_channel_id);
        if (!channel?.isTextBased() || typeof channel.send !== "function") {
          console.warn(`[COMUNIDAD] El canal de anuncios no es válido en ${announcement.guild_id}.`);
          continue;
        }

        await channel.send({
          content: announcement.announcement_message,
          embeds: announcement.announcement_image_url ? [{ image: { url: announcement.announcement_image_url } }] : [],
          allowedMentions: { parse: [] }
        });

        await pool.query(
          `UPDATE community_settings
           SET announcement_published_at = announcement_publish_requested_at,
               updated_at = NOW()
           WHERE guild_id = $1
             AND announcement_publish_requested_at = $2`,
          [announcement.guild_id, announcement.announcement_publish_requested_at]
        );
        published += 1;
        console.log(`[COMUNIDAD] Anuncio publicado en el servidor ${announcement.guild_id}.`);
      } catch (error) {
        console.error(`[COMUNIDAD] No se pudo publicar el anuncio en ${announcement.guild_id}:`, error);
      }
    }

    return { success: true, published };
  } finally {
    publishing = false;
  }
}
