import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import {
  PermissionFlagsBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  AuditLogEvent
} from "discord.js";
import { env } from "../config/env.js";
import { pool } from "../database/database.js";
import { getModerationLogsChannelId, getModerationRuntimeConfig, isPermanentPremium } from "./antispam.js";
import { buildSanctionAppealComponents } from "./sanction-appeals.js";

const MAX_TIMEOUT_MINUTES = 40320;

export const moderationCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("warn")
    .setDescription("Advertir a un miembro del servidor.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(option => option.setName("usuario").setDescription("Usuario que recibirá la advertencia.").setRequired(true))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo de la advertencia.").setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder()
    .setName("kick")
    .setDescription("Expulsar a un miembro del servidor.")
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
    .addUserOption(option => option.setName("usuario").setDescription("Usuario que será expulsado.").setRequired(true))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo de la expulsión.").setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder()
    .setName("timeout")
    .setDescription("Suspender temporalmente a un miembro.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(option => option.setName("usuario").setDescription("Usuario que recibirá el timeout.").setRequired(true))
    .addIntegerOption(option => option.setName("duracion").setDescription("Duración en minutos (1 a 40320).").setRequired(true).setMinValue(1).setMaxValue(MAX_TIMEOUT_MINUTES))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo del timeout.").setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder()
    .setName("ban")
    .setDescription("Banear a un usuario del servidor.")
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption(option => option.setName("usuario").setDescription("Usuario que será baneado.").setRequired(true))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo del baneo.").setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder()
    .setName("tempban")
    .setDescription("Aplicar un baneo temporal (PREMIUM).")
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption(option => option.setName("usuario").setDescription("Usuario que será baneado temporalmente.").setRequired(true))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo del baneo temporal.").setRequired(true).setMaxLength(1000))
    .addIntegerOption(option => option.setName("duracion").setDescription("Duración en minutos (opcional; usa el valor configurado).").setRequired(false).setMinValue(1).setMaxValue(MAX_TIMEOUT_MINUTES)),
  new SlashCommandBuilder()
    .setName("warnings")
    .setDescription("Consultar el contador de avisos de un miembro.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(option => option.setName("usuario").setDescription("Miembro cuyo contador quieres consultar.").setRequired(true)),
  new SlashCommandBuilder()
    .setName("unban")
    .setDescription("Retirar el baneo de un usuario.")
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addStringOption(option => option.setName("usuario_id").setDescription("ID de Discord del usuario baneado.").setRequired(true).setMinLength(17).setMaxLength(20))
    .addStringOption(option => option.setName("motivo").setDescription("Motivo para retirar el baneo.").setRequired(true).setMaxLength(1000)),
  new SlashCommandBuilder().setName("sanciones").setDescription("Muestra los tipos de sanciones y su significado.")
].map(command => command.toJSON());

const moderationCommandNames = new Set(moderationCommandDefinitions.map(command => command.name));

export async function registerModerationGuildCommands(guildId) {
  const normalizedGuildId = String(guildId ?? "");
  if (!/^\d{17,20}$/.test(normalizedGuildId)) {
    throw new Error("ID de servidor no válido para registrar los comandos de Moderación.");
  }
  const rest = new REST({ version: "10" }).setToken(env.discordToken);
  await rest.put(Routes.applicationGuildCommands(env.clientId, normalizedGuildId), {
    body: moderationCommandDefinitions
  });
  console.log(`[MODERACIÓN] ${moderationCommandDefinitions.length} comandos registrados en el servidor ${normalizedGuildId}.`);
}

export async function registerModerationCommands(additionalCommands = [], guildIds = []) {
  const rest = new REST({ version: "10" }).setToken(env.discordToken);
  const commandsByName = new Map();
  for (const command of additionalCommands) {
    if (command?.name && !moderationCommandNames.has(command.name)) {
      commandsByName.set(command.name, command);
    }
  }
  const commands = [...commandsByName.values()];
  if (commands.length > 100) {
    throw new Error(`NEXUS BOT intenta registrar ${commands.length} comandos globales; Discord permite un máximo de 100.`);
  }
  await rest.put(Routes.applicationCommands(env.clientId), { body: commands });
  console.log(`[NEXUS BOT] ${commands.length} comandos globales registrados (Moderación se registra por servidor).`);

  for (const guildId of guildIds) {
    try {
      await registerModerationGuildCommands(guildId);
    } catch (error) {
      console.error(`[MODERACIÓN] No se pudieron registrar los comandos en el servidor ${guildId}:`, error);
    }
  }
}

async function saveModerationAction(data) {
  const result = await pool.query(
    "INSERT INTO moderation_actions (guild_id, action, target_id, target_tag, moderator_id, moderator_tag, reason, duration_minutes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
    [data.guildId, data.action, data.targetId, data.targetTag, data.moderatorId, data.moderatorTag, data.reason, data.durationMinutes ?? null]
  );
  return String(result.rows[0]?.id || "");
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
    ban: PermissionFlagsBits.BanMembers,
    tempban: PermissionFlagsBits.BanMembers
  };
  if (action !== "warn" && !botMember.permissions.has(permissionByAction[action])) {
    return "NEXUS BOT no tiene el permiso necesario para realizar esta acción.";
  }
  return null;
}

