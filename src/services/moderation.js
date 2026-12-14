import {
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder
} from "discord.js";
import { env } from "../config/env.js";
import { pool } from "../database/database.js";

const MAX_TIMEOUT_MINUTES = 40320;

export const moderationCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("warn")
    .setDescription("Advertir a un miembro del servidor.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator | PermissionFlagsBits.ModerateMembers)
    .addUserOption(option => option.setName("usuario").setDescription("Usuario que recibirá la advertencia.").setRequired(true))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo de la advertencia.").setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder()
    .setName("kick")
    .setDescription("Expulsar a un miembro del servidor.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator | PermissionFlagsBits.KickMembers)
    .addUserOption(option => option.setName("usuario").setDescription("Usuario que será expulsado.").setRequired(true))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo de la expulsión.").setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder()
    .setName("timeout")
    .setDescription("Suspender temporalmente a un miembro.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator | PermissionFlagsBits.ModerateMembers)
    .addUserOption(option => option.setName("usuario").setDescription("Usuario que recibirá el timeout.").setRequired(true))
    .addIntegerOption(option => option.setName("duracion").setDescription("Duración en minutos (1 a 40320).").setRequired(true).setMinValue(1).setMaxValue(MAX_TIMEOUT_MINUTES))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo del timeout.").setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder()
    .setName("ban")
    .setDescription("Banear a un usuario del servidor.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator | PermissionFlagsBits.BanMembers)
    .addUserOption(option => option.setName("usuario").setDescription("Usuario que será baneado.").setRequired(true))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo del baneo.").setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder()
    .setName("unban")
    .setDescription("Retirar el baneo de un usuario.")
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator | PermissionFlagsBits.BanMembers)
    .addStringOption(option => option.setName("usuario_id").setDescription("ID de Discord del usuario baneado.").setRequired(true).setMinLength(17).setMaxLength(20))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo para retirar el baneo.").setRequired(true).setMaxLength(1000))
].map(command => command.toJSON());

export async function registerModerationCommands(additionalCommands = []) {
  const rest = new REST({ version: "10" }).setToken(env.discordToken);
  const commands = [...moderationCommandDefinitions, ...additionalCommands];
  await rest.put(Routes.applicationCommands(env.clientId), { body: commands });
  console.log(`[NEXUS BOT] ${commands.length} comandos globales registrados.`);
}

async function saveModerationAction(data) {
  await pool.query(
    "INSERT INTO moderation_actions (guild_id, action, target_id, target_tag, moderator_id, moderator_tag, reason, duration_minutes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    [data.guildId, data.action, data.targetId, data.targetTag, data.moderatorId, data.moderatorTag, data.reason, data.durationMinutes ?? null]
  );
}

function canModerateTarget(interaction, moderatorMember, member, action) {
  if (!member) return "No encuentro a ese usuario como miembro de este servidor.";
  if (member.id === interaction.user.id) return "No puedes aplicar esta sanción sobre ti mismo.";
  if (member.id === interaction.client.user.id) return "No puedes aplicar sanciones al propio NEXUS BOT.";
  if (member.id === interaction.guild.ownerId) return "No puedes sancionar al propietario del servidor.";
  const isServerOwner = interaction.user.id === interaction.guild.ownerId;
  const isAdministrator = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false;
  if (!isServerOwner && !isAdministrator &&
      moderatorMember.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
    return "Tu rol debe estar por encima del rol más alto del usuario.";
  }
  const botMember = interaction.guild.members.me;
  if (action !== "warn" &&
      (!botMember || botMember.roles.highest.comparePositionTo(member.roles.highest) <= 0)) {
    return "El rol de NEXUS BOT debe estar por encima del rol más alto del usuario.";
  }
  const permissionByAction = {
    warn: PermissionFlagsBits.ModerateMembers,
    kick: PermissionFlagsBits.KickMembers,
    timeout: PermissionFlagsBits.ModerateMembers,
    ban: PermissionFlagsBits.BanMembers
  };
  if (action !== "warn" && !botMember.permissions.has(permissionByAction[action])) {
    return "NEXUS BOT no tiene el permiso necesario para realizar esta acción.";
  }
  return null;
}

async function handleModerationCommand(interaction) {
  if (!interaction.inGuild()) {
    await interaction.reply({ content: "Este comando solo se puede utilizar dentro de un servidor.", ephemeral: true });
    return;
  }
  const action = interaction.commandName;
  const reason = interaction.options.getString("motivo", true).trim();
  if (!reason) {
    await interaction.reply({ content: "Debes indicar un motivo para la sanción.", ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });

  const requiredPermissions = {
    warn: PermissionFlagsBits.ModerateMembers,
    kick: PermissionFlagsBits.KickMembers,
    timeout: PermissionFlagsBits.ModerateMembers,
    ban: PermissionFlagsBits.BanMembers,
    unban: PermissionFlagsBits.BanMembers
  };

  const isServerOwner = interaction.user.id === interaction.guild.ownerId;
  const isAdministrator = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false;
  const hasSpecificPermission = interaction.memberPermissions?.has(requiredPermissions[action]) ?? false;

  if (!isServerOwner && !isAdministrator && !hasSpecificPermission) {
    await interaction.editReply("Solo un moderador con el permiso correspondiente, un administrador o el dueño del servidor puede utilizar este comando.");
    return;
  }

  let actionApplied = false;
  try {
    if (action === "unban") {
      const botMember = interaction.guild.members.me;
      if (!botMember?.permissions.has(PermissionFlagsBits.BanMembers)) {
        await interaction.editReply("NEXUS BOT necesita el permiso Banear miembros para retirar un baneo.");
        return;
      }

      const userId = interaction.options.getString("usuario_id", true).trim();
      const ban = await interaction.guild.bans.fetch(userId).catch(() => null);
      if (!ban) {
        await interaction.editReply("No encuentro un baneo activo para ese ID.");
        return;
      }
      await interaction.guild.members.unban(userId, reason);
      actionApplied = true;
      await saveModerationAction({
        guildId: interaction.guildId, action, targetId: userId, targetTag: ban.user.tag,
        moderatorId: interaction.user.id, moderatorTag: interaction.user.tag, reason
      });
      await interaction.editReply("Se ha retirado el baneo de " + ban.user.tag + ". Motivo: " + reason);
      return;
    }

    const user = interaction.options.getUser("usuario", true);
    const moderatorMember = await interaction.guild.members.fetch(interaction.user.id);
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);
    const restriction = canModerateTarget(interaction, moderatorMember, member, action);
    if (restriction) {
      await interaction.editReply(restriction);
      return;
    }

    let durationMinutes = null;
    if (action === "kick") await member.kick(reason);
    if (action === "timeout") {
      durationMinutes = interaction.options.getInteger("duracion", true);
      await member.timeout(durationMinutes * 60 * 1000, reason);
    }
    if (action === "ban") await interaction.guild.members.ban(user.id, { reason });
    actionApplied = true;

    await saveModerationAction({
      guildId: interaction.guildId, action, targetId: user.id, targetTag: user.tag,
      moderatorId: interaction.user.id, moderatorTag: interaction.user.tag, reason, durationMinutes
    });
    const actionText = {
      warn: "Advertencia registrada para",
      kick: "Expulsado",
      timeout: "Timeout aplicado a",
      ban: "Baneado"
    }[action];
    const durationText = durationMinutes ? " Duración: " + durationMinutes + " minutos." : "";
    await interaction.editReply(actionText + " " + user.tag + "." + durationText + " Motivo: " + reason);
  } catch (error) {
    console.error("[MODERACIÓN] Error en /" + action + ":", error);
    if (actionApplied) {
      await interaction.editReply("La sanción se aplicó en Discord, pero no se pudo guardar en el historial. Avisa al administrador del bot.");
    } else {
      await interaction.editReply("No se pudo completar la acción. Comprueba los permisos y la jerarquía de roles de NEXUS BOT.");
    }
  }
}

export async function handleModerationInteraction(interaction) {
  if (!interaction.isChatInputCommand()) return;
  if (!["warn", "kick", "timeout", "ban", "unban"].includes(interaction.commandName)) return;
  await handleModerationCommand(interaction);
}
