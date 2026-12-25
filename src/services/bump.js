import { replyEmbed, followUpEmbed, editReplyEmbed, sendEmbed } from "./embed-messages.js";
import { EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { getGuildSettings } from "../database/guilds.js";
import { pool } from "../database/database.js";
import { grantReachedMilestones } from "./community-rewards.js";
import { recordRpgMissionProgress } from "./economy.js";

const DISBOARD_BOT_ID = "302050872383242240";
const SUCCESS_PATTERNS = [
  /bump done/i,
  /bump realizado/i,
  /servidor.*bumped/i,
  /has hecho bump/i
];

export const bumpCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("bump")
    .setDescription("Promociona este servidor y consulta sus bumps.")
    .addSubcommand(command =>
      command.setName("publicar").setDescription("Publica el servidor en el canal de promoción.")
    )
    .addSubcommand(command =>
      command.setName("estadisticas").setDescription("Consulta las estadísticas de Bump.")
    )
    .addSubcommand(command =>
      command.setName("top").setDescription("Muestra el ranking de usuarios que hacen bump.")
    )
].map(command => command.toJSON());

async function getSettings(guildId) {
  const result = await pool.query(
    "SELECT * FROM bump_settings WHERE guild_id = $1 LIMIT 1",
    [guildId]
  );
  return result.rows[0] ?? null;
}

function isDisboardSuccess(message) {
  if (message.author?.id !== DISBOARD_BOT_ID) return false;
  const text = [
    message.content || "",
    ...(message.embeds || []).flatMap(embed => [
      embed.title || "",
      embed.description || "",
      embed.author?.name || "",
      embed.footer?.text || ""
    ])
  ].join("\n");
  return SUCCESS_PATTERNS.some(pattern => pattern.test(text));
}

export async function handleBumpMessage(message) {
  if (!message.guildId || !isDisboardSuccess(message)) return;
  try {
    const settings = await getSettings(message.guildId);
    if (!settings?.enabled || !settings.disboard_enabled) return;
    if (settings.disboard_channel_id && message.channelId !== settings.disboard_channel_id) return;

    // DISBOARD replies to the slash command. Only trust the interaction owner;
    // never attribute a bump to the most recent message author.
    const userId = String(message.interactionMetadata?.user?.id || message.interaction?.user?.id || "");
    const validUserId = /^\d{17,20}$/.test(userId) ? userId : null;
    const member = validUserId
      ? await message.guild.members.fetch(validUserId).catch(() => null)
      : null;
    const attributedUserId = member?.id || null;
    const inserted = await pool.query(
      `INSERT INTO bump_events
         (guild_id, user_id, source, channel_id, message_id, reminder_at)
       VALUES ($1, $2, 'disboard', $3, $4,
         CASE WHEN $2 IS NULL THEN NULL ELSE NOW() + INTERVAL '2 hours' END)
       ON CONFLICT (source, message_id) DO NOTHING
       RETURNING id`,
      [message.guildId, attributedUserId, message.channelId, message.id]
    );
    if (!inserted.rowCount || !member) {
      if (!member) {
        const metadata = message.interactionMetadata ?? null;
        const legacyInteraction = message.interaction ?? null;
        console.warn(
          "[BUMP] DISBOARD confirmó un bump sin autor verificable: " +
          JSON.stringify({
            guildId: message.guildId,
            messageId: message.id,
            authorId: message.author?.id ?? null,
            authorIsBot: message.author?.bot ?? null,
            webhookId: message.webhookId ?? null,
            candidateUserId: userId || null,
            interactionMetadataPresent: Boolean(metadata),
            interactionMetadataKeys: metadata ? Object.keys(metadata) : [],
            interactionMetadataUserId: metadata?.user?.id ?? null,
            legacyInteractionPresent: Boolean(legacyInteraction),
            legacyInteractionKeys: legacyInteraction ? Object.keys(legacyInteraction) : [],
            legacyInteractionUserId: legacyInteraction?.user?.id ?? null,
            referenceMessageId: message.reference?.messageId ?? null
          })
        );
      }
      return;
    }

    const count = await pool.query(
      "SELECT COUNT(*)::INTEGER AS total FROM bump_events WHERE guild_id=$1 AND user_id=$2 AND source='disboard'",
      [message.guildId, member.id]
    );
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle("💙 ¡Gracias por hacer bump!")
      .setDescription(member.toString() + " ha ayudado a dar visibilidad a **" + message.guild.name + "**.")
      .addFields({ name: "Tus bumps en DISBOARD", value: "**" + Number(count.rows[0]?.total || 0) + "**", inline: true })
      .setFooter({ text: "NEXUS BOT · Gracias por apoyar la comunidad" })
      .setTimestamp();
    await message.channel.send({
      embeds: [embed],
      allowedMentions: { users: [member.id] }
    });
  } catch (error) {
    console.error("[BUMP] Error registrando bump de Disboard:", error);
  }
}

