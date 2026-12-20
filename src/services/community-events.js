import { EmbedBuilder, PermissionsBitField } from "discord.js";
import { pool } from "../database/database.js";
import {
  ensureCommunitySettings,
  getCommunitySettings
} from "../database/community.js";

function formatMessage(template, member, guild) {
  return template
    .replaceAll("{user}", "<@" + member.id + ">")
    .replaceAll("{username}", member.user.username)
    .replaceAll("{server}", guild.name)
    .replaceAll("{membercount}", String(guild.memberCount));
}

async function sendCommunityMessage(guild, channelId, content, imageUrl = null, title = "NEXUS BOT · Comunidad", embedOptions = {}) {
  if (!channelId || !content) return;

  try {
    const channel = await guild.channels.fetch(channelId);
    if (!channel?.isTextBased() || !channel.send) {
      console.warn(
        "[COMUNIDAD] El canal " + channelId + " no existe o no admite mensajes en " + guild.id + "."
      );
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(/^#[0-9a-fA-F]{6}$/.test(embedOptions.color || "") ? embedOptions.color : 0x5865f2)
      .setTitle(String(embedOptions.title || title).slice(0, 256))
      .setDescription(String(embedOptions.description || content).slice(0, 4000))
      .setFooter({ text: "NEXUS BOT · " + guild.name })
      .setTimestamp();
    if (imageUrl) embed.setImage(imageUrl);
    if (embedOptions.thumbnailUrl) embed.setThumbnail(embedOptions.thumbnailUrl);
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
  } catch (error) {
    console.error(
      "[COMUNIDAD] No se pudo enviar un mensaje en " + guild.id + ":",
      error
    );
  }
}

export async function handleCommunityMemberAdd(member) {
  try {
    await ensureCommunitySettings(member.guild.id);
    const settings = await getCommunitySettings(member.guild.id);
    if (!settings?.enabled) return;

    if (settings.autorole_enabled && Array.isArray(settings.autorole_role_ids)) {
      for (const roleId of settings.autorole_role_ids) {
        try {
          const role = await member.guild.roles.fetch(roleId);
          if (role && role.editable) {
            await member.roles.add(role, "Autorol configurado en NEXUS CONTROL");
          } else {
            console.warn(
              "[COMUNIDAD] No se pudo asignar el rol " + roleId + " en " + member.guild.id + ": rol no editable o inexistente."
            );
          }
        } catch (error) {
          console.error(
            "[COMUNIDAD] Error asignando el rol " + roleId + " en " + member.guild.id + ":",
            error
          );
        }
      }
    }

    await handleCommunityPresentation(member);

    if (settings.welcome_enabled) {
      const content = formatMessage(
        settings.welcome_message,
        member,
        member.guild
      );
      await sendCommunityMessage(
        member.guild,
        settings.welcome_channel_id,
        content,
        settings.welcome_image_url,
        "👋 ¡Bienvenido/a a " + member.guild.name + "!",
        { title: formatMessage(settings.welcome_embed_title || "", member, member.guild), description: formatMessage(settings.welcome_embed_description || "", member, member.guild), color: settings.welcome_embed_color, thumbnailUrl: settings.welcome_embed_thumbnail_url }
      );
    }
  } catch (error) {
    console.error(
      "[COMUNIDAD] Error procesando la entrada de " + member.id + ":",
      error
    );
  }
}

export async function handleCommunityMemberRemove(member) {
  try {
    const settings = await getCommunitySettings(member.guild.id);
    if (!settings?.enabled || !settings.goodbye_enabled) return;

    const content = formatMessage(
      settings.goodbye_message,
      member,
      member.guild
    );

    await sendCommunityMessage(
      member.guild,
      settings.goodbye_channel_id,
      content,
      settings.goodbye_image_url,
      "💙 Hasta pronto",
      { title: formatMessage(settings.goodbye_embed_title || "", member, member.guild), description: formatMessage(settings.goodbye_embed_description || "", member, member.guild), color: settings.goodbye_embed_color, thumbnailUrl: settings.goodbye_embed_thumbnail_url }
    );
  } catch (error) {
    console.error(
      "[COMUNIDAD] Error procesando la salida de " + member.id + ":",
      error
    );
  }
}


function hasCompletedOnboarding(member) {
  // Membership Screening is separate from Community Onboarding.
  if (member.pending) return false;

  // Discord member flags:
  // COMPLETED_ONBOARDING = 1 << 1
  // STARTED_ONBOARDING   = 1 << 3
  const flags = BigInt(member.flags?.bitfield ?? 0);
  const completedOnboarding = (flags & 2n) === 2n;
  const startedOnboarding = (flags & 8n) === 8n;

  if (completedOnboarding) return true;
  if (startedOnboarding) return false;

  // If neither onboarding flag is present, the member is not in an
  // onboarding flow, so do not block the configured introduction.
  return true;
}

export async function handleCommunityPresentation(member) {
  let reserved = false;
  try {
    if (!hasCompletedOnboarding(member)) return;
    const settings = await getCommunitySettings(member.guild.id);
    if (!settings?.presentation_enabled || !settings.presentation_channel_id) return;

    const reservation = await pool.query(
      `INSERT INTO community_presentations (guild_id, user_id)
       VALUES ($1, $2)
       ON CONFLICT (guild_id, user_id) DO NOTHING
       RETURNING user_id`,
      [member.guild.id, member.id]
    );
    if (reservation.rowCount === 0) return;
    reserved = true;

    const channel = await member.guild.channels.fetch(settings.presentation_channel_id);
    if (!channel?.isTextBased() || !channel.send) {
      throw new Error("El canal de presentaciones no existe o no admite mensajes.");
    }

    const botMember = member.guild.members.me ?? await member.guild.members.fetchMe();
    const requiredPermissions = [
      PermissionsBitField.Flags.ViewChannel,
      channel.isThread?.()
        ? PermissionsBitField.Flags.SendMessagesInThreads
        : PermissionsBitField.Flags.SendMessages
    ];
    const channelPermissions = channel.permissionsFor(botMember);
    if (!channelPermissions?.has(requiredPermissions)) {
      throw new Error(
        "NEXUS BOT necesita permisos para ver el canal y enviar mensajes" +
        (channel.isThread?.() ? " en hilos." : ".")
      );
    }

    const formatIntroduction = (value) => String(value || "")
      .replaceAll("{username}", member.user.username)
      .replaceAll("{server}", member.guild.name)
      .replaceAll("{membercount}", String(member.guild.memberCount));
    const prompt = formatIntroduction(settings.presentation_prompt || "¡Demos la bienvenida a {username}!");
    const questions = formatIntroduction(settings.presentation_questions || "");
    const content = [prompt, questions].filter(Boolean).join("\n\n").slice(0, 2000);
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle("👋 ¡Preséntate en la comunidad!")
      .setDescription(content)
      .setFooter({ text: "NEXUS BOT · " + member.guild.name })
      .setTimestamp();
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    console.log("[COMUNIDAD] Presentación publicada para " + member.id + " en " + member.guild.id + ".");
  } catch (error) {
    if (reserved) {
      await pool.query(
        "DELETE FROM community_presentations WHERE guild_id = $1 AND user_id = $2",
        [member.guild.id, member.id]
      ).catch(() => {});
    }
    console.error("[COMUNIDAD] No se pudo publicar la presentación de " + member.id + ":", error);
  }
}
