import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { getGuildSettings } from "../database/guilds.js";
import { grantReachedMilestones } from "./community-rewards.js";
import {
  cacheGuildInvites,
  getInvitesSettings,
  recordInviteJoin,
  recordInviteLeave,
  updateVanityProgress,
  getInviteLeaderboard,
  getInviteRewardLevels,
  getVanityProgress,
  getManagedInviteRewardRoleIds,
  getActiveRegularInvites
} from "../database/invites.js";

const inviteCache = new Map();
const inviteRewardCleanupCache = new Map();
const inviteRewardConfigCache = new Map();

export const invitesCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("invites")
    .setDescription("Consulta las invitaciones de un miembro.")
    .addSubcommand(sub => sub.setName("stats").setDescription("Muestra el resumen de invitaciones.")
      .addUserOption(option => option.setName("usuario").setDescription("Miembro que quieres consultar.").setRequired(false)))
    .addSubcommand(sub => sub.setName("top").setDescription("Muestra el ranking de invitadores."))
    .addSubcommand(sub => sub.setName("vanity").setDescription("Muestra el nivel y la insignia Vanity del servidor."))
    .toJSON()
];

function inviteSnapshot(collection) {
  return new Map([...collection.values()].map(invite => [invite.code, {
    uses: Number(invite.uses || 0),
    inviterId: invite.inviter?.id ?? null
  }]));
}

async function fetchVanity(guild) {
  try {
    const freshGuild = await guild.fetch();
    if (!freshGuild.features?.includes("VANITY_URL")) {
      return { code: null, uses: 0, removed: true };
    }
    const data = await freshGuild.fetchVanityData();
    return { code: data?.code ?? null, uses: Number(data?.uses || 0), removed: false };
  } catch (error) {
    if (error?.code !== 50013 && error?.code !== 50001) {
      console.warn("[INVITACIONES] No se pudo consultar Vanity en " + guild.id + ":", error.message);
    }
    return null;
  }
}

async function fetchInvites(guild) {
  try {
    const collection = await guild.invites.fetch();
    const snapshot = inviteSnapshot(collection);
    inviteCache.set(guild.id, snapshot);
    await cacheGuildInvites(guild.id, [...collection.values()].map(invite => ({
      code: invite.code,
      inviterId: invite.inviter?.id ?? null,
      uses: Number(invite.uses || 0),
      maxUses: Number(invite.maxUses || 0),
      expiresAt: invite.expiresAt ?? null,
      isVanity: false
    })));
    return { collection, snapshot };
  } catch (error) {
    if (error?.code !== 50013 && error?.code !== 50001) {
      console.warn("[INVITACIONES] No se pudieron consultar invitaciones en " + guild.id + ":", error.message);
    }
    return null;
  }
}

export async function initializeInviteTracking(client) {
  for (const guild of client.guilds.cache.values()) {
    await fetchInvites(guild);
    const settings = await getInvitesSettings(guild.id).catch(() => null);
    if (settings?.vanity_enabled) {
      const vanity = await fetchVanity(guild);
      if (vanity) {
        // Al arrancar solo se retiran roles de la temporada anterior; no se asignan recompensas.
        const progress = await updateVanityProgress(guild.id, vanity.code, vanity.uses, settings.vanity_levels).catch(error => {
          console.error("[VANITY] No se pudo inicializar el contador en " + guild.id + ":", error);
          return null;
        });
        if (progress?.changed) {
          const previousRoleIds = Array.isArray(settings.vanity_levels)
            ? settings.vanity_levels.map(item => item.roleId).filter(id => /^\d{17,20}$/.test(id || ""))
            : [];
          const roles = previousRoleIds.map(id => guild.roles.cache.get(id)).filter(Boolean);
          if (roles.length) {
            const members = await guild.members.fetch().catch(error => {
              console.warn("[VANITY] No se pudieron consultar miembros para limpiar roles antiguos en " + guild.id + ":", error.message);
              return null;
            });
            if (members) {
              for (const member of members.values()) {
                if (member.user.bot) continue;
                const remove = roles.filter(role => member.roles.cache.has(role.id)).map(role => role.id);
                if (remove.length) {
                  await member.roles.remove(remove, "Limpieza de recompensas de una temporada Vanity anterior").catch(error =>
                    console.warn("[VANITY] No se pudieron retirar roles antiguos a " + member.id + ":", error.message)
                  );
                }
              }
            }
          }
          console.warn("[VANITY] El enlace Vanity cambió en " + guild.id + "; se inició una nueva temporada y se limpiaron las recompensas anteriores.");
        } else if (progress) {
          await syncVanityCommunityRoles(guild, settings, progress.currentLevel).catch(error =>
            console.warn("[VANITY] No se pudieron restaurar los roles del nivel actual en " + guild.id + ":", error.message)
          );
        }
      }
    }
  }
}

