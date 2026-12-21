import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { replyEmbed, followUpEmbed } from "./embed-messages.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_COLOR = 0x5865f2;

export const profilesCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("perfil")
    .setDescription("Muestra tu perfil o el de otro miembro.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro cuyo perfil quieres consultar.").setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("perfil-editar")
    .setDescription("Actualiza la biografía de tu perfil.")
    .addStringOption(option => option.setName("biografia").setDescription("Texto breve que aparecerá en tu perfil.").setRequired(true).setMaxLength(300))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("perfil-personalizar")
    .setDescription("Personaliza el título y color de tu perfil. Función Premium.")
    .addStringOption(option => option.setName("titulo").setDescription("Título personalizado (máximo 40 caracteres).").setRequired(false).setMaxLength(40))
    .addStringOption(option => option.setName("color").setDescription("Color hexadecimal, por ejemplo #5865F2.").setRequired(false).setMaxLength(7))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("reputacion")
    .setDescription("Consulta la reputación de un miembro o el top del servidor.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro cuya reputación quieres consultar.").setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("dar-reputacion")
    .setDescription("Reconoce a un miembro con un punto de reputación.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro al que quieres reconocer.").setRequired(true))
    .addStringOption(option => option.setName("motivo").setDescription("Explica brevemente el reconocimiento.").setRequired(true).setMinLength(5).setMaxLength(200))
    .toJSON()
];

