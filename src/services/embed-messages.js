import { EmbedBuilder } from "discord.js";

const COLOR = 0x5865f2;
const MAX_EMBED_TEXT = 6000;

export function asEmbedPayload(payload) {
  if (typeof payload === "string") {
    payload = { content: payload };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  if (Array.isArray(payload.embeds) && payload.embeds.length) return payload;
  if (typeof payload.content !== "string" || !payload.content.trim()) return payload;

  const { content, ...rest } = payload;
  const text = content.slice(0, MAX_EMBED_TEXT);
  const chunks = [];
  for (let offset = 0; offset < text.length; offset += 4096) {
    chunks.push(new EmbedBuilder()
      .setColor(COLOR)
      .setDescription(text.slice(offset, offset + 4096))
      .setFooter({ text: "NEXUS BOT" })
      .setTimestamp());
  }
  return { ...rest, embeds: chunks };
}

export function replyEmbed(interaction, payload) {
  return interaction.reply(asEmbedPayload(payload));
}

export function followUpEmbed(interaction, payload) {
  return interaction.followUp(asEmbedPayload(payload));
}

export function editReplyEmbed(interaction, payload) {
  return interaction.editReply(asEmbedPayload(payload));
}

export function sendEmbed(target, payload) {
  if (!target?.send) return Promise.resolve(null);
  return target.send(asEmbedPayload(payload));
}
