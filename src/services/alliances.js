import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits
} from "discord.js";
import { pool } from "../database/database.js";

const DEFAULT_EMBED = {
  title: "🤝 Solicitud de alianza",
  description: "¿Quieres colaborar con nuestra comunidad? Completa el formulario y nuestro equipo revisará tu propuesta.",
  color: "#397de8",
  image_url: "",
  thumbnail_url: "",
  footer: "NEXUS BOT · ALIANZAS"
};
const validId = value => /^\d{17,20}$/.test(String(value || ""));
const safeColor = value => /^#[0-9a-f]{6}$/i.test(String(value || "")) ? Number.parseInt(value.slice(1),16) : 0x397de8;
const makeEmbed = (title, description, config = {}) => {
  const c = { ...DEFAULT_EMBED, ...(config || {}) };
  const embed = new EmbedBuilder().setColor(safeColor(c.color)).setTitle(String(title || c.title).slice(0,256))
    .setDescription(String(description || c.description).slice(0,4000));
  if (c.image_url) embed.setImage(c.image_url);
  if (c.thumbnail_url) embed.setThumbnail(c.thumbnail_url);
  if (c.footer) embed.setFooter({ text: String(c.footer).slice(0,2048) });
  return embed;
};
const replyEmbed = (title, description, color = "#397de8") => ({
  embeds: [makeEmbed(title, description, { color, footer: "NEXUS BOT · ALIANZAS" })],
  ephemeral: true
});
async function getConfig(guildId) {
  return (await pool.query("SELECT * FROM alliances_settings WHERE guild_id=$1", [guildId])).rows[0] || null;
}
function panelComponents() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("nexus_alliance_apply").setLabel("Solicitar alianza").setEmoji("🤝").setStyle(ButtonStyle.Primary)
  )];
}
function applicationComponents(id) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("nexus_alliance_approve:" + id).setLabel("Aprobar").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("nexus_alliance_reject:" + id).setLabel("Rechazar").setStyle(ButtonStyle.Danger)
  )];
}
export async function applyAlliancesControlConfig(guildId, config, updatedAt) {
  const old = (await pool.query("SELECT control_updated_at FROM alliances_settings WHERE guild_id=$1", [guildId])).rows[0];
  if (old?.control_updated_at && new Date(old.control_updated_at) >= new Date(updatedAt)) return false;
  const roles = Array.isArray(config.staff_role_ids) ? config.staff_role_ids.filter(validId).slice(0,30) : [];
  const embed = { ...DEFAULT_EMBED, ...(config.embed_config || {}) };
  await pool.query(`
    INSERT INTO alliances_settings
      (guild_id,enabled,request_channel_id,review_channel_id,announcement_channel_id,staff_role_ids,embed_config,control_updated_at)
    VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)
    ON CONFLICT(guild_id) DO UPDATE SET enabled=EXCLUDED.enabled,
      request_channel_id=EXCLUDED.request_channel_id,review_channel_id=EXCLUDED.review_channel_id,
      announcement_channel_id=EXCLUDED.announcement_channel_id,staff_role_ids=EXCLUDED.staff_role_ids,
      embed_config=EXCLUDED.embed_config,control_updated_at=EXCLUDED.control_updated_at,updated_at=NOW()
  `, [guildId, !!config.enabled, config.request_channel_id || null, config.review_channel_id || null,
    config.announcement_channel_id || null, JSON.stringify(roles), JSON.stringify(embed), updatedAt]);
  return true;
}
export async function publishAlliancesPanel(client, guildId) {
  const config = await getConfig(guildId);
  if (!config) return;
  const guild = await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return;
  const channel = config.request_channel_id ? await guild.channels.fetch(config.request_channel_id).catch(() => null) : null;
  if (!config.enabled || !channel?.isTextBased() || channel.isDMBased()) {
    if (config.panel_message_id && channel?.isTextBased()) {
      const old = await channel.messages.fetch(config.panel_message_id).catch(() => null);
      await old?.delete().catch(() => {});
    }
    await pool.query("UPDATE alliances_settings SET panel_message_id=NULL WHERE guild_id=$1", [guildId]);
    return;
  }
  const c = config.embed_config || DEFAULT_EMBED;
  const embed = makeEmbed(c.title, c.description, c);
  let message = config.panel_message_id ? await channel.messages.fetch(config.panel_message_id).catch(() => null) : null;
  if (message) await message.edit({ embeds: [embed], components: panelComponents() });
  else message = await channel.send({ embeds: [embed], components: panelComponents() });
  await pool.query("UPDATE alliances_settings SET panel_message_id=$2 WHERE guild_id=$1", [guildId, message.id]);
}
async function canManage(interaction, config) {
  if (interaction.user.id === interaction.guild.ownerId) return true;
  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  return !!member && (member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild) ||
    (config?.staff_role_ids || []).some(id => member.roles.cache.has(id)));
}
async function showApplicationModal(interaction) {
  const modal = new ModalBuilder().setCustomId("nexus_alliance_application").setTitle("Solicitar alianza");
  modal.addComponents(
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("server_name").setLabel("Nombre del servidor").setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("invite_url").setLabel("Enlace de invitación permanente").setStyle(TextInputStyle.Short).setMaxLength(200).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("representative").setLabel("ID Discord del representante").setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(true)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("target_guild").setLabel("ID del servidor (opcional)").setStyle(TextInputStyle.Short).setMaxLength(20).setRequired(false)),
    new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId("description").setLabel("Propuesta de colaboración").setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true))
  );
  await interaction.showModal(modal);
}
async function submitApplication(interaction) {
  await interaction.deferReply({ ephemeral: true });
  const config = await getConfig(interaction.guildId);
  if (!config?.enabled) {
    await interaction.editReply(replyEmbed("⚠️ Alianzas desactivado", "Este módulo no está disponible en este servidor.", "#e0a12b"));
    return;
  }
  const serverName = interaction.fields.getTextInputValue("server_name").trim();
  const inviteUrl = interaction.fields.getTextInputValue("invite_url").trim();
  const representative = interaction.fields.getTextInputValue("representative").trim();
  const targetGuild = interaction.fields.getTextInputValue("target_guild").trim();
  const description = interaction.fields.getTextInputValue("description").trim();
  let invite;
  try { invite = new URL(inviteUrl); } catch { invite = null; }
  if (!serverName || !invite || !["discord.gg","www.discord.gg","discord.com","www.discord.com"].includes(invite.hostname) ||
      !/^\d{17,20}$/.test(representative) || (targetGuild && !validId(targetGuild))) {
    await interaction.editReply(replyEmbed("❌ Datos no válidos", "Comprueba el nombre, el enlace de invitación y los ID de Discord.", "#e05252"));
    return;
  }
  const duplicate = await pool.query(
    "SELECT id FROM alliances_applications WHERE guild_id=$1 AND requester_id=$2 AND status='pending' LIMIT 1",
    [interaction.guildId, interaction.user.id]
  );
  if (duplicate.rowCount) {
    await interaction.editReply(replyEmbed("📨 Solicitud pendiente", "Ya tienes una solicitud de alianza pendiente de revisión.", "#e0a12b"));
    return;
  }
  const row = (await pool.query(`
    INSERT INTO alliances_applications
      (guild_id,requester_id,server_name,target_guild_id,invite_url,representative_user_id,description)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *
  `, [interaction.guildId, interaction.user.id, serverName, targetGuild || null, invite.toString(), representative, description])).rows[0];
  const review = config.review_channel_id ? await interaction.guild.channels.fetch(config.review_channel_id).catch(() => null) : null;
  if (!review?.isTextBased() || review.isDMBased()) {
    await pool.query("DELETE FROM alliances_applications WHERE id=$1", [row.id]);
    await interaction.editReply(replyEmbed("⚠️ Configuración incompleta", "El equipo todavía no ha configurado un canal válido para revisar solicitudes.", "#e0a12b"));
    return;
  }
  const embed = makeEmbed("🤝 Nueva solicitud de alianza · #" + row.id,
    "**Servidor:** " + serverName + "\n**Representante:** <@" + representative + ">\n**Solicitante:** <@" + interaction.user.id + ">\n**Invitación:** " + invite.toString() +
    (targetGuild ? "\n**ID del servidor:** " + targetGuild : "") + "\n\n**Propuesta:**\n" + description,
    config.embed_config || DEFAULT_EMBED);
  await review.send({ embeds: [embed], components: applicationComponents(row.id), allowedMentions: { users: [representative, interaction.user.id] } });
  await pool.query("INSERT INTO alliances_events(application_id,actor_id,event_type,details) VALUES($1,$2,'submitted',$3::jsonb)",
    [row.id, interaction.user.id, JSON.stringify({ reviewChannelId: review.id })]);
  const rep = await interaction.client.users.fetch(representative).catch(() => null);
  await rep?.send({ embeds: [makeEmbed("📨 Invitación a colaborar con " + interaction.guild.name,
    "El servidor **" + interaction.guild.name + "** ha enviado una propuesta de alianza con **" + serverName + "**.\n\n**Propuesta:**\n" + description +
    "\n\nLa solicitud está pendiente de revisión por el equipo del servidor de origen.", config.embed_config || DEFAULT_EMBED)] }).catch(() => {});
  await interaction.editReply(replyEmbed("✅ Solicitud enviada", "Tu propuesta se ha enviado al equipo para su revisión. Recibirás una respuesta cuando se gestione."));
}
async function approve(interaction, id) {
  await interaction.deferReply({ ephemeral: true });
  const config = await getConfig(interaction.guildId);
  if (!await canManage(interaction, config)) {
    await interaction.editReply(replyEmbed("🔒 Acceso restringido", "No tienes permisos para aprobar solicitudes.", "#e05252"));
    return;
  }
  const application = (await pool.query(
    "UPDATE alliances_applications SET status='active',reviewed_by=$3,updated_at=NOW() WHERE id=$1 AND guild_id=$2 AND status='pending' RETURNING *",
    [id, interaction.guildId, interaction.user.id]
  )).rows[0];
  if (!application) {
    await interaction.editReply(replyEmbed("⚠️ Solicitud no disponible", "Esta solicitud ya se ha gestionado o no existe.", "#e0a12b"));
    return;
  }
  const channel = config.announcement_channel_id ? await interaction.guild.channels.fetch(config.announcement_channel_id).catch(() => null) : null;
  if (channel?.isTextBased() && !channel.isDMBased()) {
    await channel.send({ embeds: [makeEmbed("🤝 Nueva alianza: " + application.server_name,
      "**Comunidad:** " + application.server_name + "\n**Invitación:** " + application.invite_url +
      "\n\n" + application.description, config.embed_config || DEFAULT_EMBED)] });
  }
  await pool.query("INSERT INTO alliances_events(application_id,actor_id,event_type,details) VALUES($1,$2,'approved',$3::jsonb)",
    [application.id, interaction.user.id, JSON.stringify({ announcementChannelId: channel?.id || null })]);
  await interaction.editReply(replyEmbed("✅ Alianza aprobada", "La alianza con **" + application.server_name + "** se ha activado."));
  const applicant = await interaction.client.users.fetch(application.requester_id).catch(() => null);
  await applicant?.send({ embeds: [makeEmbed("✅ Alianza aprobada", "La propuesta con **" + application.server_name + "** ha sido aprobada en **" + interaction.guild.name + "**.", config.embed_config || DEFAULT_EMBED)] }).catch(() => {});
}
async function reject(interaction, id) {
  await interaction.deferReply({ ephemeral: true });
  const config = await getConfig(interaction.guildId);
  if (!await canManage(interaction, config)) {
    await interaction.editReply(replyEmbed("🔒 Acceso restringido", "No tienes permisos para rechazar solicitudes.", "#e05252"));
    return;
  }
  const application = (await pool.query(
    "UPDATE alliances_applications SET status='rejected',reviewed_by=$3,updated_at=NOW() WHERE id=$1 AND guild_id=$2 AND status='pending' RETURNING *",
    [id, interaction.guildId, interaction.user.id]
  )).rows[0];
  if (!application) {
    await interaction.editReply(replyEmbed("⚠️ Solicitud no disponible", "Esta solicitud ya se ha gestionado o no existe.", "#e0a12b"));
    return;
  }
  await pool.query("INSERT INTO alliances_events(application_id,actor_id,event_type) VALUES($1,$2,'rejected')", [application.id, interaction.user.id]);
  await interaction.editReply(replyEmbed("❌ Solicitud rechazada", "La solicitud de **" + application.server_name + "** ha sido rechazada.", "#e05252"));
  const applicant = await interaction.client.users.fetch(application.requester_id).catch(() => null);
  await applicant?.send({ embeds: [makeEmbed("❌ Solicitud de alianza no aprobada", "La propuesta con **" + application.server_name + "** no ha sido aprobada.", config.embed_config || DEFAULT_EMBED)] }).catch(() => {});
}
export async function handleAlliancesInteraction(interaction) {
  try {
    if (interaction.isButton() && interaction.customId === "nexus_alliance_apply") {
      const config = await getConfig(interaction.guildId);
      if (!config?.enabled) return interaction.reply(replyEmbed("⚠️ No disponible", "El sistema de alianzas está desactivado.", "#e0a12b"));
      await showApplicationModal(interaction);
      return;
    }
    if (interaction.isModalSubmit() && interaction.customId === "nexus_alliance_application") {
      await submitApplication(interaction);
      return;
    }
    if (!interaction.isButton()) return;
    const [action, id] = interaction.customId.split(":");
    if (action === "nexus_alliance_approve") await approve(interaction, id);
    else if (action === "nexus_alliance_reject") await reject(interaction, id);
  } catch (error) {
    console.error("[ALIANZAS] Error procesando interacción:", error);
    const payload = replyEmbed("⚠️ No se pudo completar la acción", "Comprueba los permisos del bot y vuelve a intentarlo.", "#e05252");
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => {});
    else await interaction.reply(payload).catch(() => {});
  }
}