export async function removeObsoleteVanityCommunityRoles(guild, settings, previousSettings = null) {
  const previousConfigured = Array.isArray(previousSettings?.vanity_levels) ? previousSettings.vanity_levels : [];
  const currentConfigured = settings?.vanity_enabled && Array.isArray(settings?.vanity_levels) ? settings.vanity_levels : [];
  const currentRoleIds = new Set(currentConfigured.map(item => item.roleId).filter(id => /^\d{17,20}$/.test(id || "")));
  const obsoleteRoleIds = [...new Set(previousConfigured
    .map(item => item.roleId)
    .filter(id => /^\d{17,20}$/.test(id || "") && !currentRoleIds.has(id)))];
  if (!obsoleteRoleIds.length) return;
  const roles = obsoleteRoleIds.map(id => guild.roles.cache.get(id)).filter(Boolean);
  if (!roles.length) return;
  const members = await guild.members.fetch();
  for (const member of members.values()) {
    if (member.user.bot) continue;
    const remove = roles.filter(role => member.roles.cache.has(role.id)).map(role => role.id);
    if (remove.length) {
      await member.roles.remove(remove, "Retirada de recompensas Vanity obsoletas").catch(error =>
        console.warn("[VANITY] No se pudieron retirar roles obsoletos a " + member.id + ":", error.message)
      );
    }
  }
}

export async function syncVanityCommunityRoles(guild, settings, level, previousSettings = null) {
  const configured = Array.isArray(settings?.vanity_levels) ? settings.vanity_levels : [];
  const previousConfigured = Array.isArray(previousSettings?.vanity_levels) ? previousSettings.vanity_levels : [];
  const roleIds = [...new Set([...configured, ...previousConfigured].map(item => item.roleId).filter(id => /^\d{17,20}$/.test(id || "")))];
  const active = settings?.vanity_enabled ? configured.find(item => Number(item.level) === Number(level)) : null;
  const activeRoleId = active?.roleId && roleIds.includes(active.roleId) ? active.roleId : null;
  if (!roleIds.length) return;
  const roles = roleIds.map(id => guild.roles.cache.get(id)).filter(Boolean);
  if (!roles.length) { console.warn("[VANITY] No se encontraron los roles configurados en " + guild.id); return; }
  const members = await guild.members.fetch();
  for (const member of members.values()) {
    if (member.user.bot) continue;
    const add = activeRoleId && !member.roles.cache.has(activeRoleId) ? [activeRoleId] : [];
    const remove = roles.filter(role => role.id !== activeRoleId && member.roles.cache.has(role.id)).map(role => role.id);
    if (!add.length && !remove.length) continue;
    if (remove.length) await member.roles.remove(remove, "Actualización de recompensa comunitaria Vanity").catch(error => console.warn("[VANITY] No se pudieron retirar roles a " + member.id + ":", error.message));
    if (add.length) await member.roles.add(add, "Recompensa comunitaria Vanity nivel " + level).catch(error => console.warn("[VANITY] No se pudo asignar el rol comunitario a " + member.id + ":", error.message));
  }
}