function safeText(value, max = 300) {
  return String(value || "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

async function fetchReputation(guildId, userId) {
  const result = await pool.query(
    "SELECT COUNT(*)::INTEGER AS score FROM reputation_events WHERE guild_id = $1 AND receiver_id = $2",
    [guildId, userId]
  );
  return Number(result.rows[0]?.score || 0);
}

async function handleProfile(interaction) {
  const target = interaction.options.getUser("usuario") || interaction.user;
  const member = await interaction.guild.members.fetch(target.id).catch(() => null);
  const [profileResult, reputation, levelsResult] = await Promise.all([
    pool.query("SELECT biography, custom_title, accent_color FROM member_profiles WHERE guild_id = $1 AND user_id = $2", [interaction.guildId, target.id]),
    fetchReputation(interaction.guildId, target.id),
    pool.query("SELECT total_xp, current_level, current_streak, longest_streak FROM levels_members WHERE guild_id = $1 AND user_id = $2", [interaction.guildId, target.id])
  ]);
  const profile = profileResult.rows[0];
  const levels = levelsResult.rows[0];
  const embed = new EmbedBuilder()
    .setColor(/^#[0-9a-fA-F]{6}$/.test(profile?.accent_color || "") ? Number.parseInt(profile.accent_color.slice(1), 16) : DEFAULT_COLOR)
    .setAuthor({ name: "Perfil de " + safeText(member?.displayName || target.username, 80), iconURL: target.displayAvatarURL() })
    .setThumbnail(target.displayAvatarURL({ size: 256 }))
    .setDescription([profile?.custom_title ? "**" + safeText(profile.custom_title, 40) + "**" : "", profile?.biography ? safeText(profile.biography) : "Este miembro todavía no ha escrito una biografía."].filter(Boolean).join("\n"))
    .addFields(
      { name: "Reputación", value: String(reputation), inline: true },
      { name: "Nivel", value: levels ? String(Number(levels.current_level)) : "Sin nivel", inline: true },
      { name: "Experiencia", value: levels ? Number(levels.total_xp).toLocaleString("es-ES") + " XP" : "0 XP", inline: true },
      { name: "Racha actual", value: levels ? Number(levels.current_streak) + " días" : "0 días", inline: true },
      { name: "Mejor racha", value: levels ? Number(levels.longest_streak) + " días" : "0 días", inline: true }
    )
    .setFooter({ text: "NEXUS BOT · Perfil del servidor" })
    .setTimestamp();
  await replyEmbed(interaction, { embeds: [embed] });
}

async function handleEditProfile(interaction) {
  const biography = safeText(interaction.options.getString("biografia"), 300);
  if (!biography) {
    await replyEmbed(interaction, { content: "La biografía no puede estar vacía.", ephemeral: true });
    return;
  }
  await pool.query(
    `INSERT INTO member_profiles (guild_id, user_id, biography)
     VALUES ($1, $2, $3)
     ON CONFLICT (guild_id, user_id)
     DO UPDATE SET biography = EXCLUDED.biography, updated_at = NOW()`,
    [interaction.guildId, interaction.user.id, biography]
  );
  await replyEmbed(interaction, { content: "Tu biografía se ha actualizado. Usa /perfil para verla.", ephemeral: true });
}

async function handleCustomizeProfile(interaction) {
  const premium = await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id = $1", [interaction.guildId]);
  if (premium.rows[0]?.premium_status !== "premium_permanent") {
    await replyEmbed(interaction, { content: "La personalización avanzada del perfil requiere NEXUS BOT PREMIUM.", ephemeral: true });
    return;
  }
  const title = interaction.options.getString("titulo");
  const color = interaction.options.getString("color");
  if (title === null && color === null) {
    await replyEmbed(interaction, { content: "Indica al menos un título o un color para personalizar tu perfil.", ephemeral: true });
    return;
  }
  if (color !== null && !/^#[0-9a-fA-F]{6}$/.test(color)) {
    await replyEmbed(interaction, { content: "El color debe tener formato hexadecimal, por ejemplo #5865F2.", ephemeral: true });
    return;
  }
  await pool.query(
    `INSERT INTO member_profiles (guild_id, user_id, custom_title, accent_color)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (guild_id, user_id) DO UPDATE SET
       custom_title = COALESCE($3, member_profiles.custom_title),
       accent_color = COALESCE($4, member_profiles.accent_color),
       updated_at = NOW()`,
    [interaction.guildId, interaction.user.id, title === null ? null : safeText(title, 40), color]
  );
  await replyEmbed(interaction, { content: "Tu estilo de perfil Premium se ha actualizado.", ephemeral: true });
}

async function handleReputation(interaction) {
  const target = interaction.options.getUser("usuario");
  if (target) {
    const score = await fetchReputation(interaction.guildId, target.id);
    const latest = await pool.query(
      `SELECT giver_id, reason, created_at FROM reputation_events
       WHERE guild_id = $1 AND receiver_id = $2 ORDER BY created_at DESC LIMIT 5`,
      [interaction.guildId, target.id]
    );
    const recent = latest.rows.length
      ? latest.rows.map(row => "• " + safeText(row.reason, 180)).join("\n")
      : "Todavía no ha recibido reconocimientos.";
    const embed = new EmbedBuilder()
      .setColor(DEFAULT_COLOR)
      .setTitle("Reputación de " + safeText(target.username, 80))
      .setThumbnail(target.displayAvatarURL())
      .setDescription("**" + score + " puntos**\n\n" + recent)
      .setFooter({ text: "Últimos 5 reconocimientos · NEXUS BOT" });
    await replyEmbed(interaction, { embeds: [embed] });
    return;
  }
  const top = await pool.query(
    `SELECT receiver_id, COUNT(*)::INTEGER AS score
     FROM reputation_events WHERE guild_id = $1
     GROUP BY receiver_id ORDER BY score DESC, receiver_id ASC LIMIT 10`,
    [interaction.guildId]
  );
  if (!top.rowCount) {
    await replyEmbed(interaction, { content: "Todavía no hay puntos de reputación en este servidor." });
    return;
  }
  const lines = await Promise.all(top.rows.map(async (row, index) => {
    const member = await interaction.guild.members.fetch(row.receiver_id).catch(() => null);
    return "**" + (index + 1) + ".** " + safeText(member?.displayName || "Miembro no disponible", 80) + " — **" + row.score + "** puntos";
  }));
  const embed = new EmbedBuilder().setColor(DEFAULT_COLOR).setTitle("Top de reputación · " + safeText(interaction.guild.name, 80)).setDescription(lines.join("\n"));
  await replyEmbed(interaction, { embeds: [embed] });
}

async function handleGiveReputation(interaction) {
  const target = interaction.options.getUser("usuario");
  const reason = safeText(interaction.options.getString("motivo"), 200);
  if (!target || target.bot || target.id === interaction.user.id) {
    await replyEmbed(interaction, { content: "Solo puedes reconocer a otro miembro; no puedes darte reputación a ti mismo ni a bots.", ephemeral: true });
    return;
  }
  const member = await interaction.guild.members.fetch(target.id).catch(() => null);
  if (!member) {
    await replyEmbed(interaction, { content: "Ese usuario no pertenece a este servidor.", ephemeral: true });
    return;
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const cooldown = await client.query(
      `INSERT INTO reputation_cooldowns (guild_id, giver_id, last_given_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (guild_id, giver_id)
       DO UPDATE SET last_given_at = NOW()
       WHERE reputation_cooldowns.last_given_at <= NOW() - INTERVAL '24 hours'
       RETURNING last_given_at`,
      [interaction.guildId, interaction.user.id]
    );
    if (!cooldown.rowCount) {
      const current = await client.query(
        "SELECT last_given_at FROM reputation_cooldowns WHERE guild_id = $1 AND giver_id = $2",
        [interaction.guildId, interaction.user.id]
      );
      await client.query("ROLLBACK");
      const last = new Date(current.rows[0]?.last_given_at || Date.now()).getTime();
      const remaining = Math.max(1, Math.ceil((DAY_MS - (Date.now() - last)) / 3600000));
      await replyEmbed(interaction, { content: "Ya has dado un punto de reputación recientemente. Podrás dar otro en aproximadamente " + remaining + " horas.", ephemeral: true });
      return;
    }
    await client.query(
      "INSERT INTO reputation_events (guild_id, giver_id, receiver_id, reason) VALUES ($1, $2, $3, $4)",
      [interaction.guildId, interaction.user.id, target.id, reason]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  await replyEmbed(interaction, { content: "Has reconocido a **" + safeText(member.displayName, 80) + "** con un punto de reputación. ¡Gracias por fomentar el buen ambiente!", ephemeral: true });
}

export async function handleProfilesInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  const handlers = {
    perfil: handleProfile,
    "perfil-editar": handleEditProfile,
    "perfil-personalizar": handleCustomizeProfile,
    reputacion: handleReputation,
    "dar-reputacion": handleGiveReputation
  };
  const handler = handlers[interaction.commandName];
  if (!handler) return;
  try {
    const settingsResult = await pool.query(
      "SELECT enabled, reputation_enabled FROM profiles_settings WHERE guild_id = $1",
      [interaction.guildId]
    );
    const settings = settingsResult.rows[0];
    if (!settings?.enabled) {
      await replyEmbed(interaction, { content: "El módulo Perfiles y reputación está desactivado en este servidor.", ephemeral: true });
      return;
    }
    if ((interaction.commandName === "reputacion" || interaction.commandName === "dar-reputacion") && !settings.reputation_enabled) {
      await replyEmbed(interaction, { content: "La función de reputación está desactivada en este servidor.", ephemeral: true });
      return;
    }
    await handler(interaction);
  } catch (error) {
    console.error("[PERFILES Y REPUTACIÓN] Error procesando comando:", error);
    const message = "No se pudo completar la operación de perfil o reputación. Inténtalo de nuevo más tarde.";
    if (interaction.deferred || interaction.replied) {
      await followUpEmbed(interaction, { content: message, ephemeral: true }).catch(() => {});
    } else {
      await replyEmbed(interaction, { content: message, ephemeral: true }).catch(() => {});
    }
  }
}
