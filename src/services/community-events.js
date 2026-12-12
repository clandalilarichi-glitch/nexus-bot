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

async function sendCommunityMessage(guild, channelId, content) {
  if (!channelId || !content) return;

  try {
    const channel = await guild.channels.fetch(channelId);
    if (!channel?.isTextBased() || !channel.send) {
      console.warn(
        "[COMUNIDAD] El canal " + channelId + " no existe o no admite mensajes en " + guild.id + "."
      );
      return;
    }

    await channel.send({
      content,
      allowedMentions: { parse: [] }
    });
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

    if (settings.welcome_enabled) {
      const content = formatMessage(
        settings.welcome_message,
        member,
        member.guild
      );
      await sendCommunityMessage(
        member.guild,
        settings.welcome_channel_id,
        content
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
      content
    );
  } catch (error) {
    console.error(
      "[COMUNIDAD] Error procesando la salida de " + member.id + ":",
      error
    );
  }
}