function buildModerationEmbed({ action, target, moderator, reason, durationMinutes, guildName, sanctionId }) {
  const details = {
    warn: { title: "Advertencia registrada", color: 0xFEE75C },
    kick: { title: "Miembro expulsado", color: 0xED4245 },
    timeout: { title: "Timeout aplicado", color: 0x5865F2 },
    ban: { title: "Miembro baneado", color: 0x992D22 },
    tempban: { title: "Baneo temporal aplicado", color: 0x992D22 },
    unban: { title: "Baneo retirado", color: 0x57F287 }
  }[action];
  const embed = new EmbedBuilder()
    .setColor(details.color)
    .setTitle("NEXUS BOT · " + details.title)
    .setDescription("La acción de moderación se ha completado correctamente.")
    .addFields(
      { name: "Usuario", value: String(target).slice(0, 1024), inline: true },
      { name: "Moderador", value: String(moderator).slice(0, 1024), inline: true },
      { name: "Motivo", value: String(reason).slice(0, 1024), inline: false }
    )
    .setFooter({ text: guildName })
    .setTimestamp();
  if (durationMinutes) embed.addFields({ name: "Duración", value: durationMinutes + " minutos", inline: true });
  if (sanctionId) embed.addFields({ name: "ID de sanción para apelaciones", value: String(sanctionId), inline: true });
  return embed;
}

async function publishModerationLog(guild, embed, category = "moderation") {
  const channelId = await getModerationLogsChannelId(guild.id, category);
  if (!channelId) return;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  const botMember = guild.members.me;
  if (!channel?.isTextBased() || !channel.send || !botMember ||
      !channel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)) {
    console.warn("[MODERACIÓN] No se pudo enviar el registro: revisa el canal y los permisos de NEXUS BOT.");
    return;
  }
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(error => {
    console.error("[MODERACIÓN] No se pudo publicar el registro:", error);
  });
}

export async function logModerationMemberEvent(member, joined) {
  if (!member?.guild || !member.user) return;
  const embed = new EmbedBuilder()
    .setColor(joined ? 0x57F287 : 0xED4245)
    .setTitle(joined ? "NEXUS BOT · Miembro nuevo" : "NEXUS BOT · Miembro salió")
    .setDescription((joined ? "Se ha unido " : "Ha salido ") + member.user.tag + " (" + member.id + ").")
    .addFields({ name: "Cuenta creada", value: "<t:" + Math.floor(member.user.createdTimestamp / 1000) + ":R>", inline: true })
    .setTimestamp();
  await publishModerationLog(member.guild, embed, "member_events");
}

function moderationLogText(value) {
  const text = String(value || "").trim();
  return text ? text.slice(0, 1024) : "—";
}

export async function logModerationMessageUpdate(oldMessage, newMessage) {
  let before = oldMessage;
  let after = newMessage;
  if (before?.partial) before = await before.fetch().catch(() => before);
  if (after?.partial) after = await after.fetch().catch(() => after);
  if (!after?.guild || !after.author || after.author.bot || !after.channel) return;
  const oldContent = String(before?.content || "");
  const newContent = String(after.content || "");
  if (oldContent === newContent) return;
  const embed = new EmbedBuilder()
    .setColor(0xFEE75C)
    .setTitle("NEXUS BOT · Mensaje editado")
    .addFields(
      { name: "Miembro", value: after.author.tag + " (" + after.author.id + ")", inline: false },
      { name: "Canal", value: "<#" + after.channel.id + ">", inline: true },
      { name: "Antes", value: moderationLogText(oldContent), inline: false },
      { name: "Después", value: moderationLogText(newContent), inline: false }
    )
    .setTimestamp();
  await publishModerationLog(after.guild, embed, "message_events");
}