export async function refreshVanityProgress(client) {
  for (const guild of client.guilds.cache.values()) {
    const settings = await getInvitesSettings(guild.id).catch(() => null);
    if (!settings?.vanity_enabled) continue;
    const vanity = await fetchVanity(guild);
    if (!vanity) continue;
    try {
      const progress = await updateVanityProgress(guild.id, vanity.code, vanity.uses, settings.vanity_levels);
      if (progress.changed) {
        await syncVanityCommunityRoles(guild, settings, 0);
        await logInvite(guild, settings, "Enlace Vanity modificado", "El código Vanity cambió. Se ha iniciado una nueva temporada y los roles de recompensa anteriores se han retirado de la comunidad.", 0xfee75c);
      } else if (progress.currentLevel !== progress.previousLevel) {
        await syncVanityCommunityRoles(guild, settings, progress.currentLevel);
        const title = progress.currentLevel > progress.previousLevel ? "Nuevo nivel Vanity alcanzado" : "Nivel Vanity actualizado";
        await logInvite(guild, settings, title, "La comunidad ha alcanzado " + getVanityBadge(settings.vanity_levels, progress.currentLevel) + " (nivel **" + progress.currentLevel + "**) con **" + progress.totalUses + "** usos. Los roles comunitarios se han actualizado.", 0x57f287);
      } else if (progress.delta > 0) {
        await logInvite(guild, settings, "Progreso Vanity actualizado", "Se han registrado **" + progress.delta + "** usos nuevos. Total de temporada: **" + progress.totalUses + "** usos.", 0x57f287);
      }
    } catch (error) {
      console.error("[VANITY] Error actualizando progreso en " + guild.id + ":", error);
    }
  }
}

function getVanityBadge(levels, level) {
  const item = Array.isArray(levels) ? levels.find(entry => Number(entry.level) === Number(level)) : null;
  if (!item || Number(level) < 1) return "Sin insignia todavía";
  return (item.badgeEmoji || ["🥉","🥈","🥇"][Number(level)-1] || "🏅") + " **" + (item.badgeName || ["Bronce","Plata","Oro"][Number(level)-1]) + "**";
}

function getSafeInviteImageUrl(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

async function sendConfiguredMessage(guild, channelId, content, imageUrl) {
  if (!channelId) return;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased() || typeof channel.send !== "function") {
    console.warn("[INVITACIONES] Canal no válido: " + channelId + " en " + guild.id);
    return;
  }
  const safeImageUrl = getSafeInviteImageUrl(imageUrl);
  const embed = new EmbedBuilder().setColor(0x5865f2).setTitle("👋 NEXUS BOT · Comunidad")
    .setDescription(String(content).slice(0, 4000)).setTimestamp();
  if (safeImageUrl) embed.setImage(safeImageUrl);
  await channel.send({ embeds: [embed], allowedMentions: { parse: [], users: [] } });
}

function welcomeText(template, member, inviter) {
  return String(template || "¡Bienvenido/a {user}! Invitado por {inviter}.")
    .replaceAll("{user}", "<@" + member.id + ">")
    .replaceAll("{username}", member.user.username)
    .replaceAll("{server}", member.guild.name)
    .replaceAll("{inviter}", inviter ? "<@" + inviter + ">" : "Invitador no identificado")
    .replaceAll("{invites}", "—")
    .slice(0, 1900);
}

async function logInvite(guild, settings, title, description, color = 0x5865f2) {
  if (!settings?.log_channel_id) return;
  const channel = await guild.channels.fetch(settings.log_channel_id).catch(() => null);
  if (!channel?.isTextBased() || typeof channel.send !== "function") return;
  const embed = new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setTimestamp();
  const imageUrl = getSafeInviteImageUrl(settings.welcome_image_url);
  if (imageUrl) embed.setImage(imageUrl);
  await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(error => {
    console.error("[INVITACIONES] No se pudo publicar el registro en " + guild.id + ":", error);
  });
}

async function getJoinAttribution(guild) {
  const before = inviteCache.get(guild.id) ?? new Map();
  const fetched = await fetchInvites(guild);
  let used = null;
  if (fetched) {
    for (const invite of fetched.collection.values()) {
      const previousUses = before.get(invite.code)?.uses ?? 0;
      if (Number(invite.uses || 0) > previousUses) {
        used = invite;
        break;
      }
    }
  }
  if (used) return { type: "regular", code: used.code, inviterId: used.inviter?.bot ? null : (used.inviter?.id ?? null) };

  const settings = await getInvitesSettings(guild.id).catch(() => null);
  if (settings?.vanity_enabled) {
    const vanity = await fetchVanity(guild);
    if (vanity && !vanity.removed) {
      const progress = await updateVanityProgress(guild.id, vanity.code, vanity.uses, settings.vanity_levels);
      if (progress?.changed) {
        await syncVanityCommunityRoles(guild, settings, 0);
        await logInvite(guild, settings, "Enlace Vanity modificado", "El código Vanity cambió. Se ha iniciado una nueva temporada y los roles de recompensa anteriores se han retirado de la comunidad.", 0xfee75c);
      } else if (progress?.currentLevel !== progress?.previousLevel) {
        await syncVanityCommunityRoles(guild, settings, progress.currentLevel);
        const title = progress.currentLevel > progress.previousLevel ? "Nuevo nivel Vanity alcanzado" : "Nivel Vanity actualizado";
        await logInvite(guild, settings, title, "La comunidad ahora está en el nivel **" + progress.currentLevel + "** con **" + progress.totalUses + "** usos. Los roles comunitarios se han actualizado.", 0x57f287);
      }
      if (progress?.delta > 0) {
        await logInvite(guild, settings, "Uso de enlace Vanity", "Se han registrado " + progress.delta + " uso(s) nuevos. Progreso de temporada: **" + progress.totalUses + "** usos.", 0x57f287);
      }
      return { type: "vanity", code: vanity.code || "vanity", inviterId: null };
    }
  }
  return { type: "unknown", code: "unknown", inviterId: null };
}

