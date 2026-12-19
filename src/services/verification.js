import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle
} from "discord.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  getVerificationSettings, setVerificationPanelMessage, clearVerificationPanelMessage,
  getVerificationChallenge, saveVerificationChallenge,
  incrementVerificationChallengeAttempts, deleteVerificationChallenge,
  deleteExpiredVerificationChallenges
} from "../database/verification.js";
import { getGuildSettings } from "../database/guilds.js";

function hashAnswer(answer, salt) {
  return createHash("sha256").update(salt + ":" + answer).digest("hex");
}

function answerMatches(answer, challenge) {
  const expected = Buffer.from(challenge.answer_hash, "hex");
  const actual = Buffer.from(hashAnswer(answer, challenge.answer_salt), "hex");
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

async function sendVerificationLog(guild, settings, member, success, reason) {
  if (!settings.log_channel_id) return;
  const channel = await guild.channels.fetch(settings.log_channel_id).catch(() => null);
  if (!channel?.isTextBased()) return;
  const embed = new EmbedBuilder()
    .setColor(success ? 0x35c98b : 0xe05b67)
    .setTitle(success ? "Miembro verificado" : "Verificación no completada")
    .setDescription(`Usuario: <@${member.id}>\nResultado: ${reason}`)
    .setTimestamp();
  await channel.send({ embeds: [embed] }).catch(error => console.error("[VERIFICACIÓN] No se pudo enviar el registro:", error));
}

async function completeVerification(interaction, settings) {
  const guild = interaction.guild;
  const member = await guild.members.fetch(interaction.user.id);
  const role = await guild.roles.fetch(settings.verified_role_id).catch(() => null);
  if (!role || !role.editable || role.managed) {
    await replyEmbed(interaction, { content: "No puedo asignar el rol configurado. Comprueba la jerarquía y los permisos de NEXUS BOT.", ephemeral: true });
    return;
  }
  if (member.roles.cache.has(role.id)) {
    await replyEmbed(interaction, { content: "Tu cuenta ya está verificada.", ephemeral: true });
    return;
  }
  const accountAgeDays = (Date.now() - interaction.user.createdTimestamp) / 86400000;
  if (settings.block_suspicious_accounts && accountAgeDays < settings.min_account_age_days) {
    await replyEmbed(interaction, { content: `Tu cuenta debe tener al menos ${settings.min_account_age_days} días para completar la verificación. Contacta con el equipo del servidor si necesitas ayuda.`, ephemeral: true });
    await sendVerificationLog(guild, settings, member, false, "Cuenta por debajo de la antigüedad mínima");
    return;
  }
  const pendingRole = settings.unverified_role_id && member.roles.cache.has(settings.unverified_role_id)
    ? await guild.roles.fetch(settings.unverified_role_id).catch(() => null)
    : null;
  if (settings.unverified_role_id && member.roles.cache.has(settings.unverified_role_id) &&
      (!pendingRole || !pendingRole.editable || pendingRole.managed)) {
    await replyEmbed(interaction, { content: "No puedo retirar el rol de acceso pendiente. Comprueba la jerarquía y los permisos de NEXUS BOT.", ephemeral: true });
    return;
  }
  try {
    await member.roles.add(role, "Verificación completada mediante NEXUS BOT");
  } catch (error) {
    console.error("[VERIFICACIÓN] No se pudo asignar el rol verificado:", error);
    await replyEmbed(interaction, { content: "No he podido asignarte el rol verificado. Contacta con el equipo del servidor.", ephemeral: true });
    return;
  }
  if (pendingRole) {
    try {
      await member.roles.remove(pendingRole, "Verificación completada mediante NEXUS BOT");
    } catch (error) {
      console.error("[VERIFICACIÓN] Se asignó el rol verificado, pero no se pudo retirar el rol pendiente:", error);
    }
  }
  await replyEmbed(interaction, { content: "¡Verificación completada! Ya tienes acceso al servidor.", ephemeral: true });
  await sendVerificationLog(guild, settings, member, true, "Rol de verificado asignado");
}

export async function publishVerificationPanel(client, guildId) {
  const settings = await getVerificationSettings(guildId);
  const guild = client.guilds.cache.get(guildId);
  if (!settings?.enabled) {
    if (guild && settings?.panel_channel_id && settings?.panel_message_id) {
      const oldChannel = await guild.channels.fetch(settings.panel_channel_id).catch(() => null);
      const oldMessage = oldChannel?.isTextBased() ? await oldChannel.messages.fetch(settings.panel_message_id).catch(() => null) : null;
      if (oldMessage) await oldMessage.delete().catch(() => {});
      await clearVerificationPanelMessage(guildId);
    }
    return { success: false, reason: "module_disabled" };
  }
  if (!guild) return { success: false, reason: "guild_not_found" };
  const channel = await guild.channels.fetch(settings.verification_channel_id).catch(() => null);
  if (!channel?.isTextBased() || !channel.permissionsFor(guild.members.me)?.has(["ViewChannel", "ReadMessageHistory", "SendMessages", "EmbedLinks"])) {
    return { success: false, reason: "channel_or_permissions_unavailable" };
  }
  const embed = new EmbedBuilder()
    .setColor(0x397ce2)
    .setTitle("Verificación de acceso")
    .setDescription("Pulsa el botón para completar la verificación y obtener acceso al servidor.")
    .setFooter({ text: "NEXUS BOT · Sistema de verificación" });
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("nexus:verification:start").setLabel("Verificarme").setStyle(ButtonStyle.Primary).setEmoji("🔐")
  );
  if (settings.panel_channel_id && settings.panel_message_id) {
    const previousChannel = await guild.channels.fetch(settings.panel_channel_id).catch(() => null);
    const previousMessage = previousChannel?.isTextBased()
      ? await previousChannel.messages.fetch(settings.panel_message_id).catch(() => null)
      : null;
    if (previousMessage && previousChannel.id === channel.id) {
      return { success: true, messageId: previousMessage.id, unchanged: true };
    }
    if (previousMessage) await previousMessage.delete().catch(() => {});
  }
  const message = await channel.send({ embeds: [embed], components: [row] });
  await setVerificationPanelMessage(guildId, channel.id, message.id);
  return { success: true, messageId: message.id };
}