let bumpReminderRunning = false;

export async function processBumpReminders(discordClient) {
  if (bumpReminderRunning) return { skipped: true };
  bumpReminderRunning = true;
  try {
    const due = await pool.query(
      `SELECT id, guild_id, user_id, channel_id
         FROM bump_events
        WHERE source='disboard' AND user_id IS NOT NULL
          AND reminder_at IS NOT NULL AND reminder_at <= NOW()
          AND reminder_sent_at IS NULL
        ORDER BY reminder_at ASC
        LIMIT 50`
    );
    let sent = 0;
    for (const item of due.rows) {
      const guild = discordClient.guilds.cache.get(item.guild_id);
      if (!guild) continue;
      const settings = await getSettings(item.guild_id);
      const channelId = item.channel_id || settings?.disboard_channel_id || settings?.bump_channel_id;
      const channel = channelId ? await guild.channels.fetch(channelId).catch(() => null) : null;
      if (!channel?.isTextBased() || typeof channel.send !== "function") continue;
      try {
        const embed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle("⏰ ¡Ya puedes volver a hacer bump!")
          .setDescription("<@" + item.user_id + ">, han pasado 2 horas desde tu último bump. ¡Ayúdanos a dar más visibilidad a NEXUS!")
          .setTimestamp();
        await channel.send({
          embeds: [embed],
          allowedMentions: { users: [item.user_id] }
        });
        await pool.query(
          "UPDATE bump_events SET reminder_sent_at=NOW() WHERE id=$1 AND reminder_sent_at IS NULL",
          [item.id]
        );
        sent += 1;
      } catch (error) {
        console.warn("[BUMP] No se pudo enviar el recordatorio de " + item.user_id + ":", error?.message || error);
      }
    }
    if (sent) console.log("[BUMP] Recordatorios DISBOARD enviados: " + sent + ".");
    return { success: true, sent };
  } catch (error) {
    console.error("[BUMP] Error revisando recordatorios DISBOARD:", error);
    return { success: false, error };
  } finally {
    bumpReminderRunning = false;
  }
}


async function grantPremiumBumpReward(interaction, settings) {
  if (!settings.premium_rewards_enabled || !settings.reward_role_id) return null;
  const guildSettings = await getGuildSettings(interaction.guildId);
  if (guildSettings?.premium_status !== "premium_permanent") return null;

  const rewardEvery = Math.min(100, Math.max(2, Number(settings.reward_every) || 5));
  const result = await pool.query(
    `SELECT COUNT(*)::INTEGER AS total
       FROM bump_events
      WHERE guild_id = $1 AND user_id = $2 AND source = 'nexus'`,
    [interaction.guildId, interaction.user.id]
  );
  const total = Number(result.rows[0]?.total || 0);
  if (total === 0 || total % rewardEvery !== 0) return null;

  const role = await interaction.guild.roles.fetch(settings.reward_role_id).catch(() => null);
  if (!role || role.managed || role.id === interaction.guild.id) {
    console.warn("[BUMP] El rol de recompensa configurado no existe o no se puede asignar en " + interaction.guildId + ".");
    return null;
  }

  const botMember = await interaction.guild.members.fetchMe().catch(() => null);
  if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles) || !botMember.roles.highest || botMember.roles.highest.comparePositionTo(role) <= 0) {
    console.warn("[BUMP] El bot no puede gestionar el rol de recompensa en " + interaction.guildId + ".");
    return null;
  }

  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member || member.roles.cache.has(role.id)) return null;
  await member.roles.add(role, "Recompensa Premium por alcanzar " + total + " bumps NEXUS");
  return " Además, has recibido el rol " + role.toString() + " por alcanzar " + total + " bumps.";
}