export async function logModerationMessageDelete(message) {
  let record = message;
  if (record?.partial) record = await record.fetch().catch(() => record);
  if (!record?.guild || !record.author || record.author.bot || !record.channel) return;
  const embed = new EmbedBuilder()
    .setColor(0xED4245)
    .setTitle("NEXUS BOT · Mensaje eliminado")
    .addFields(
      { name: "Miembro", value: record.author.tag + " (" + record.author.id + ")", inline: false },
      { name: "Canal", value: "<#" + record.channel.id + ">", inline: true },
      { name: "Contenido", value: moderationLogText(record.content), inline: false }
    )
    .setTimestamp();
  await publishModerationLog(record.guild, embed, "message_events");
}

export async function logModerationRoleChange(oldMember, newMember) {
  if (!newMember?.guild || !newMember.user) return;
  const oldIds = new Set(oldMember.roles.cache.keys());
  const newIds = new Set(newMember.roles.cache.keys());
  const added = newMember.roles.cache.filter(role => !oldIds.has(role.id)).map(role => role.name);
  const removed = oldMember.roles.cache.filter(role => !newIds.has(role.id)).map(role => role.name);
  if (!added.length && !removed.length) return;
  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle("NEXUS BOT · Roles de miembro modificados")
    .addFields(
      { name: "Miembro", value: newMember.user.tag + " (" + newMember.id + ")", inline: false },
      { name: "Roles añadidos", value: moderationLogText(added.join(", ")), inline: false },
      { name: "Roles retirados", value: moderationLogText(removed.join(", ")), inline: false }
    )
    .setTimestamp();
  await publishModerationLog(newMember.guild, embed, "role_events");
}

export async function logModerationRolePermissionChange(oldRole, newRole) {
  if (!newRole?.guild) return;
  const oldPermissions = oldRole.permissions.toArray();
  const newPermissions = newRole.permissions.toArray();
  const oldSet = new Set(oldPermissions);
  const newSet = new Set(newPermissions);
  const added = newPermissions.filter(permission => !oldSet.has(permission));
  const removed = oldPermissions.filter(permission => !newSet.has(permission));
  if (!added.length && !removed.length && oldRole.name === newRole.name) return;
  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle("NEXUS BOT · Rol o permisos modificados")
    .addFields(
      { name: "Rol", value: newRole.name + " (" + newRole.id + ")", inline: false },
      { name: "Permisos añadidos", value: moderationLogText(added.join(", ")), inline: false },
      { name: "Permisos retirados", value: moderationLogText(removed.join(", ")), inline: false }
    )
    .setTimestamp();
  await publishModerationLog(newRole.guild, embed, "role_events");
}

const DEFAULT_PROGRESSIVE_RULES = [
  { warnings: 3, action: "timeout", duration_minutes: 10 },
  { warnings: 5, action: "timeout", duration_minutes: 60 },
  { warnings: 7, action: "timeout", duration_minutes: 1440 }
];

