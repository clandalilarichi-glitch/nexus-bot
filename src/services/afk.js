import { EmbedBuilder, SlashCommandBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { getAfkConfig } from "../database/afk.js";

const mentionCooldowns = new Map();
const MENTION_COOLDOWN_MS = 15_000;

export const afkCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("afk")
    .setDescription("Activa tu estado de ausencia en este servidor.")
    .addStringOption(option =>
      option.setName("motivo")
        .setDescription("Motivo que verán quienes te mencionen.")
        .setMaxLength(300)
        .setRequired(false))
    .toJSON()
];

function afkEmbed(title, description, color = 0x5865f2) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle(title)
    .setDescription(description)
    .setFooter({ text: "NEXUS BOT · Sistema AFK" })
    .setTimestamp();
}

function renderPremiumTemplate(template, values, fallback) {
  if (typeof template !== "string" || !template.trim()) return fallback;
  return template
    .replaceAll("{user}", values.user || "")
    .replaceAll("{reason}", values.reason || "Sin motivo indicado")
    .replaceAll("{duration}", values.duration || "menos de un minuto")
    .slice(0, 4000);
}

export async function handleAfkInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "afk") return;
  if (!interaction.inGuild()) {
    await interaction.reply({
      embeds: [afkEmbed("Sistema AFK", "Este comando solo está disponible dentro de un servidor.", 0xed4245)],
      ephemeral: true
    });
    return;
  }

  const config = await getAfkConfig(interaction.guildId);
  if (!config.enabled) {
    await interaction.reply({ embeds: [afkEmbed("Sistema AFK desactivado", "Un administrador debe activar el módulo AFK desde NEXUS CONTROL.", 0xed4245)], ephemeral: true });
    return;
  }
  const reason = interaction.options.getString("motivo")?.trim() || "Sin motivo indicado";
  await pool.query(
    `INSERT INTO afk_status (guild_id, user_id, reason, since, updated_at)
     VALUES ($1, $2, $3, NOW(), NOW())
     ON CONFLICT (guild_id, user_id)
     DO UPDATE SET reason = EXCLUDED.reason, since = NOW(), updated_at = NOW()`,
    [interaction.guildId, interaction.user.id, reason]
  );

  await interaction.reply({
    embeds: [afkEmbed("🌙 Estado AFK activado", `Tu ausencia está activada.\n**Motivo:** ${reason}\n\nCuando vuelvas a escribir en este servidor, NEXUS BOT retirará automáticamente tu estado AFK.`)],
    allowedMentions: { parse: [] }
  });
}

export async function handleAfkMessage(message) {
  if (!message.guildId || message.author.bot || message.webhookId || message.system) return;

  try {
    const config = await getAfkConfig(message.guildId);
    if (!config.enabled) return;
    const cleared = config.auto_clear_on_message
      ? await pool.query(
          "DELETE FROM afk_status WHERE guild_id = $1 AND user_id = $2 RETURNING since",
          [message.guildId, message.author.id]
        )
      : { rowCount: 0, rows: [] };

    if (cleared.rowCount > 0) {
      const elapsed = Math.max(0, Math.floor((Date.now() - new Date(cleared.rows[0].since).getTime()) / 1000));
      const minutes = Math.floor(elapsed / 60);
      const duration = minutes >= 60
        ? `${Math.floor(minutes / 60)} h ${minutes % 60} min`
        : minutes > 0 ? `${minutes} min` : `${elapsed} s`;
      const fallback = `<@${message.author.id}> ya no está en modo AFK.\n**Tiempo de ausencia:** ${duration}`;
      const description = config.isPremium
        ? renderPremiumTemplate(config.return_message, { user: `<@${message.author.id}>`, duration }, fallback)
        : fallback;
      await message.channel.send({
        embeds: [afkEmbed("☀️ ¡Bienvenido/a de vuelta!", description)],
        allowedMentions: { users: [message.author.id], parse: [] }
      }).catch(error => console.error("[AFK] No se pudo anunciar el regreso:", error));
    }

    if (!config.notify_mentions) return;
    const mentionedIds = [...new Set(message.mentions.users
      .filter(user => !user.bot && user.id !== message.author.id)
      .map(user => user.id))].slice(0, 10);
    if (mentionedIds.length === 0) return;

    const result = await pool.query(
      "SELECT user_id, reason, since FROM afk_status WHERE guild_id = $1 AND user_id = ANY($2::varchar[])",
      [message.guildId, mentionedIds]
    );
    if (result.rowCount === 0) return;

    const now = Date.now();
    const available = result.rows.filter(row => {
      const key = `${message.guildId}:${message.channelId}:${row.user_id}`;
      const lastSent = mentionCooldowns.get(key) || 0;
      if (now - lastSent < MENTION_COOLDOWN_MS) return false;
      mentionCooldowns.set(key, now);
      return true;
    });
    if (available.length === 0) return;

    if (mentionCooldowns.size > 2000) {
      for (const [key, timestamp] of mentionCooldowns) {
        if (now - timestamp > MENTION_COOLDOWN_MS * 4) mentionCooldowns.delete(key);
      }
    }

    const lines = available.map(row => {
      const since = Math.max(0, Math.floor((now - new Date(row.since).getTime()) / 60000));
      const duration = since >= 60 ? `${Math.floor(since / 60)} h ${since % 60} min` : `${since} min`;
      const fallback = `<@${row.user_id}> — ${row.reason}\n**Tiempo AFK:** ${duration}`;
      return config.isPremium
        ? renderPremiumTemplate(config.mention_message, { user: `<@${row.user_id}>`, reason: row.reason, duration }, fallback)
        : fallback;
    });
    await message.reply({
      embeds: [afkEmbed("🌙 Miembro/s en modo AFK", lines.join("\n\n").slice(0, 3900))],
      allowedMentions: { parse: [] }
    });
  } catch (error) {
    console.error("[AFK] Error procesando el mensaje:", error);
  }
}
