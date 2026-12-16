import { EmbedBuilder, SlashCommandBuilder } from "discord.js";
import { pool } from "../database/database.js";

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
    await pool.query(
      `INSERT INTO bump_events (guild_id, user_id, source, channel_id, message_id)
       VALUES ($1, NULL, 'disboard', $2, $3)
       ON CONFLICT (source, message_id) DO NOTHING`,
      [message.guildId, message.channelId, message.id]
    );
  } catch (error) {
    console.error("[BUMP] Error registrando bump de Disboard:", error);
  }
}

async function publishBump(interaction, settings) {
  if (!settings.bump_channel_id) {
    await interaction.editReply("El administrador todavía no ha configurado el canal de Bump en NEXUS CONTROL.");
    return;
  }

  const channel = await interaction.guild.channels.fetch(settings.bump_channel_id).catch(() => null);
  if (!channel?.isTextBased() || !channel.send) {
    await interaction.editReply("El canal de Bump configurado no existe o no admite mensajes.");
    return;
  }

  const db = await pool.connect();
  let published;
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
      await interaction.editReply("Este servidor todavía está en enfriamiento. Podrás hacer bump de nuevo en aproximadamente " + minutes + " min.");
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

  await interaction.editReply(
    "¡Bump publicado! Se ha enviado a " + (networkPublished + 1) +
    " canal(es) de la red NEXUS. El enfriamiento de este servidor ya está activo."
  );
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    if (published) {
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
  await interaction.editReply(
    "**Estadísticas de Bump · " + interaction.guild.name + "**\n" +
    "Total: **" + all + "**\n" +
    "NEXUS: **" + (totals.nexus || 0) + "**\n" +
    "Disboard: **" + (totals.disboard || 0) + "**"
  );
}

async function showTop(interaction) {
  const result = await pool.query(
    `SELECT user_id, COUNT(*)::INTEGER AS total
       FROM bump_events
      WHERE guild_id = $1 AND source = 'nexus' AND user_id IS NOT NULL
      GROUP BY user_id ORDER BY total DESC, user_id ASC LIMIT 10`,
    [interaction.guildId]
  );
  if (!result.rows.length) {
    await interaction.editReply("Todavía no hay bumps de NEXUS para mostrar en el ranking.");
    return;
  }
  const lines = result.rows.map((row, index) =>
    "**" + (index + 1) + ".** <@" + row.user_id + "> — " + row.total + " bumps"
  );
  await interaction.editReply("**🏆 Ranking de Bump · " + interaction.guild.name + "**\n" + lines.join("\n"));
}

export async function handleBumpInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "bump") return;
  if (!interaction.inGuild()) {
    await interaction.reply({ content: "Este comando solo se puede utilizar dentro de un servidor.", ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    const settings = await getSettings(interaction.guildId);
    if (!settings?.enabled) {
      await interaction.editReply("El módulo Bump está desactivado o todavía no está configurado en NEXUS CONTROL.");
      return;
    }
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === "publicar") await publishBump(interaction, settings);
    else if (subcommand === "estadisticas") await showStats(interaction);
    else if (subcommand === "top") await showTop(interaction);
  } catch (error) {
    console.error("[BUMP] Error procesando /bump:", error);
    await interaction.editReply("No se pudo completar la operación de Bump. Inténtalo de nuevo más tarde.");
  }
}