async function applyProgressiveSanction(guild, member, warningCount) {
  const settings = getModerationRuntimeConfig(guild.id);
  if (settings?.enabled !== true || !settings.progressiveEnabled) return null;
  const premium = await isPermanentPremium(guild.id);
  const rules = premium && settings.progressiveRules.length
    ? settings.progressiveRules
    : DEFAULT_PROGRESSIVE_RULES;
  const appliedResult = await pool.query(
    "SELECT reason FROM moderation_actions WHERE guild_id=$1 AND target_id=$2 AND reason LIKE 'Sanción progresiva automática tras acumular % avisos.'",
    [guild.id,member.id]
  );
  const appliedThresholds = new Set(appliedResult.rows.map(row => {
    const match = String(row.reason).match(/acumular (\d+) avisos/);
    return match ? Number(match[1]) : 0;
  }));
  const rule = rules
    .filter(item => Number(item.warnings) <= warningCount && !appliedThresholds.has(Number(item.warnings)))
    .sort((left,right) => Number(right.warnings) - Number(left.warnings))[0];
  if (!rule) return null;

  const botMember = guild.members.me ?? await guild.members.fetchMe().catch(() => null);
  if (!botMember) return null;
  const reason = "Sanción progresiva automática tras acumular " + warningCount + " avisos.";
  let actionApplied = false;
  let durationMinutes = null;
  try {
    if (rule.action === "timeout") {
      durationMinutes = Math.max(1, Math.min(MAX_TIMEOUT_MINUTES, Number(rule.duration_minutes) || 10));
      if (!botMember.permissions.has(PermissionFlagsBits.ModerateMembers) ||
          botMember.roles.highest.comparePositionTo(member.roles.highest) <= 0 || !member.moderatable) return null;
      await member.timeout(durationMinutes * 60 * 1000, reason);
      actionApplied = true;
    } else if (rule.action === "kick") {
      if (!botMember.permissions.has(PermissionFlagsBits.KickMembers) ||
          botMember.roles.highest.comparePositionTo(member.roles.highest) <= 0 || !member.kickable) return null;
      await member.kick(reason);
      actionApplied = true;
    } else if (rule.action === "ban") {
      if (!botMember.permissions.has(PermissionFlagsBits.BanMembers) ||
          botMember.roles.highest.comparePositionTo(member.roles.highest) <= 0 || !member.bannable) return null;
      await guild.members.ban(member.id, { reason });
      actionApplied = true;
    }
    if (!actionApplied) return null;
    await saveModerationAction({
      guildId: guild.id, action: rule.action, targetId: member.id, targetTag: member.user.tag,
      moderatorId: botMember.id, moderatorTag: botMember.user.tag, reason, durationMinutes
    });
    const embed = buildModerationEmbed({
      action: rule.action, target: member.user.tag + " (" + member.id + ")",
      moderator: botMember.user.tag, reason, durationMinutes, guildName: guild.name
    });
    await publishModerationLog(guild, embed);
    if (settings.sanctionsDmEnabled) {
      await member.send({ embeds: [buildModerationEmbed({ action: rule.action, target: member.user.tag, moderator: botMember.user.tag, reason, durationMinutes, guildName: guild.name })] }).catch(() => {});
    }
    return { action: rule.action, durationMinutes };
  } catch (error) {
    console.error("[MODERACIÓN] No se pudo aplicar la sanción progresiva:", error);
    return null;
  }
}

