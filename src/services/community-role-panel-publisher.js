import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  StringSelectMenuBuilder
} from "discord.js";
import { createHash } from "node:crypto";
import {
  getCommunityRolePanelConfig,
  saveCommunityRolePanel,
  setCommunityRolePanelMessage,
  disableCommunityRolePanelConfig
} from "../database/community-role-panels.js";

function buildComponents(panel) {
  const options = Array.isArray(panel.role_options) ? panel.role_options : [];
  if (panel.panel_type === "reactions") return [];
  if (panel.panel_type === "menu") {
    const menu = new StringSelectMenuBuilder()
      .setCustomId("nexus:community:roles:select")
      .setPlaceholder("Selecciona tus roles")
      .setMinValues(1)
      .setMaxValues(panel.selection_mode === "multiple" ? options.length : 1)
      .addOptions(options.map((option) => ({
        label: option.name.slice(0, 100),
        value: option.roleId,
        description: "Elegir el rol " + option.name.slice(0, 80)
      })));
    return [new ActionRowBuilder().addComponents(menu)];
  }

  const rows = [];
  for (let index = 0; index < options.length; index += 5) {
    const buttons = options.slice(index, index + 5).map((option) =>
      new ButtonBuilder()
        .setCustomId("nexus:community:role:" + option.roleId)
        .setLabel(option.name.slice(0, 80))
        .setStyle(ButtonStyle.Secondary)
    );
    rows.push(new ActionRowBuilder().addComponents(buttons));
  }
  return rows;
}

function panelHash(panel) {
  return createHash("sha256").update(JSON.stringify({
    channel_id: panel.channel_id,
    title: panel.title,
    panel_type: panel.panel_type,
    selection_mode: panel.selection_mode,
    role_options: panel.role_options,
    image_url: panel.image_url || null
  })).digest("hex");
}

export async function deactivateCommunityRolePanel(client, guildId, panelId, updatedAt) {
  const panel = await disableCommunityRolePanelConfig(guildId, panelId, updatedAt);
  if (!panel) return { skipped: true, reason: "already_disabled_or_unchanged" };
  if (panel.message_id && panel.published_channel_id) {
    try {
      const guild = client.guilds.cache.get(guildId);
      const channel = guild && await guild.channels.fetch(panel.published_channel_id);
      if (channel?.messages?.fetch) {
        const message = await channel.messages.fetch(panel.message_id);
        await message.edit({ components: [] });
      }
    } catch (error) {
      if (![10008, 10003, 10004].includes(error?.code)) {
        console.error("[COMUNIDAD] No se pudieron retirar los controles del panel:", error);
      }
    }
  }
  console.log("[COMUNIDAD] Panel de roles desactivado en " + guildId + ".");
  return { success: true };
}

export async function publishCommunityRolePanel(client, guildId, panelId) {
  const panel = await getCommunityRolePanelConfig(guildId, panelId);
  if (!panel) return { skipped: true, reason: "no_panel" };

  const guild = client.guilds.cache.get(guildId);
  if (!guild) return { skipped: true, reason: "bot_not_in_guild" };

  const options = Array.isArray(panel.role_options) ? panel.role_options : [];
  if (options.length < 1 || options.length > 25) {
    throw new Error("El panel debe tener entre 1 y 25 roles.");
  }

  for (const option of options) {
    if (!/^\d{17,20}$/.test(option.roleId || "") || typeof option.name !== "string" || !option.name.trim()) {
      throw new Error("El panel contiene un rol no válido.");
    }
    const role = await guild.roles.fetch(option.roleId);
    if (!role || !role.editable || role.managed || role.id === guild.id) {
      throw new Error("El rol " + option.name + " no existe o está por encima del rol de NEXUS BOT.");
    }
  }

  const channel = await guild.channels.fetch(panel.channel_id);
  if (!channel?.isTextBased() || !channel.send) {
    throw new Error("El canal configurado no existe o no admite mensajes.");
  }

  const hash = panelHash(panel);
  if (panel.message_id && panel.published_hash === hash) {
    try {
      const publishedChannel = await guild.channels.fetch(panel.published_channel_id || channel.id);
      if (publishedChannel?.messages?.fetch) {
        await publishedChannel.messages.fetch(panel.message_id);
        return { skipped: true, reason: "already_published" };
      }
    } catch (error) {
      if (![10008, 10003].includes(error?.code)) throw error;
      console.warn("[COMUNIDAD] El mensaje del panel " + panelId + " ya no existe; se publicará uno nuevo en " + guildId + ".");
    }
  }

  const payload = {
    content: "**" + panel.title + "**",
    embeds: panel.image_url ? [{ image: { url: panel.image_url } }] : [],
    components: buildComponents(panel),
    allowedMentions: { parse: [] }
  };

  let message = null;
  const previousMessageId = panel.message_id;
  const previousChannelId = panel.published_channel_id;
  if (previousMessageId && previousChannelId === channel.id) {
    try {
      const previousChannel = await guild.channels.fetch(previousChannelId);
      const previousMessage = await previousChannel.messages.fetch(previousMessageId);
      message = await previousMessage.edit(payload);
    } catch (error) {
      if (error?.code !== 10008 && error?.code !== 10003) throw error;
    }
  }

  if (!message) {
    message = await channel.send(payload);
    if (previousMessageId) {
      // Si el panel cambia de canal o el mensaje anterior ya no existe,
      // retiramos sus controles para que no quede una copia interactiva.
      if (previousChannelId) {
        try {
          const previousChannel = await guild.channels.fetch(previousChannelId);
          if (previousChannel?.messages?.fetch) {
            const previousMessage = await previousChannel.messages.fetch(previousMessageId);
            await previousMessage.edit({ components: [] });
          }
        } catch (error) {
          if (![10008, 10003, 10004].includes(error?.code)) {
            console.error("[COMUNIDAD] No se pudieron retirar los controles del panel anterior:", error);
          }
        }
      }
      const { disableCommunityRolePanel } = await import("../database/community-role-panels.js");
      await disableCommunityRolePanel(previousMessageId);
    }
  }

  // Los paneles por reacciones usan reacciones reales de Discord en lugar de componentes.
  // Se retiran primero las reacciones del propio bot para que los cambios de emoji no acumulen controles antiguos.
  for (const existingReaction of message.reactions.cache.values()) {
    if (existingReaction.me) {
      await existingReaction.users.remove(client.user.id).catch(() => {});
    }
  }
  if (panel.panel_type === "reactions") {
    for (const option of options) {
      const configuredEmoji = String(option.emoji || "").trim();
      const customEmoji = configuredEmoji.match(/^<a?:[a-zA-Z0-9_]+:(\\d{17,20})>$/);
      await message.react(customEmoji ? customEmoji[1] : configuredEmoji);
    }
  }

  await saveCommunityRolePanel({
    guildId,
    channelId: channel.id,
    messageId: message.id,
    panelType: panel.panel_type,
    selectionMode: panel.selection_mode,
    roleOptions: options,
    maxValues: panel.selection_mode === "multiple" ? options.length : 1
  });
  await setCommunityRolePanelMessage(guildId, panelId, channel.id, message.id, hash);

  console.log("[COMUNIDAD] Panel de roles publicado/actualizado en " + guildId + ".");
  return { success: true, messageId: message.id };
}