async function publishBump(interaction, settings) {
  if (!settings.bump_channel_id) {
    await editReplyEmbed(interaction, "El administrador todavía no ha configurado el canal de Bump en NEXUS CONTROL.");
    return;
  }

  const channel = await interaction.guild.channels.fetch(settings.bump_channel_id).catch(() => null);
  if (!channel?.isTextBased() || !channel.send) {
    await editReplyEmbed(interaction, "El canal de Bump configurado no existe o no admite mensajes.");
    return;
  }

  const db = await pool.connect();
  let published;
  let committed = false;
  const cooldownSeconds = Math.max(60, Number(settings.cooldown_seconds) || 7200);
  try {
    await db.query("BEGIN");
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [interaction.guildId]);
    const last = await db.query(
      "SELECT bumped_at FROM bump_events WHERE guild_id = $1 ORDER BY bumped_at DESC LIMIT 1",
      [interaction.guildId]
    );
    const lastAt = last.rows[0]?.bumped_at ? new Date(last.rows[0].bumped_at).getTime() : 0;
    const remaining = Math.ceil((lastAt + cooldownSeconds * 1000 - Date.now()) / 1000);
    if (remaining > 0) {
      await db.query("ROLLBACK");
      const minutes = Math.ceil(remaining / 60);
      await editReplyEmbed(interaction, "Este servidor todavía está en enfriamiento. Podrás hacer bump de nuevo en aproximadamente " + minutes + " min.");
      return;
    }

  const inviteUrl = /^https:\/\//i.test(settings.invite_url || "")
    ? settings.invite_url
    : null;
  const buildEmbed = () => {
    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle("🚀 " + interaction.guild.name)
      .setDescription((settings.description || "¡Descubre esta comunidad de Discord!").slice(0, 4000))
      .addFields(
        { name: "Comunidad", value: String(interaction.guild.memberCount || 0) + " miembros", inline: true },
        { name: "Promocionado desde", value: interaction.guild.name, inline: true }
      )
      .setTimestamp(new Date());
    if (inviteUrl) embed.addFields({ name: "Enlace para unirse", value: inviteUrl });
    return embed;
  };

  published = await channel.send({ embeds: [buildEmbed()] });
  await db.query(
    `INSERT INTO bump_events (guild_id, user_id, source, channel_id, message_id)
     VALUES ($1, $2, 'nexus', $3, $4)`,
    [interaction.guildId, interaction.user.id, channel.id, published.id]
  );
  await db.query("COMMIT");
  committed = true;
  await recordRpgMissionProgress({ guildId: interaction.guildId, userId: interaction.user.id, type: "bump", amount: 1 })
    .catch(error => console.error("[LOGROS] No se pudo registrar el bump:", error));

  const destinations = await pool.query(
    `SELECT guild_id, bump_channel_id
       FROM bump_settings
      WHERE enabled = TRUE AND bump_channel_id IS NOT NULL AND guild_id <> $1`,
    [interaction.guildId]
  );
  let networkPublished = 0;
  for (const destination of destinations.rows) {
    const targetGuild = interaction.client.guilds.cache.get(destination.guild_id);
    if (!targetGuild) continue;
    const targetChannel = await targetGuild.channels.fetch(destination.bump_channel_id).catch(() => null);
    if (!targetChannel?.isTextBased() || !targetChannel.send) continue;
    try {
      await targetChannel.send({ embeds: [buildEmbed()] });
      networkPublished++;
    } catch (error) {
      console.warn("[BUMP] No se pudo publicar en " + destination.guild_id + ":", error?.message || error);
    }
  }

  let rewardMessage = "";
  try {
    rewardMessage = await grantPremiumBumpReward(interaction, settings) || "";
  } catch (error) {
    console.warn("[BUMP] No se pudo asignar la recompensa Premium:", error?.message || error);
  }

  try {
    const totalResult = await pool.query(
      `SELECT COUNT(*)::INTEGER AS total FROM bump_events
       WHERE guild_id = $1 AND user_id = $2 AND source = 'nexus'`,
      [interaction.guildId, interaction.user.id]
    );
    const rewards = await grantReachedMilestones({
      guildId: interaction.guildId,
      userId: interaction.user.id,
      source: "bump",
      total: Number(totalResult.rows[0]?.total || 0),
      guild: interaction.guild,
      milestones: settings.reward_milestones
    });
    if (rewards.length) {
      const coins = rewards.reduce((sum, item) => sum + item.coins, 0);
      const xp = rewards.reduce((sum, item) => sum + item.xp, 0);
      rewardMessage += " Recompensa por hito: **+" + coins.toLocaleString("es-ES") + " monedas** y **+" + xp.toLocaleString("es-ES") + " XP**.";
    }
  } catch (error) {
    console.warn("[BUMP] No se pudieron entregar recompensas por hitos:", error?.message || error);
  }

  await editReplyEmbed(interaction, 
    "¡Bump publicado! Se ha enviado a " + (networkPublished + 1) +
    " canal(es) de la red NEXUS. El enfriamiento de este servidor ya está activo." + rewardMessage
  );
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    if (published && !committed) {
      await published.delete().catch(() => {});
    }
    throw error;
  } finally {
    db.release();
  }
}