async function handleModerationCommand(interaction) {
  if (!interaction.inGuild()) {
    await replyEmbed(interaction, { content: "Este comando solo se puede utilizar dentro de un servidor.", ephemeral: true });
    return;
  }
  const action = interaction.commandName;
  const reason = interaction.options.getString("motivo", true).trim();
  if (!reason) {
    await replyEmbed(interaction, { content: "Debes indicar un motivo para la sanción.", ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });

  const requiredPermissions = {
    warn: PermissionFlagsBits.ModerateMembers,
    kick: PermissionFlagsBits.KickMembers,
    timeout: PermissionFlagsBits.ModerateMembers,
    ban: PermissionFlagsBits.BanMembers,
    tempban: PermissionFlagsBits.BanMembers,
    unban: PermissionFlagsBits.BanMembers
  };

  const isServerOwner = interaction.user.id === interaction.guild.ownerId;
  const isAdministrator = interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ?? false;
  const hasSpecificPermission = interaction.memberPermissions?.has(requiredPermissions[action]) ?? false;

  if (!isServerOwner && !isAdministrator && !hasSpecificPermission) {
    await editReplyEmbed(interaction, "Solo un moderador con el permiso correspondiente, un administrador o el dueño del servidor puede utilizar este comando.");
    return;
  }

  const runtimeConfig = getModerationRuntimeConfig(interaction.guildId);
  if (action === "tempban") {
    if (runtimeConfig?.enabled !== true || !runtimeConfig.temporaryBansEnabled) {
      await editReplyEmbed(interaction, "Activa los baneos temporales en NEXUS CONTROL para utilizar esta función.");
      return;
    }
    if (!(await isPermanentPremium(interaction.guildId))) {
      await editReplyEmbed(interaction, "Los baneos temporales requieren NEXUS BOT PREMIUM permanente.");
      return;
    }
  }

  let actionApplied = false;
  try {
    if (action === "unban") {
      const botMember = interaction.guild.members.me;
      if (!botMember?.permissions.has(PermissionFlagsBits.BanMembers)) {
        await editReplyEmbed(interaction, "NEXUS BOT necesita el permiso Banear miembros para retirar un baneo.");
        return;
      }

      const userId = interaction.options.getString("usuario_id", true).trim();
      const ban = await interaction.guild.bans.fetch(userId).catch(() => null);
      if (!ban) {
        await editReplyEmbed(interaction, "No encuentro un baneo activo para ese ID.");
        return;
      }
      await interaction.guild.members.unban(userId, reason);
      actionApplied = true;
      await pool.query(
        "UPDATE moderation_temporary_bans SET status='cancelled',unbanned_at=NOW() WHERE guild_id=$1 AND user_id=$2 AND status='active'",
        [interaction.guildId, userId]
      );
      await saveModerationAction({
        guildId: interaction.guildId, action, targetId: userId, targetTag: ban.user.tag,
        moderatorId: interaction.user.id, moderatorTag: interaction.user.tag, reason
      });
      await publishModerationLog(interaction.guild, buildModerationEmbed({
        action, target: ban.user.tag + " (" + userId + ")", moderator: interaction.user.tag,
        reason, guildName: interaction.guild.name
      }));
      await editReplyEmbed(interaction, {
        content: null,
        embeds: [buildModerationEmbed({
          action, target: ban.user.tag + " (" + userId + ")", moderator: interaction.user.tag,
          reason, guildName: interaction.guild.name
        })]
      });
      return;
    }

    const user = interaction.options.getUser("usuario", true);
    const moderatorMember = await interaction.guild.members.fetch(interaction.user.id);
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);
    const restriction = canModerateTarget(interaction, moderatorMember, member, action);
    if (restriction) {
      await editReplyEmbed(interaction, restriction);
      return;
    }

    if (action === "warn" && runtimeConfig?.warningsDmEnabled) {
      await user.send({ embeds: [buildModerationEmbed({ action: "warn", target: user.tag, moderator: interaction.user.tag, reason, guildName: interaction.guild.name }).setDescription("Has recibido una advertencia de moderación en " + interaction.guild.name + ".")], components: await buildSanctionAppealComponents(interaction.guildId, "warn") }).catch(() => {});
    } else if (["kick", "timeout", "ban", "tempban"].includes(action) && runtimeConfig?.sanctionsDmEnabled) {
      const durationText = action === "tempban" ? " Duración: " + (interaction.options.getInteger("duracion") || runtimeConfig?.temporaryBanDurationMinutes || 1440) + " minutos." : "";
      await user.send({ embeds: [buildModerationEmbed({ action, target: user.tag, moderator: interaction.user.tag, reason, durationMinutes: action === "tempban" ? (interaction.options.getInteger("duracion") || runtimeConfig?.temporaryBanDurationMinutes || 1440) : null, guildName: interaction.guild.name }).setDescription("Se va a aplicar una medida de moderación en " + interaction.guild.name + ".")], components: await buildSanctionAppealComponents(interaction.guildId, action) }).catch(() => {});
    }

    let durationMinutes = null;
    if (action === "kick") await member.kick(reason);
    if (action === "timeout") {
      durationMinutes = interaction.options.getInteger("duracion", true);
      await member.timeout(durationMinutes * 60 * 1000, reason);
    }
    if (action === "ban") await interaction.guild.members.ban(user.id, { reason });
    if (action === "tempban") {
      durationMinutes = interaction.options.getInteger("duracion") || runtimeConfig?.temporaryBanDurationMinutes || 1440;
      await interaction.guild.members.ban(user.id, { reason: "NEXUS BOT baneo temporal: " + reason });
      try {
        await pool.query(
          `INSERT INTO moderation_temporary_bans
           (guild_id,user_id,user_tag,moderator_id,moderator_tag,reason,duration_minutes,expires_at,status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,NOW()+($7::integer * INTERVAL '1 minute'),'active')
           ON CONFLICT (guild_id,user_id) DO UPDATE SET
             user_tag=EXCLUDED.user_tag,moderator_id=EXCLUDED.moderator_id,moderator_tag=EXCLUDED.moderator_tag,
             reason=EXCLUDED.reason,duration_minutes=EXCLUDED.duration_minutes,expires_at=EXCLUDED.expires_at,
             status='active',created_at=NOW(),unbanned_at=NULL`,
          [interaction.guildId,user.id,user.tag,interaction.user.id,interaction.user.tag,reason,durationMinutes]
        );
      } catch (error) {
        await interaction.guild.members.unban(user.id, "No se pudo programar el vencimiento del baneo temporal.").catch(() => {});
        throw error;
      }
    }
    actionApplied = true;

    const sanctionId = await saveModerationAction({
      guildId: interaction.guildId, action: action === "tempban" ? "ban" : action, targetId: user.id, targetTag: user.tag,
      moderatorId: interaction.user.id, moderatorTag: interaction.user.tag, reason, durationMinutes
    });
    if (action === "warn") {
      const count = await pool.query(
        "SELECT COUNT(*)::INTEGER AS total FROM moderation_actions WHERE guild_id=$1 AND target_id=$2 AND action='warn'",
        [interaction.guildId,user.id]
      );
      try {
        const progressive = await applyProgressiveSanction(interaction.guild, member, Number(count.rows[0]?.total || 0));
        if (progressive) console.log("[MODERACIÓN] Sanción progresiva aplicada a " + user.tag + ": " + progressive.action + ".");
      } catch (error) {
        console.error("[MODERACIÓN] No se pudo evaluar la sanción progresiva:", error);
      }
    }
    await publishModerationLog(interaction.guild, buildModerationEmbed({
      action, target: user.tag + " (" + user.id + ")", moderator: interaction.user.tag,
      reason, durationMinutes, guildName: interaction.guild.name, sanctionId
    }));
    await editReplyEmbed(interaction, {
      content: null,
      embeds: [buildModerationEmbed({
        action, target: user.tag + " (" + user.id + ")", moderator: interaction.user.tag,
        reason, durationMinutes, guildName: interaction.guild.name, sanctionId
      })]
    });
  } catch (error) {
    console.error("[MODERACIÓN] Error en /" + action + ":", error);
    if (actionApplied) {
      await editReplyEmbed(interaction, "La sanción se aplicó en Discord, pero no se pudo guardar en el historial. Avisa al administrador del bot.");
    } else {
      await editReplyEmbed(interaction, "No se pudo completar la acción. Comprueba los permisos y la jerarquía de roles de NEXUS BOT.");
    }
  }
}