export async function syncInviteRewardRoles(guild, inviterId = null, forceRemove = false) {
  const levels = await getInviteRewardLevels(guild.id);
  const roleIds = [...new Set(await getManagedInviteRewardRoleIds(guild.id))].filter(id => /^\d{17,20}$/.test(id || ""));
  if (!roleIds.length) return;
  const configSignature = JSON.stringify(levels.map(level => [level.required_invites, level.role_id]));
  const previousConfigSignature = inviteRewardConfigCache.get(guild.id);
  inviteRewardConfigCache.set(guild.id, configSignature);
  const guildSettings = await getGuildSettings(guild.id);
  const premium = guildSettings?.premium_status === "premium_permanent";
  const roles = roleIds.map(id => guild.roles.cache.get(id)).filter(Boolean);

  if (forceRemove || !premium) {
    const signature = roleIds.slice().sort().join(",");
    if (!forceRemove && inviteRewardCleanupCache.get(guild.id) === signature) return;
    const members = await guild.members.fetch();
    for (const member of members.values()) {
      if (member.user.bot) continue;
      const remove = roles.filter(role => member.roles.cache.has(role.id)).map(role => role.id);
      if (remove.length) await member.roles.remove(remove, "Retirada de recompensas de invitaciones sin NEXUS PREMIUM").catch(error =>
        console.warn("[INVITACIONES] No se pudieron retirar recompensas a " + member.id + ":", error.message)
      );
    }
    inviteRewardCleanupCache.set(guild.id, signature);
    return;
  }

  const wasCleanedAfterPremiumLoss = inviteRewardCleanupCache.has(guild.id);
  inviteRewardCleanupCache.delete(guild.id);
  if (!inviterId) {
    const configurationChanged = previousConfigSignature !== configSignature;
    if (wasCleanedAfterPremiumLoss || configurationChanged) {
      const inviters = await pool.query(
        `SELECT DISTINCT inviter_id FROM invite_uses
         WHERE guild_id = $1 AND invite_type = 'regular' AND inviter_id IS NOT NULL`,
        [guild.id]
      );
      for (const row of inviters.rows) {
        await syncInviteRewardRoles(guild, row.inviter_id).catch(error =>
          console.warn("[INVITACIONES] No se pudieron recalcular las recompensas de " + row.inviter_id + ":", error.message)
        );
      }
    }
    return;
  }
  const member = await guild.members.fetch(inviterId).catch(() => null);
  if (!member || member.user.bot) return;
  const activeInvites = await getActiveRegularInvites(guild.id, inviterId);
  const earnedRoleIds = new Set(levels
    .filter(level => activeInvites >= Number(level.required_invites))
    .map(level => level.role_id));
  const add = [...earnedRoleIds].filter(id => !member.roles.cache.has(id) && guild.roles.cache.has(id));
  const remove = roleIds.filter(id => !earnedRoleIds.has(id) && member.roles.cache.has(id) && guild.roles.cache.has(id));
  if (remove.length) await member.roles.remove(remove, "Recompensas de invitaciones: objetivo ya no alcanzado");
  if (add.length) await member.roles.add(add, "Recompensa PREMIUM por invitaciones válidas");
}

export async function refreshInviteRewardRoles(client) {
  for (const guild of client.guilds.cache.values()) {
    try {
      const inviters = await pool.query(
        `SELECT DISTINCT inviter_id FROM invite_uses
         WHERE guild_id = $1 AND invite_type = 'regular' AND inviter_id IS NOT NULL`,
        [guild.id]
      );
      for (const row of inviters.rows) {
        await syncInviteRewardRoles(guild, row.inviter_id).catch(error =>
          console.warn("[INVITACIONES] No se pudieron revisar roles de recompensa de " + row.inviter_id + ":", error.message)
        );
      }
    } catch (error) {
      console.error("[INVITACIONES] Error revisando roles por permanencia en " + guild.id + ":", error);
    }
  }
}

