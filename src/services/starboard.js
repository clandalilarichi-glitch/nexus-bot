import { EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";

const configs = new Map();
const DEFAULTS = Object.freeze({
  enabled: false, channel_id: "", threshold: 3, emoji: "⭐",
  excluded_channel_ids: [], excluded_user_ids: [],
  allow_self_star: false, include_images: true
});

export function replaceStarboardConfigurations(items = []) {
  configs.clear();
  for (const item of items) {
    if (!/^\d{17,20}$/.test(item?.guildId || "")) continue;
    const raw = item.config && typeof item.config === "object" ? item.config : {};
    const threshold = Number(raw.threshold);
    configs.set(item.guildId, {
      ...DEFAULTS, ...raw,
      enabled: raw.enabled === true,
      channel_id: /^\d{17,20}$/.test(raw.channel_id || "") ? raw.channel_id : "",
      threshold: Number.isInteger(threshold) ? Math.min(25, Math.max(1, threshold)) : 3,
      emoji: typeof raw.emoji === "string" && raw.emoji.trim() ? raw.emoji.trim().slice(0, 100) : "⭐",
      excluded_channel_ids: Array.isArray(raw.excluded_channel_ids) ? raw.excluded_channel_ids.filter(id => /^\d{17,20}$/.test(id)) : [],
      excluded_user_ids: Array.isArray(raw.excluded_user_ids) ? raw.excluded_user_ids.filter(id => /^\d{17,20}$/.test(id)) : [],
      allow_self_star: raw.allow_self_star === true,
      include_images: raw.include_images !== false
    });
  }
  return configs.size;
}

function emojiMatches(reaction, configured) {
  const customId = configured.match(/^<a?:[a-zA-Z0-9_]+:(\d{17,20})>$/)?.[1];
  return customId ? reaction.emoji.id === customId : reaction.emoji.name === configured;
}

async function countHumanReactions(reaction) {
  const users = await reaction.users.fetch({ limit: 100 });
  return users.filter(user => !user.bot).size;
}

function buildStarboardEmbed(message, count, includeImages = true) {
  const content = (message.content || "").trim();
  const description = content ? content.slice(0, 3500) : "*Mensaje sin texto*";
  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setAuthor({ name: message.author.tag, iconURL: message.author.displayAvatarURL() })
    .setDescription(description)
    .addFields({ name: "Enlace al mensaje", value: `[Ir al mensaje original](${message.url})` })
    .setFooter({ text: `⭐ ${count} reacción(es) · #${message.channel.name}` })
    .setTimestamp(message.createdAt);
  if (message.guild?.iconURL()) embed.setThumbnail(message.guild.iconURL());
  if (includeImages && message.attachments.size && message.attachments.first()?.contentType?.startsWith("image/")) {
    embed.setImage(message.attachments.first().url);
  }
  return embed;
}

async function resolveMessage(reaction) {
  if (reaction.partial) await reaction.fetch();
  if (reaction.message?.partial) await reaction.message.fetch();
  return reaction.message;
}

export async function handleStarboardReaction(reaction, user, removed = false) {
  try {
    const message = await resolveMessage(reaction);
    if (!message?.guildId || !message.guild || !message.author || message.author.bot || user?.bot) return false;
    const config = configs.get(message.guildId);
    if (!config?.enabled || !config.channel_id || !emojiMatches(reaction, config.emoji)) return false;
    if (config.excluded_channel_ids.includes(message.channelId) || config.excluded_user_ids.includes(message.author.id)) return true;
    if (!config.allow_self_star && user.id === message.author.id) return true;
    const count = await countHumanReactions(reaction);
    const existing = await pool.query(
      "SELECT starboard_message_id FROM starboard_messages WHERE guild_id=$1 AND source_message_id=$2",
      [message.guildId, message.id]
    );
    const targetChannel = await message.guild.channels.fetch(config.channel_id).catch(() => null);
    if (!targetChannel?.isTextBased() || !targetChannel.send) return true;

    if (count < config.threshold) {
      if (existing.rows[0]?.starboard_message_id) {
        const posted = await targetChannel.messages.fetch(existing.rows[0].starboard_message_id).catch(() => null);
        if (posted) await posted.delete().catch(() => null);
      }
      await pool.query("DELETE FROM starboard_messages WHERE guild_id=$1 AND source_message_id=$2", [message.guildId, message.id]);
      return true;
    }

    const embed = buildStarboardEmbed(message, count, config.include_images);
    if (existing.rows[0]?.starboard_message_id) {
      const posted = await targetChannel.messages.fetch(existing.rows[0].starboard_message_id).catch(() => null);
      if (posted) {
        await posted.edit({ embeds: [embed], allowedMentions: { parse: [] } });
        await pool.query(
          "UPDATE starboard_messages SET star_count=$3, updated_at=NOW() WHERE guild_id=$1 AND source_message_id=$2",
          [message.guildId, message.id, count]
        );
        return true;
      }
    }

    const posted = await targetChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    await pool.query(
      `INSERT INTO starboard_messages (guild_id,source_message_id,source_channel_id,starboard_message_id,star_count)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (guild_id,source_message_id) DO UPDATE SET
         starboard_message_id=EXCLUDED.starboard_message_id,star_count=EXCLUDED.star_count,updated_at=NOW()`,
      [message.guildId, message.id, message.channelId, posted.id, count]
    );
    return true;
  } catch (error) {
    if ([10008, 10003, 10004].includes(error?.code)) return false;
    console.error("[STARBOARD] Error procesando reacción:", error);
    return false;
  }
}