async function handleWarningsCommand(interaction) {
  if (!interaction.inGuild()) {
    await replyEmbed(interaction, { content: "Este comando solo se puede utilizar dentro de un servidor.", ephemeral: true });
    return;
  }
  const allowed = interaction.user.id === interaction.guild.ownerId ||
    interaction.memberPermissions?.has(PermissionFlagsBits.Administrator) ||
    interaction.memberPermissions?.has(PermissionFlagsBits.ModerateMembers);
  if (!allowed) {
    await replyEmbed(interaction, { content: "Necesitas el permiso Moderar miembros para consultar los avisos.", ephemeral: true });
    return;
  }
  const user = interaction.options.getUser("usuario", true);
  try {
    const [count, history] = await Promise.all([
      pool.query("SELECT COUNT(*)::INTEGER AS total FROM moderation_actions WHERE guild_id=$1 AND target_id=$2 AND action='warn'", [interaction.guildId,user.id]),
      pool.query("SELECT reason,moderator_tag,created_at FROM moderation_actions WHERE guild_id=$1 AND target_id=$2 AND action='warn' ORDER BY created_at DESC LIMIT 5", [interaction.guildId,user.id])
    ]);
    const total = Number(count.rows[0]?.total || 0);
    const lines = history.rows.map(row => "• " + new Date(row.created_at).toLocaleString("es-ES") + " — " + String(row.reason).slice(0,180) + " · " + String(row.moderator_tag || "Moderador").slice(0,80));
    const embed = new EmbedBuilder()
      .setColor(0xFEE75C)
      .setTitle("NEXUS BOT · Contador de avisos")
      .setDescription("Miembro: " + user.tag + "\nAvisos acumulados: **" + total + "**\n\n" + (lines.join("\n") || "No hay avisos registrados."))
      .setTimestamp();
    await replyEmbed(interaction, { embeds: [embed], ephemeral: true });
  } catch (error) {
    console.error("[MODERACIÓN] No se pudo consultar el contador de avisos:", error);
    await replyEmbed(interaction, { content: "No se pudo consultar el historial de avisos. Inténtalo de nuevo más tarde.", ephemeral: true }).catch(() => {});
  }
}