async function startChallenge(interaction, settings) {
  await deleteExpiredVerificationChallenges();
  let question = settings.question_prompt || "Resuelve la operación";
  let answer = "";
  if (settings.method === "captcha") {
    const a = Math.floor(Math.random() * 8) + 2;
    const b = Math.floor(Math.random() * 8) + 2;
    question = `¿Cuánto es ${a} + ${b}?`;
    answer = String(a + b);
  } else {
    answer = String(settings.question_answer || "").trim().toLowerCase();
  }
  if (!answer) {
    await replyEmbed(interaction, { content: "La verificación no está configurada correctamente. Avisa al equipo del servidor.", ephemeral: true });
    return;
  }

  let challenge = await getVerificationChallenge(interaction.guildId, interaction.user.id);
  const now = Date.now();
  if (challenge?.locked_until && new Date(challenge.locked_until).getTime() > now) {
    const minutes = Math.ceil((new Date(challenge.locked_until).getTime() - now) / 60000);
    await replyEmbed(interaction, { content: `Has agotado los intentos. Podrás volver a intentarlo en ${minutes} minuto(s).`, ephemeral: true });
    return;
  }
  if (challenge?.expires_at && new Date(challenge.expires_at).getTime() <= now) {
    await deleteVerificationChallenge(interaction.guildId, interaction.user.id);
    challenge = null;
  }
  if (challenge?.locked_until && new Date(challenge.locked_until).getTime() <= now) {
    await deleteVerificationChallenge(interaction.guildId, interaction.user.id);
    challenge = null;
  }
  if (!challenge) {
    const salt = randomBytes(16).toString("hex");
    const expiresAt = new Date(now + settings.timeout_minutes * 60000);
    await saveVerificationChallenge(interaction.guildId, interaction.user.id, {
      answerHash: hashAnswer(answer, salt),
      answerSalt: salt,
      prompt: question,
      expiresAt,
      maxAttempts: settings.max_attempts,
      autoKick: settings.auto_kick
    });
    challenge = await getVerificationChallenge(interaction.guildId, interaction.user.id);
  }
  if (!challenge) throw new Error("No se pudo guardar el reto de verificación.");
  const modal = new ModalBuilder()
    .setCustomId("nexus:verification:answer")
    .setTitle("Verificación NEXUS");
  const field = new TextInputBuilder()
    .setCustomId("answer")
    .setLabel("Tu respuesta")
    .setPlaceholder(challenge.prompt.slice(0, 100))
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMaxLength(100);
  modal.addComponents(new ActionRowBuilder().addComponents(field));
  await interaction.showModal(modal);
}

export async function handleVerificationMemberAdd(member) {
  try {
    const settings = await getVerificationSettings(member.guild.id);
    if (!settings?.enabled || !settings.unverified_role_id) return false;
    const role = await member.guild.roles.fetch(settings.unverified_role_id).catch(() => null);
    if (!role || !role.editable || role.managed) {
      console.warn(`[VERIFICACIÓN] No se pudo asignar el rol de acceso restringido en ${member.guild.id}.`);
      return false;
    }
    await member.roles.add(role, "Acceso pendiente de verificación NEXUS BOT");
    return true;
  } catch (error) {
    console.error("[VERIFICACIÓN] No se pudo aplicar el rol de acceso restringido:", error);
    return false;
  }
}