export async function refreshInviteMilestoneRewards(client) {
  for (const guild of client.guilds.cache.values()) {
    try {
      const settings = await getInvitesSettings(guild.id);
      if (!settings?.enabled || !Array.isArray(settings.invite_milestones) || !settings.invite_milestones.length) continue;
      const inviters = await pool.query(
        `SELECT DISTINCT inviter_id FROM invite_uses
         WHERE guild_id = $1 AND invite_type = 'regular' AND inviter_id IS NOT NULL`,
        [guild.id]
      );
      for (const row of inviters.rows) {
        const total = await getActiveRegularInvites(guild.id, row.inviter_id);
        const rewards = await grantReachedMilestones({
          guildId: guild.id,
          userId: row.inviter_id,
          source: "invite",
          total,
          milestones: settings.invite_milestones,
          guild
        });
        if (rewards.length) {
          const coins = rewards.reduce((sum, item) => sum + item.coins, 0);
          const xp = rewards.reduce((sum, item) => sum + item.xp, 0);
          await logInvite(guild, settings, "Recompensa por invitaciones", "<@" + row.inviter_id + "> ha recibido **+" +
            coins.toLocaleString("es-ES") + " monedas** y **+" + xp.toLocaleString("es-ES") +
            " XP** por alcanzar un hito de invitaciones válidas.", 0x57f287);
        }
      }
    } catch (error) {
      console.error("[INVITACIONES] Error procesando hitos de invitaciones en " + guild.id + ":", error);
    }
  }
}

export async function handleInviteMemberAdd(member) {
  if (member.user.bot) return;
  try {
    const settings = await getInvitesSettings(member.guild.id);
    if (!settings) return;
    const attribution = await getJoinAttribution(member.guild);
    const safeAttribution = attribution.inviterId === member.id
      ? { type: "unknown", code: "unknown", inviterId: null }
      : attribution;
    const recorded = await recordInviteJoin({
      guildId: member.guild.id,
      userId: member.id,
      inviteCode: safeAttribution.code,
      inviterId: safeAttribution.inviterId,
      inviteType: safeAttribution.type,
      accountCreatedAt: member.user.createdAt
    });
    if (recorded?.invite_type === "regular" && recorded?.inviter_id) {
      await syncInviteRewardRoles(member.guild, recorded.inviter_id).catch(error =>
        console.error("[INVITACIONES] No se pudieron actualizar las recompensas:", error)
      );
    }
    if (settings.enabled && settings.welcome_channel_id) {
      await sendConfiguredMessage(
        member.guild,
        settings.welcome_channel_id,
        welcomeText(settings.welcome_message, member, safeAttribution.inviterId),
        settings.welcome_image_url
      ).catch(error => console.error("[INVITACIONES] No se pudo enviar la bienvenida:", error));
    }
    const source = safeAttribution.type === "regular"
      ? "Invitación de <@" + safeAttribution.inviterId + "> (código " + safeAttribution.code + ")."
      : safeAttribution.type === "vanity" ? "Enlace Vanity del servidor." : "No se pudo identificar la invitación utilizada.";
    await logInvite(member.guild, settings, "Nuevo miembro", "<@" + member.id + "> se ha unido.\n" + source, 0x57f287);
  } catch (error) {
    console.error("[INVITACIONES] Error registrando entrada en " + member.guild.id + ":", error);
  }
}

export async function handleInviteMemberRemove(member) {
  try {
    const settings = await getInvitesSettings(member.guild.id);
    const departed = await recordInviteLeave(member.guild.id, member.id);
    if (departed?.invite_type === "regular" && departed?.inviter_id) {
      await syncInviteRewardRoles(member.guild, departed.inviter_id).catch(error =>
        console.error("[INVITACIONES] No se pudieron recalcular las recompensas tras una salida:", error)
      );
    }
    if (settings) await logInvite(member.guild, settings, "Miembro salió", "<@" + member.id + "> ha abandonado el servidor.", 0xed4245);
  } catch (error) {
    console.error("[INVITACIONES] Error registrando salida en " + member.guild.id + ":", error);
  }
}