export async function processExpiredTemporaryBans(discordClient) {
  const due = await pool.query(
    "SELECT guild_id,user_id,user_tag,reason,moderator_id,moderator_tag FROM moderation_temporary_bans WHERE status='active' AND expires_at<=NOW() ORDER BY expires_at LIMIT 100"
  );
  let processed = 0;
  for (const record of due.rows) {
    const guild = discordClient.guilds.cache.get(record.guild_id);
    if (!guild) continue;
    try {
      const ban = await guild.bans.fetch(record.user_id).catch(() => null);
      if (ban) {
        await guild.members.unban(record.user_id, "NEXUS BOT: ha vencido el baneo temporal.");
        const reason = "Baneo temporal finalizado automáticamente. Motivo original: " + record.reason;
        await saveModerationAction({
          guildId: record.guild_id, action: "unban", targetId: record.user_id,
          targetTag: record.user_tag || ban.user.tag, moderatorId: discordClient.user.id,
          moderatorTag: discordClient.user.tag, reason
        });
        await publishModerationLog(guild, buildModerationEmbed({
          action: "unban", target: (record.user_tag || ban.user.tag) + " (" + record.user_id + ")",
          moderator: discordClient.user.tag, reason, guildName: guild.name
        }));
      }
      await pool.query(
        "UPDATE moderation_temporary_bans SET status='expired',unbanned_at=NOW() WHERE guild_id=$1 AND user_id=$2 AND status='active'",
        [record.guild_id,record.user_id]
      );
      processed += 1;
    } catch (error) {
      console.error("[MODERACIÓN] No se pudo finalizar el baneo temporal de " + record.user_id + " en " + record.guild_id + ":", error);
    }
  }
  if (processed) console.log("[MODERACIÓN] Baneos temporales finalizados: " + processed + ".");
  return { processed };
}

export async function handleModerationInteraction(interaction) {
  if (!interaction.isChatInputCommand()) return;
  if (interaction.commandName === "sanciones") {
    const embed = new EmbedBuilder().setColor(0x5865f2).setTitle("NEXUS BOT · Tipos de sanciones")
      .setDescription("Estas son las medidas de moderación que puede aplicar el equipo del servidor.")
      .addFields(
        { name: "⚠️ WARN · Advertencia", value: "Registra una advertencia por incumplir las normas.", inline: false },
        { name: "👢 KICK · Expulsión", value: "Retira al miembro del servidor; puede volver mediante una invitación válida.", inline: false },
        { name: "⏳ TIMEOUT · Suspensión temporal", value: "Impide temporalmente que el miembro envíe mensajes o participe en canales compatibles.", inline: false },
        { name: "🔨 BAN · Baneo", value: "Impide que el usuario vuelva a entrar mientras el baneo siga activo.", inline: false },
        { name: "🕒 TEMPBAN · Baneo temporal", value: "Baneo con vencimiento automático. Función PREMIUM.", inline: false },
        { name: "🔓 UNBAN · Retirada del baneo", value: "Retira un baneo activo y permite volver a entrar con invitación.", inline: false }
      ).setFooter({ text: "NEXUS BOT · Toda sanción requiere un motivo." }).setTimestamp();
    await replyEmbed(interaction, { embeds: [embed], ephemeral: false });
    return;
  }
  if (interaction.commandName === "warnings") {
    await handleWarningsCommand(interaction);
    return;
  }
  if (!["warn", "kick", "timeout", "ban", "tempban", "unban"].includes(interaction.commandName)) return;
  await handleModerationCommand(interaction);
}