export async function handleVerificationInteraction(interaction) {
  const isStart = interaction.isButton() && interaction.customId === "nexus:verification:start";
  const isAnswer = interaction.isModalSubmit() && interaction.customId === "nexus:verification:answer";
  if (!isStart && !isAnswer) return false;
  try {
    if (!interaction.guild || !interaction.guildId) {
      await replyEmbed(interaction, { content: "Esta verificación solo funciona dentro de un servidor.", ephemeral: true });
      return true;
    }
    const settings = await getVerificationSettings(interaction.guildId);
    if (!settings?.enabled) {
      await replyEmbed(interaction, { content: "La verificación no está activa en este servidor.", ephemeral: true });
      return true;
    }
    if (isStart) {
      const guildSettings = await getGuildSettings(interaction.guildId);
      const premium = guildSettings?.premium_status === "premium_permanent";
      const premiumOptions = settings.method !== "buttons" || settings.auto_kick || settings.block_suspicious_accounts;
      if (premiumOptions && !premium) {
        await replyEmbed(interaction, { content: "Esta opción requiere NEXUS BOT PREMIUM.", ephemeral: true });
        return true;
      }
      if (settings.method === "buttons") await completeVerification(interaction, settings);
      else await startChallenge(interaction, settings);
      return true;
    }
    const guildSettings = await getGuildSettings(interaction.guildId);
    if (guildSettings?.premium_status !== "premium_permanent") {
      await replyEmbed(interaction, { content: "Esta opción requiere NEXUS BOT PREMIUM.", ephemeral: true });
      return true;
    }
    const challenge = await getVerificationChallenge(interaction.guildId, interaction.user.id);
    const now = Date.now();
    if (challenge?.locked_until && new Date(challenge.locked_until).getTime() > now) {
      const minutes = Math.ceil((new Date(challenge.locked_until).getTime() - now) / 60000);
      await replyEmbed(interaction, { content: `Has agotado los intentos. Podrás volver a intentarlo en ${minutes} minuto(s).`, ephemeral: true });
      return true;
    }
    if (!challenge || new Date(challenge.expires_at).getTime() <= now) {
      await deleteVerificationChallenge(interaction.guildId, interaction.user.id);
      await replyEmbed(interaction, { content: "La verificación ha caducado. Pulsa de nuevo el botón del panel.", ephemeral: true });
      return true;
    }
    const answer = interaction.fields.getTextInputValue("answer").trim().toLowerCase();
    if (!answerMatches(answer, challenge)) {
      const lockUntil = new Date(now + settings.timeout_minutes * 60000);
      const updated = await incrementVerificationChallengeAttempts(interaction.guildId, interaction.user.id, lockUntil);
      if (!updated) {
        const latest = await getVerificationChallenge(interaction.guildId, interaction.user.id);
        if (latest?.locked_until && new Date(latest.locked_until).getTime() > Date.now()) {
          const minutes = Math.ceil((new Date(latest.locked_until).getTime() - Date.now()) / 60000);
          await replyEmbed(interaction, { content: `Has agotado los intentos. Podrás volver a intentarlo en ${minutes} minuto(s).`, ephemeral: true });
        } else {
          await replyEmbed(interaction, { content: "La verificación ha caducado. Pulsa de nuevo el botón del panel.", ephemeral: true });
        }
        return true;
      }
      if (updated.locked_until) {
        await replyEmbed(interaction, { content: "Has agotado los intentos de verificación. Tendrás que esperar antes de volver a intentarlo.", ephemeral: true });
        if (updated.auto_kick) {
          const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
          if (member?.kickable) await member.kick("No superó la verificación de NEXUS BOT").catch(() => null);
        }
        const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
        if (member) await sendVerificationLog(interaction.guild, settings, member, false, "Intentos agotados");
      } else {
        await replyEmbed(interaction, { content: `Respuesta incorrecta. Te quedan ${updated.max_attempts - updated.attempts} intento(s). Vuelve a pulsar el botón para intentarlo de nuevo.`, ephemeral: true });
      }
      return true;
    }
    await deleteVerificationChallenge(interaction.guildId, interaction.user.id);
    await completeVerification(interaction, settings);
    return true;
  } catch (error) {
    console.error("[VERIFICACIÓN] Error procesando interacción:", error);
    if (!interaction.replied && !interaction.deferred) {
      await replyEmbed(interaction, { content: "No se pudo completar la verificación. Contacta con el equipo del servidor.", ephemeral: true }).catch(() => {});
    }
    return true;
  }
}