async function showStats(interaction) {
  const result = await pool.query(
    `SELECT source, COUNT(*)::INTEGER AS total
       FROM bump_events WHERE guild_id = $1 GROUP BY source`,
    [interaction.guildId]
  );
  const totals = Object.fromEntries(result.rows.map(row => [row.source, Number(row.total)]));
  const all = (totals.nexus || 0) + (totals.disboard || 0);
  const guildSettings = await getGuildSettings(interaction.guildId);
  const isPremium = guildSettings?.premium_status === "premium_permanent";
  let details = "";
  if (isPremium) {
    const [periods, leaders, latest] = await Promise.all([
      pool.query(
        `SELECT
           COUNT(*) FILTER (WHERE bumped_at >= NOW() - INTERVAL '7 days')::INTEGER AS last_7_days,
           COUNT(*) FILTER (WHERE bumped_at >= NOW() - INTERVAL '30 days')::INTEGER AS last_30_days
         FROM bump_events WHERE guild_id = $1`,
        [interaction.guildId]
      ),
      pool.query(
        `SELECT user_id, COUNT(*)::INTEGER AS total
           FROM bump_events
          WHERE guild_id = $1 AND source IN ('nexus', 'disboard') AND user_id IS NOT NULL
            AND bumped_at >= NOW() - INTERVAL '30 days'
          GROUP BY user_id ORDER BY total DESC, user_id ASC LIMIT 3`,
        [interaction.guildId]
      ),
      pool.query(
        "SELECT MAX(bumped_at) AS last_bump FROM bump_events WHERE guild_id = $1",
        [interaction.guildId]
      )
    ]);
    const period = periods.rows[0] || {};
    const leaderLines = leaders.rows.length
      ? leaders.rows.map((row, i) => (i + 1) + ". <@" + row.user_id + "> — " + row.total).join("\n")
      : "Todavía no hay participantes.";
    const lastBump = latest.rows[0]?.last_bump
      ? "<t:" + Math.floor(new Date(latest.rows[0].last_bump).getTime() / 1000) + ":R>"
      : "Sin actividad";
    details =
      "\n\n**Informe PREMIUM**\n" +
      "Últimos 7 días: **" + (period.last_7_days || 0) + "**\n" +
      "Últimos 30 días: **" + (period.last_30_days || 0) + "**\n" +
      "Último bump: " + lastBump + "\n" +
      "**Top 3 de los últimos 30 días**\n" + leaderLines;
  }
  await editReplyEmbed(interaction, 
    "**Estadísticas de Bump · " + interaction.guild.name + "**\n" +
    "Total: **" + all + "**\n" +
    "NEXUS: **" + (totals.nexus || 0) + "**\n" +
    "Disboard: **" + (totals.disboard || 0) + "**" + details
  );
}