const AUDIT_ACTION_LABELS = {
  GuildUpdate: "Configuración del servidor modificada",
  ChannelCreate: "Canal creado",
  ChannelUpdate: "Canal modificado",
  ChannelDelete: "Canal eliminado",
  ChannelOverwriteCreate: "Permiso de canal creado",
  ChannelOverwriteUpdate: "Permiso de canal modificado",
  ChannelOverwriteDelete: "Permiso de canal eliminado",
  MemberKick: "Miembro expulsado",
  MemberPrune: "Poda de miembros",
  MemberBanAdd: "Miembro baneado",
  MemberBanRemove: "Baneo retirado",
  MemberUpdate: "Miembro modificado",
  MemberRoleUpdate: "Roles de miembro modificados",
  MemberMove: "Miembro movido de canal de voz",
  MemberDisconnect: "Miembro desconectado de voz",
  BotAdd: "Bot añadido",
  RoleCreate: "Rol creado",
  RoleUpdate: "Rol modificado",
  RoleDelete: "Rol eliminado",
  InviteCreate: "Invitación creada",
  InviteUpdate: "Invitación modificada",
  InviteDelete: "Invitación eliminada",
  WebhookCreate: "Webhook creado",
  WebhookUpdate: "Webhook modificado",
  WebhookDelete: "Webhook eliminado",
  EmojiCreate: "Emoji creado",
  EmojiUpdate: "Emoji modificado",
  EmojiDelete: "Emoji eliminado",
  MessageDelete: "Mensaje eliminado por moderación",
  MessageBulkDelete: "Mensajes eliminados en bloque",
  MessagePin: "Mensaje fijado",
  MessageUnpin: "Mensaje desfijado",
  IntegrationCreate: "Integración añadida",
  IntegrationUpdate: "Integración modificada",
  IntegrationDelete: "Integración eliminada",
  StageInstanceCreate: "Escenario creado",
  StageInstanceUpdate: "Escenario modificado",
  StageInstanceDelete: "Escenario eliminado",
  StickerCreate: "Sticker creado",
  StickerUpdate: "Sticker modificado",
  StickerDelete: "Sticker eliminado",
  GuildScheduledEventCreate: "Evento programado creado",
  GuildScheduledEventUpdate: "Evento programado modificado",
  GuildScheduledEventDelete: "Evento programado eliminado",
  ThreadCreate: "Hilo creado",
  ThreadUpdate: "Hilo modificado",
  ThreadDelete: "Hilo eliminado",
  ApplicationCommandPermissionUpdate: "Permisos de comandos modificados",
  AutoModerationRuleCreate: "Regla de automoderación creada",
  AutoModerationRuleUpdate: "Regla de automoderación modificada",
  AutoModerationRuleDelete: "Regla de automoderación eliminada",
  AutoModerationBlockMessage: "Mensaje bloqueado por automoderación",
  AutoModerationFlagToChannel: "Incidencia enviada a canal por automoderación",
  AutoModerationUserCommunicationDisabled: "Usuario restringido por automoderación",
  CreatorMonetizationRequestCreated: "Solicitud de monetización creada",
  CreatorMonetizationTermsAccepted: "Términos de monetización aceptados",
  OnboardingPromptCreate: "Pregunta de bienvenida creada",
  OnboardingPromptUpdate: "Pregunta de bienvenida modificada",
  OnboardingPromptDelete: "Pregunta de bienvenida eliminada",
  OnboardingCreate: "Configuración de bienvenida creada",
  OnboardingUpdate: "Configuración de bienvenida modificada",
  HomeSettingsCreate: "Configuración de inicio creada",
  HomeSettingsUpdate: "Configuración de inicio modificada",
  VoiceChannelStatusCreate: "Estado de canal de voz creado",
  VoiceChannelStatusDelete: "Estado de canal de voz eliminado",
  SoundboardSoundCreate: "Sonido de soundboard creado",
  SoundboardSoundUpdate: "Sonido de soundboard modificado",
  SoundboardSoundDelete: "Sonido de soundboard eliminado",
  GuildSoundboardSoundCreate: "Sonido del servidor creado",
  GuildSoundboardSoundUpdate: "Sonido del servidor modificado",
  GuildSoundboardSoundDelete: "Sonido del servidor eliminado"
};

function auditValue(value) {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "string") return value.length > 850 ? value.slice(0, 847) + "…" : value;
  if (typeof value === "object") {
    try {
      const serialized = JSON.stringify(value);
      return serialized.length > 850 ? serialized.slice(0, 847) + "…" : serialized;
    } catch { return "[dato no disponible]"; }
  }
  return String(value);
}

export async function logDiscordAuditEntry(entry, guild) {
  if (!entry || !guild) return;
  const actionName = Object.entries(AuditLogEvent).find(([, value]) => value === entry.action)?.[0] || "Acción de Discord";
  const label = AUDIT_ACTION_LABELS[actionName] || ("Acción de auditoría: " + actionName);
  const target = entry.target;
  const executor = entry.executor;
  const changes = Array.isArray(entry.changes) ? entry.changes : [];
  const fields = [
    { name: "Acción", value: label.slice(0, 1024), inline: false },
    { name: "Ejecutor", value: executor ? (executor.tag || executor.username || executor.id) + " (" + executor.id + ")" : "Discord no ha facilitado el ejecutor", inline: true },
    { name: "Objetivo", value: target ? ((target.name || target.tag || target.username || "Elemento") + " (" + target.id + ")").slice(0, 1024) : "No disponible", inline: true }
  ];
  if (entry.reason) fields.push({ name: "Motivo", value: auditValue(entry.reason), inline: false });
  for (const change of changes.slice(0, 8)) {
    const key = String(change.key || "Cambio").replaceAll("_", " ");
    fields.push({
      name: key.slice(0, 256),
      value: ("Antes: " + auditValue(change.old) + "\nDespués: " + auditValue(change.new)).slice(0, 1024),
      inline: false
    });
  }
  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle("NEXUS BOT · Registro de auditoría")
    .setDescription(label)
    .addFields(fields)
    .setFooter({ text: guild.name + " · Auditoría de Discord" })
    .setTimestamp(entry.createdAt || new Date());
  await publishModerationLog(guild, embed, "security_events");
}
