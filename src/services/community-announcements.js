import { EmbedBuilder } from "discord.js";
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

        const chunks = String(announcement.announcement_message).match(/[\s\S]{1,4000}/g) || ["Anuncio de la comunidad."];
        const embeds = chunks.slice(0, 10).map((description, index) => {
          const embed = new EmbedBuilder()
            .setColor(0x5865f2)
            .setTitle(index === 0 ? "📢 Anuncio de la comunidad" : "📢 Anuncio · " + (index + 1))
            .setDescription(description)
            .setFooter({ text: "NEXUS BOT · Comunidad" });
          if (index === 0 && announcement.announcement_image_url) embed.setImage(announcement.announcement_image_url);
          return embed;
        });
        await channel.send({ embeds, allowedMentions: { parse: [] } });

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