async function showTop(interaction) {
  const result = await pool.query(
    `SELECT user_id, COUNT(*)::INTEGER AS total
       FROM bump_events
      WHERE guild_id = $1 AND source IN ('nexus', 'disboard') AND user_id IS NOT NULL
      GROUP BY user_id ORDER BY total DESC, user_id ASC LIMIT 10`,
    [interaction.guildId]
  );
  if (!result.rows.length) {
    await editReplyEmbed(interaction, "Todavía no hay bumps de NEXUS para mostrar en el ranking.");
    return;
  }
  const lines = result.rows.map((row, index) =>
    "**" + (index + 1) + ".** <@" + row.user_id + "> — " + row.total + " bumps"
  );
  await editReplyEmbed(interaction, "**🏆 Ranking de Bump · " + interaction.guild.name + "**\n" + lines.join("\n"));
}

export async function refreshBumpMilestoneRewards(client) {
  for (const guild of client.guilds.cache.values()) {
    try {
      const settings = await getSettings(guild.id);
      if (!settings?.enabled || !Array.isArray(settings.reward_milestones) || !settings.reward_milestones.length) continue;
      const participants = await pool.query(
        `SELECT user_id, COUNT(*)::INTEGER AS total
         FROM bump_events
         WHERE guild_id = $1 AND source = 'nexus' AND user_id IS NOT NULL
         GROUP BY user_id`,
        [guild.id]
      );
      for (const row of participants.rows) {
        const rewards = await grantReachedMilestones({
          guildId: guild.id,
          userId: row.user_id,
          source: "bump",
          total: Number(row.total),
          guild,
          milestones: settings.reward_milestones
        });
        if (!rewards.length || !settings.bump_channel_id) continue;
        const channel = await guild.channels.fetch(settings.bump_channel_id).catch(() => null);
        if (!channel?.isTextBased() || typeof channel.send !== "function") continue;
        const coins = rewards.reduce((sum, item) => sum + item.coins, 0);
        const xp = rewards.reduce((sum, item) => sum + item.xp, 0);
        const embed = new EmbedBuilder().setColor(0x57f287).setTitle("🎁 Recompensa por hitos de Bump")
          .setDescription("<@" + row.user_id + "> ha recibido **+" + coins.toLocaleString("es-ES") +
            " monedas** y **+" + xp.toLocaleString("es-ES") + " XP** por sus hitos de Bump.")
          .setTimestamp();
        await channel.send({ embeds: [embed], allowedMentions: { users: [row.user_id] } })
          .catch(error => console.warn("[BUMP] No se pudo avisar de la recompensa pendiente:", error.message));
      }
    } catch (error) {
      console.error("[BUMP] Error revisando hitos pendientes en " + guild.id + ":", error);
    }
  }
}

export async function handleBumpInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "bump") return;
  if (!interaction.inGuild()) {
    await replyEmbed(interaction, { content: "Este comando solo se puede utilizar dentro de un servidor.", ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    const settings = await getSettings(interaction.guildId);
    if (!settings?.enabled) {
      await editReplyEmbed(interaction, "El módulo Bump está desactivado o todavía no está configurado en NEXUS CONTROL.");
      return;
    }
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === "publicar") await publishBump(interaction, settings);
    else if (subcommand === "estadisticas") await showStats(interaction);
    else if (subcommand === "top") await showTop(interaction);
  } catch (error) {
    console.error("[BUMP] Error procesando /bump:", error);
    await editReplyEmbed(interaction, "No se pudo completar la operación de Bump. Inténtalo de nuevo más tarde.");
  }
}