async function handleInviteStats(interaction) {
  const target = interaction.options.getUser("usuario") ?? interaction.user;
  const result = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE invite_type = 'regular')::INTEGER AS total,
            COUNT(*) FILTER (WHERE invite_type = 'regular' AND left_at IS NULL)::INTEGER AS active,
            COUNT(*) FILTER (WHERE invite_type = 'regular' AND left_at IS NOT NULL)::INTEGER AS left,
            COALESCE(SUM(rejoin_count) FILTER (WHERE invite_type = 'regular'), 0)::INTEGER AS rejoins
     FROM invite_uses WHERE guild_id = $1 AND inviter_id = $2`,
    [interaction.guildId, target.id]
  );
  const stats = result.rows[0];
  const embed = new EmbedBuilder().setColor(0x5865f2).setTitle("Invitaciones de " + target.username)
    .setThumbnail(target.displayAvatarURL())
    .addFields(
      { name: "Invitaciones válidas", value: String(stats.total), inline: true },
      { name: "Miembros dentro", value: String(stats.active), inline: true },
      { name: "Salidas", value: String(stats.left), inline: true },
      { name: "Reincorporaciones", value: String(stats.rejoins), inline: true }
    );
  await replyEmbed(interaction, { embeds: [embed], ephemeral: false });
}

async function handleInviteVanity(interaction) {
  const settings = await getInvitesSettings(interaction.guildId);
  const progress = await getVanityProgress(interaction.guildId);
  const level = Number(progress?.current_level || 0);
  const current = Array.isArray(settings?.vanity_levels) ? settings.vanity_levels.find(item => Number(item.level) === level) : null;
  const next = Array.isArray(settings?.vanity_levels) ? settings.vanity_levels.find(item => Number(item.level) === level + 1) : null;
  const badge = getVanityBadge(settings?.vanity_levels, level);
  const fields = [
    { name: "Insignia del servidor", value: badge, inline: true },
    { name: "Nivel Vanity", value: String(level) + " / 3", inline: true },
    { name: "Usos de temporada", value: String(Number(progress?.total_uses || 0)), inline: true }
  ];
  if (next) fields.push({ name: "Siguiente nivel", value: (next.badgeEmoji || "🏅") + " " + (next.badgeName || ["Bronce","Plata","Oro"][Number(next.level)-1] || "Insignia") + " · " + Number(next.requiredUses) + " usos", inline: false });
  else if (current) fields.push({ name: "Máximo alcanzado", value: "¡El servidor ha conseguido la insignia más alta!", inline: false });
  const embed = new EmbedBuilder().setColor(0x5865f2).setTitle("Insignia Vanity · " + interaction.guild.name)
    .setDescription(settings?.vanity_enabled ? "Distintivo colectivo del crecimiento de este servidor." : "La progresión Vanity está desactivada en este servidor.")
    .addFields(fields);
  await replyEmbed(interaction, { embeds: [embed], ephemeral: false });
}

async function handleInviteTop(interaction) {
  const rows = await getInviteLeaderboard(interaction.guildId, 10);
  if (!rows.length) {
    await replyEmbed(interaction, { content: "Todavía no hay invitaciones registradas.", ephemeral: true });
    return;
  }
  const lines = rows.map((row, index) =>
    "**" + (index + 1) + ".** <@" + row.inviter_id + "> — " + row.active_invites + " dentro · " + row.total_invites + " invitaciones"
  );
  const embed = new EmbedBuilder().setColor(0x5865f2).setTitle("Top de invitadores").setDescription(lines.join("\n"));
  await replyEmbed(interaction, { embeds: [embed] });
}

export async function handleInvitesInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild() || interaction.commandName !== "invites") return;
  try {
    if (interaction.options.getSubcommand() === "top") await handleInviteTop(interaction);
    else if (interaction.options.getSubcommand() === "vanity") await handleInviteVanity(interaction);
    else await handleInviteStats(interaction);
  } catch (error) {
    console.error("[INVITACIONES] Error en /invites:", error);
    const message = "No se pudo consultar el sistema de invitaciones.";
    if (interaction.replied || interaction.deferred) await followUpEmbed(interaction, { content: message, ephemeral: true }).catch(() => {});
    else await replyEmbed(interaction, { content: message, ephemeral: true }).catch(() => {});
  }
}
