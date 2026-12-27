import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, PermissionFlagsBits, SlashCommandBuilder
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
export const alliancesCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("alianzas")
    .setDescription("Gestionar las alianzas de este servidor.")
    .addSubcommand(sub => sub.setName("activas").setDescription("Consultar las alianzas activas."))
    .addSubcommand(sub => sub.setName("historial").setDescription("Consultar las últimas solicitudes y alianzas.")
      .addIntegerOption(option => option.setName("limite").setDescription("Número de registros (1 a 20).").setMinValue(1).setMaxValue(20).setRequired(false)))
    .addSubcommand(sub => sub.setName("estadisticas").setDescription("Ver las estadísticas de Alianzas."))
    .addSubcommand(sub => sub.setName("finalizar").setDescription("Finalizar una alianza activa.")
      .addStringOption(option => option.setName("id").setDescription("ID interno de la alianza.").setRequired(true).setMaxLength(20))
      .addStringOption(option => option.setName("motivo").setDescription("Motivo de la finalización.").setRequired(true).setMaxLength(1000)))
].map(command => command.toJSON());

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
function representativeComponents(id) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("nexus_alliance_rep_accept:" + id).setLabel("Aceptar alianza").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("nexus_alliance_rep_reject:" + id).setLabel("Rechazar").setStyle(ButtonStyle.Danger)
  )];
}
function targetComponents(id) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("nexus_alliance_target_approve:" + id).setLabel("Aceptar alianza").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("nexus_alliance_target_reject:" + id).setLabel("Rechazar").setStyle(ButtonStyle.Danger)
  )];
}
function applicationComponents(id) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("nexus_alliance_approve:" + id).setLabel("Aprobar").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("nexus_alliance_reject:" + id).setLabel("Rechazar").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("nexus_alliance_manual_approve:" + id).setLabel("Aprobar tras verificación manual").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("nexus_alliance_request_info:" + id).setLabel("Solicitar información").setStyle(ButtonStyle.Primary)
  )];
}
function representativeReplyComponents(id) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("nexus_alliance_rep_reply:" + id).setLabel("Responder al equipo").setStyle(ButtonStyle.Primary)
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
export async function handleAllianceMessage(message) {
  if (!message.guild || message.author.bot || message.webhookId || message.system ||
      !/^solicito\s+alianza\b/i.test(message.content.trim())) return;
  const config = await getConfig(message.guildId);
  if (!config?.enabled || message.channelId !== config.request_channel_id) return;
  const embedConfig = config.embed_config || DEFAULT_EMBED;
  const description = [embedConfig.description || DEFAULT_EMBED.description,
    "Antes de solicitar una alianza, pasa por <#1569126692872659035> y comprueba que cumples los requisitos. Si los cumples, pulsa **Solicitar alianza** y envía la plantilla del servidor. El equipo autorizado revisará tu solicitud."].join("\n\n");
  await message.reply({
    content: "<@&1569814617478266971> <@&1569131326018293845>",
    embeds: [makeEmbed(embedConfig.title || "🤝 Solicitud de alianza", description, embedConfig)],
    components: panelComponents(),
    allowedMentions: { roles: ["1569814617478266971", "1569131326018293845"], repliedUser: false }
  });
}

async function canManage(interaction, config) {
  if (interaction.user.id === interaction.guild.ownerId) return true;
  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  return !!member && (member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild) ||
    member.roles.cache.has("1569131326018293845") || (config?.staff_role_ids || []).some(id => member.roles.cache.has(id)));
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
      !/^\d{17,20}$/.test(representative) || (targetGuild && (!validId(targetGuild) || targetGuild === interaction.guildId))) {
    await interaction.editReply(replyEmbed("❌ Datos no válidos", "Comprueba el nombre, el enlace de invitación y los ID de Discord. El servidor de destino debe ser distinto.", "#e05252"));
    return;
  }
  const targetGuildObject = targetGuild ? interaction.client.guilds.cache.get(targetGuild) || null : null;
  const targetConfig = targetGuildObject ? await getConfig(targetGuild) : null;
  let targetReviewChannel = targetConfig?.enabled && targetConfig.review_channel_id
    ? await targetGuildObject.channels.fetch(targetConfig.review_channel_id).catch(() => null) : null;
  if (!targetReviewChannel?.isTextBased() || targetReviewChannel.isDMBased()) targetReviewChannel = null;
  let targetBotWorkflow = !!targetReviewChannel;
  const duplicate = await pool.query(
    "SELECT id FROM alliances_applications WHERE guild_id=$1 AND requester_id=$2 AND status='pending' LIMIT 1",
    [interaction.guildId, interaction.user.id]
  );
  if (duplicate.rowCount) {
    await interaction.editReply(replyEmbed("📨 Solicitud pendiente", "Ya tienes una solicitud de alianza pendiente de revisión.", "#e0a12b"));
    return;
  }
  const cooldown = await pool.query(
    "SELECT created_at FROM alliances_applications WHERE guild_id=$1 AND created_at > NOW() - INTERVAL '12 hours' ORDER BY created_at DESC LIMIT 1",
    [interaction.guildId]
  );
  if (cooldown.rowCount) {
    const nextAllowed = Math.floor((new Date(cooldown.rows[0].created_at).getTime() + 12 * 60 * 60 * 1000) / 1000);
    await interaction.editReply(replyEmbed("⏳ Espera antes de enviar otra solicitud",
      "Este servidor podrá enviar otra solicitud de alianza <t:" + nextAllowed + ":R>. El cooldown es de 12 horas.", "#e0a12b"));
    return;
  }
  const row = (await pool.query(`
    INSERT INTO alliances_applications
      (guild_id,requester_id,server_name,target_guild_id,invite_url,representative_user_id,description,target_bot_installed)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *
  `, [interaction.guildId, interaction.user.id, serverName, targetGuild || null, invite.toString(), representative, description, targetBotWorkflow])).rows[0];
  let review = config.review_channel_id ? await interaction.guild.channels.fetch(config.review_channel_id).catch(() => null) : null;
  if (!review?.isTextBased() || review.isDMBased()) {
    review = await interaction.guild.channels.fetch("1569127273217400982").catch(() => null);
  }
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
  if (targetBotWorkflow) {
    try {
      await targetReviewChannel.send({
        embeds: [makeEmbed("🤝 Solicitud de alianza recibida · #" + row.id,
          "**Servidor solicitante:** " + interaction.guild.name + "\n**Propuesta:**\n" + description + "\n\nEl equipo del servidor solicitante también debe aprobarla.",
          targetConfig.embed_config || DEFAULT_EMBED)],
        components: targetComponents(row.id),
        allowedMentions: { users: [representative] }
      });
    } catch (error) {
      targetBotWorkflow = false;
      await pool.query("UPDATE alliances_applications SET target_bot_installed=FALSE WHERE id=$1", [row.id]);
      console.error("[ALIANZAS] No se pudo enviar la solicitud al servidor destino; se usará confirmación por DM:", error);
    }
  }
  await pool.query("INSERT INTO alliances_events(application_id,actor_id,event_type,details) VALUES($1,$2,'submitted',$3::jsonb)",
    [row.id, interaction.user.id, JSON.stringify({ reviewChannelId: review.id, targetBotWorkflow })]);
  const rep = await interaction.client.users.fetch(representative).catch(() => null);
  const dmSent = await rep?.send({
    embeds: [makeEmbed("📨 Invitación a colaborar con " + interaction.guild.name,
      "El servidor **" + interaction.guild.name + "** ha enviado una propuesta de alianza con **" + serverName + "**.\n\n**Propuesta:**\n" + description +
      (targetBotWorkflow ? "\n\nLa solicitud también está pendiente de revisión por el equipo de tu servidor." : "\n\nConfirma si aceptas esta colaboración. El equipo del servidor de origen también debe aprobarla."),
      config.embed_config || DEFAULT_EMBED)],
    components: targetBotWorkflow ? [] : representativeComponents(row.id)
  }).then(() => true).catch(() => false) || false;
  await interaction.editReply(replyEmbed("✅ Solicitud enviada", "Tu propuesta se ha enviado al equipo para su revisión. " + (dmSent ? "El representante también ha recibido una solicitud de confirmación por mensaje privado." : "No se pudo enviar el mensaje privado al representante; el equipo deberá verificar la autorización manualmente.")));
}
async function activateAlliance(interaction, application, config) {
  const channel = await interaction.guild.channels.fetch("1569126830512939028").catch(() => null);
  if (channel?.isTextBased() && !channel.isDMBased()) {
    await channel.send({ embeds: [makeEmbed("🤝 Nueva alianza: " + application.server_name,
      "**Comunidad:** " + application.server_name + "\n**Invitación:** " + application.invite_url +
      "\n\n" + application.description, config.embed_config || DEFAULT_EMBED)] });
  }
  let targetChannel = null;
  if (application.target_bot_installed && application.target_guild_id) {
    const targetGuild = await interaction.client.guilds.fetch(application.target_guild_id).catch(() => null);
    const targetConfig = targetGuild ? await getConfig(targetGuild.id) : null;
    targetChannel = targetConfig?.announcement_channel_id
      ? await targetGuild.channels.fetch(targetConfig.announcement_channel_id).catch(() => null) : null;
    if (targetChannel?.isTextBased() && !targetChannel.isDMBased()) {
      await targetChannel.send({ embeds: [makeEmbed("🤝 Nueva alianza: " + interaction.guild.name,
        "**Comunidad aliada:** " + interaction.guild.name + "\n**Invitación:** " + application.invite_url +
        "\n\n" + application.description, targetConfig.embed_config || DEFAULT_EMBED)] }).catch(error => {
          console.error("[ALIANZAS] No se pudo publicar el anuncio en el servidor destino:", error);
          targetChannel = null;
        });
    }
  }
  await pool.query("INSERT INTO alliances_events(application_id,actor_id,event_type,details) VALUES($1,$2,'activated',$3::jsonb)",
    [application.id, interaction.user.id, JSON.stringify({ announcementChannelId: channel?.id || null, targetAnnouncementChannelId: targetChannel?.id || null })]);
  const applicant = await interaction.client.users.fetch(application.requester_id).catch(() => null);
  await applicant?.send({ embeds: [makeEmbed("✅ Alianza activada", "La propuesta con **" + application.server_name + "** ha sido aceptada por ambas partes en **" + interaction.guild.name + "**.", config.embed_config || DEFAULT_EMBED)] }).catch(() => {});
}
async function approve(interaction, id, manualVerification = false) {
  await interaction.deferReply({ ephemeral: true });
  const config = await getConfig(interaction.guildId);
  if (!await canManage(interaction, config)) {
    await interaction.editReply(replyEmbed("🔒 Acceso restringido", "No tienes permisos para aprobar solicitudes.", "#e05252"));
    return;
  }
  if (manualVerification) await pool.query("UPDATE alliances_applications SET representative_accepted=TRUE WHERE id=$1 AND guild_id=$2 AND status='pending'", [id, interaction.guildId]);
  const application = (await pool.query(
    "UPDATE alliances_applications SET staff_approved=TRUE,reviewed_by=$3,updated_at=NOW() WHERE id=$1 AND guild_id=$2 AND status='pending' RETURNING *",
    [id, interaction.guildId, interaction.user.id]
  )).rows[0];
  if (!application) {
    await interaction.editReply(replyEmbed("⚠️ Solicitud no disponible", "Esta solicitud ya se ha gestionado o no existe.", "#e0a12b"));
    return;
  }
  const otherSideApproved = application.target_bot_installed
    ? application.target_staff_approved
    : application.representative_accepted;
  if (!otherSideApproved) {
    await pool.query("INSERT INTO alliances_events(application_id,actor_id,event_type) VALUES($1,$2,'staff_approved')", [application.id, interaction.user.id]);
    await interaction.editReply(replyEmbed("⏳ Aprobación del equipo registrada", application.target_bot_installed
      ? "El equipo de este servidor ha aprobado la propuesta. La alianza se activará cuando el servidor de destino la apruebe."
      : "El equipo ha aprobado la propuesta. La alianza se activará cuando el representante confirme su aceptación."));
    return;
  }
  const activated = (await pool.query("UPDATE alliances_applications SET status='active',updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING *", [application.id])).rows[0];
  if (!activated) {
    await interaction.editReply(replyEmbed("ℹ️ Alianza ya gestionada", "La solicitud ya ha sido activada por otra aprobación. No se ha duplicado el anuncio.", "#e0a12b"));
    return;
  }
  await activateAlliance(interaction, activated, config);
  await interaction.editReply(replyEmbed("✅ Alianza aprobada", "La alianza con **" + application.server_name + "** se ha activado."));
}
async function targetDecision(interaction, id, accepted) {
  await interaction.deferReply({ ephemeral: true });
  const application = (await pool.query(
    "SELECT * FROM alliances_applications WHERE id=$1 AND target_guild_id=$2 AND target_bot_installed=TRUE AND status='pending'",
    [id, interaction.guildId]
  )).rows[0];
  if (!application) {
    await interaction.editReply(replyEmbed("⚠️ Solicitud no disponible", "Esta solicitud no existe o ya se ha gestionado.", "#e0a12b"));
    return;
  }
  const config = await getConfig(interaction.guildId);
  if (!await canManage(interaction, config)) {
    await interaction.editReply(replyEmbed("🔒 Acceso restringido", "No tienes permisos para gestionar solicitudes de alianzas en este servidor.", "#e05252"));
    return;
  }
  if (!accepted) {
    await pool.query("UPDATE alliances_applications SET status='rejected',reviewed_by=$2,updated_at=NOW() WHERE id=$1 AND status='pending'", [id, interaction.user.id]);
    await pool.query("INSERT INTO alliances_events(application_id,actor_id,event_type) VALUES($1,$2,'target_rejected')", [id, interaction.user.id]);
    await interaction.editReply(replyEmbed("❌ Solicitud rechazada", "Has rechazado la propuesta de alianza."));
    const applicant = await interaction.client.users.fetch(application.requester_id).catch(() => null);
    await applicant?.send({ embeds: [makeEmbed("❌ Alianza rechazada", "El equipo de **" + interaction.guild.name + "** ha rechazado la propuesta.")] }).catch(() => {});
    return;
  }
  await pool.query("UPDATE alliances_applications SET target_staff_approved=TRUE,updated_at=NOW() WHERE id=$1 AND status='pending'", [id]);
  await pool.query("INSERT INTO alliances_events(application_id,actor_id,event_type) VALUES($1,$2,'target_approved')", [id, interaction.user.id]);
  if (application.staff_approved) {
    const sourceConfig = await getConfig(application.guild_id);
    const sourceGuild = await interaction.client.guilds.fetch(application.guild_id).catch(() => null);
    if (sourceGuild) {
      const activated = (await pool.query("UPDATE alliances_applications SET status='active',updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING *", [id])).rows[0];
      if (activated) await activateAlliance({ guild: sourceGuild, client: interaction.client, user: interaction.user }, activated, sourceConfig || {});
    }
    await interaction.editReply(replyEmbed("✅ Alianza aprobada", "El equipo de ambos servidores ha aprobado la colaboración. La alianza está activa."));
    return;
  }
  await interaction.editReply(replyEmbed("⏳ Aprobación registrada", "El equipo de este servidor ha aceptado. La alianza se activará cuando el servidor solicitante la apruebe."));
}
async function representativeDecision(interaction, id, accepted) {
  const application = (await pool.query(
    "SELECT * FROM alliances_applications WHERE id=$1 AND status='pending' AND representative_user_id=$2",
    [id, interaction.user.id]
  )).rows[0];
  if (!application) {
    await interaction.reply({ embeds: [makeEmbed("⚠️ Solicitud no disponible", "Esta invitación ya se ha gestionado o no corresponde a tu cuenta.")] });
    return;
  }
  if (!accepted) {
    await pool.query("UPDATE alliances_applications SET status='rejected',updated_at=NOW() WHERE id=$1 AND status='pending'", [id]);
    await pool.query("INSERT INTO alliances_events(application_id,actor_id,event_type) VALUES($1,$2,'representative_rejected')", [id, interaction.user.id]);
    await interaction.reply({ embeds: [makeEmbed("❌ Alianza rechazada", "Has rechazado la invitación de colaboración.")] });
    const applicant = await interaction.client.users.fetch(application.requester_id).catch(() => null);
    await applicant?.send({ embeds: [makeEmbed("❌ Invitación rechazada", "El representante de **" + application.server_name + "** ha rechazado la propuesta de alianza.")] }).catch(() => {});
    return;
  }
  const updated = (await pool.query(
    "UPDATE alliances_applications SET representative_accepted=TRUE,updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING *",
    [id]
  )).rows[0];
  await pool.query("INSERT INTO alliances_events(application_id,actor_id,event_type) VALUES($1,$2,'representative_accepted')", [id, interaction.user.id]);
  if (updated?.staff_approved) {
    const config = await getConfig(updated.guild_id);
    const guild = await interaction.client.guilds.fetch(updated.guild_id).catch(() => null);
    if (guild) {
      const activated = (await pool.query("UPDATE alliances_applications SET status='active',updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING *", [id])).rows[0];
      if (activated) await activateAlliance({ guild, client: interaction.client, user: interaction.user }, activated, config || {});
    }
    await interaction.reply({ embeds: [makeEmbed("✅ Alianza aceptada", "Has aceptado la propuesta. La alianza queda activada porque el equipo del otro servidor ya la había aprobado.")] });
  } else {
    await interaction.reply({ embeds: [makeEmbed("✅ Aceptación registrada", "Has aceptado la propuesta. La alianza se activará cuando el equipo del servidor de origen la apruebe.")] });
  }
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
function allianceDate(value) {
  if (!value) return "—";
  const timestamp = Math.floor(new Date(value).getTime() / 1000);
  return Number.isFinite(timestamp) ? "<t:" + timestamp + ":d>" : "—";
}
function allianceStatusLabel(status) {
  return ({ pending: "Pendiente", active: "Activa", rejected: "Rechazada", ended: "Finalizada" })[status] || status;
}
async function showRequestInfoModal(interaction, id) {
  const config = await getConfig(interaction.guildId);
  if (!await canManage(interaction, config)) {
    await interaction.reply(replyEmbed("🔒 Acceso restringido", "No tienes permiso para solicitar información adicional.", "#e05252"));
    return;
  }
  const application = (await pool.query(
    "SELECT id FROM alliances_applications WHERE id=$1 AND guild_id=$2 AND status='pending'",
    [id, interaction.guildId]
  )).rows[0];
  if (!application) {
    await interaction.reply(replyEmbed("⚠️ Solicitud no disponible", "La solicitud ya se ha gestionado o no existe.", "#e0a12b"));
    return;
  }
  const modal = new ModalBuilder().setCustomId("nexus_alliance_request_info_modal:" + id).setTitle("Solicitar información");
  modal.addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId("question").setLabel("¿Qué información necesitas?").setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true)
  ));
  await interaction.showModal(modal);
}
async function submitRequestInfo(interaction, id) {
  await interaction.deferReply({ ephemeral: true });
  const config = await getConfig(interaction.guildId);
  if (!await canManage(interaction, config)) {
    await interaction.editReply(replyEmbed("🔒 Acceso restringido", "No tienes permiso para solicitar información adicional.", "#e05252"));
    return;
  }
  const application = (await pool.query(
    "SELECT * FROM alliances_applications WHERE id=$1 AND guild_id=$2 AND status='pending'",
    [id, interaction.guildId]
  )).rows[0];
  if (!application) {
    await interaction.editReply(replyEmbed("⚠️ Solicitud no disponible", "La solicitud ya se ha gestionado o no existe.", "#e0a12b"));
    return;
  }
  const question = interaction.fields.getTextInputValue("question").trim();
  if (!question) {
    await interaction.editReply(replyEmbed("❌ Mensaje vacío", "Escribe qué información necesita el equipo.", "#e05252"));
    return;
  }
  await pool.query(
    "INSERT INTO alliances_events(application_id,actor_id,event_type,details) VALUES($1,$2,'information_requested',$3::jsonb)",
    [id, interaction.user.id, JSON.stringify({ question })]
  );
  const representative = await interaction.client.users.fetch(application.representative_user_id).catch(() => null);
  const sent = await representative?.send({
    embeds: [makeEmbed("📩 Información adicional solicitada · Alianza #" + id,
      "**Servidor:** " + interaction.guild.name + "\n**Solicitud del equipo:**\n" + question + "\n\nCuando tengas la información, pulsa el botón para responder.",
      config?.embed_config || DEFAULT_EMBED)],
    components: representativeReplyComponents(id)
  }).then(() => true).catch(() => false) || false;
  await interaction.editReply(replyEmbed(sent ? "📨 Solicitud enviada" : "⚠️ No se pudo enviar el mensaje privado",
    sent ? "El representante ha recibido la petición de información por mensaje privado." : "No se pudo contactar con el representante. Comprueba que permite mensajes privados; la petición ha quedado registrada."));
}
async function showRepresentativeReplyModal(interaction, id) {
  const application = (await pool.query(
    "SELECT id FROM alliances_applications WHERE id=$1 AND representative_user_id=$2 AND status='pending'",
    [id, interaction.user.id]
  )).rows[0];
  if (!application) {
    await interaction.reply({ embeds: [makeEmbed("⚠️ Solicitud no disponible", "Esta petición ya no está pendiente o no corresponde a tu cuenta.")] });
    return;
  }
  const modal = new ModalBuilder().setCustomId("nexus_alliance_rep_reply_modal:" + id).setTitle("Responder al equipo");
  modal.addComponents(new ActionRowBuilder().addComponents(
    new TextInputBuilder().setCustomId("response").setLabel("Información solicitada").setStyle(TextInputStyle.Paragraph).setMaxLength(1000).setRequired(true)
  ));
  await interaction.showModal(modal);
}
async function submitRepresentativeReply(interaction, id) {
  await interaction.deferReply({ ephemeral: true });
  const application = (await pool.query(
    "SELECT * FROM alliances_applications WHERE id=$1 AND representative_user_id=$2 AND status='pending'",
    [id, interaction.user.id]
  )).rows[0];
  if (!application) {
    await interaction.editReply({ embeds: [makeEmbed("⚠️ Solicitud no disponible", "Esta petición ya no está pendiente o no corresponde a tu cuenta.")] });
    return;
  }
  const response = interaction.fields.getTextInputValue("response").trim();
  if (!response) {
    await interaction.editReply({ embeds: [makeEmbed("❌ Respuesta vacía", "Escribe la información solicitada antes de enviar.")] });
    return;
  }
  await pool.query(
    "INSERT INTO alliances_events(application_id,actor_id,event_type,details) VALUES($1,$2,'representative_response',$3::jsonb)",
    [id, interaction.user.id, JSON.stringify({ response })]
  );
  const submitted = (await pool.query(
    "SELECT details FROM alliances_events WHERE application_id=$1 AND event_type='submitted' ORDER BY created_at ASC LIMIT 1",
    [id]
  )).rows[0];
  const reviewChannelId = submitted?.details?.reviewChannelId || null;
  const guild = await interaction.client.guilds.fetch(application.guild_id).catch(() => null);
  const review = guild && reviewChannelId ? await guild.channels.fetch(reviewChannelId).catch(() => null) : null;
  const posted = !!(review?.isTextBased() && !review.isDMBased());
  if (posted) {
    await review.send({
      embeds: [makeEmbed("📨 Respuesta del representante · Alianza #" + id,
        "**Representante:** <@" + interaction.user.id + ">\n**Información aportada:**\n" + response)],
      allowedMentions: { parse: [] }
    }).catch(error => console.error("[ALIANZAS] No se pudo publicar la respuesta del representante:", error));
  }
  const applicant = await interaction.client.users.fetch(application.requester_id).catch(() => null);
  await applicant?.send({ embeds: [makeEmbed("📨 El representante ha respondido", "El representante de **" + application.server_name + "** ha enviado la información solicitada. El equipo puede revisarla en el canal privado de Alianzas.")] }).catch(() => {});
  await interaction.editReply({ embeds: [makeEmbed("✅ Respuesta enviada", posted ? "Tu respuesta se ha enviado al equipo del servidor." : "Tu respuesta se ha guardado, pero no se pudo localizar el canal privado del equipo.")] });
}
async function handleAlliancesManagementCommand(interaction) {
  await interaction.deferReply({ ephemeral: true });
  const config = await getConfig(interaction.guildId);
  if (!await canManage(interaction, config)) {
    await interaction.editReply(replyEmbed("🔒 Acceso restringido", "Solo el propietario, administradores o el equipo autorizado pueden gestionar las alianzas.", "#e05252"));
    return;
  }
  const subcommand = interaction.options.getSubcommand();
  if (subcommand === "activas") {
    const rows = (await pool.query(
      "SELECT id,server_name,representative_user_id,created_at,target_guild_id FROM alliances_applications WHERE guild_id=$1 AND status='active' ORDER BY updated_at DESC LIMIT 20",
      [interaction.guildId]
    )).rows;
    const embed = makeEmbed("🤝 Alianzas activas", rows.length
      ? rows.map(row => "**#" + row.id + " · " + String(row.server_name).slice(0,100) + "**\nRepresentante: <@" + row.representative_user_id + "> · Desde: " + allianceDate(row.created_at)).join("\n\n")
      : "Este servidor todavía no tiene alianzas activas.", config?.embed_config || DEFAULT_EMBED);
    embed.setFooter({ text: "NEXUS BOT · ALIANZAS · Máximo 20 registros" });
    await interaction.editReply({ embeds: [embed] });
    return;
  }
  if (subcommand === "historial") {
    const limit = interaction.options.getInteger("limite") || 10;
    const rows = (await pool.query(
      "SELECT id,server_name,status,created_at,updated_at,end_reason FROM alliances_applications WHERE guild_id=$1 ORDER BY updated_at DESC LIMIT $2",
      [interaction.guildId, limit]
    )).rows;
    const embed = makeEmbed("📚 Historial de alianzas", rows.length
      ? rows.map(row => "**#" + row.id + " · " + String(row.server_name).slice(0,90) + "** — " + allianceStatusLabel(row.status) +
        "\nFecha: " + allianceDate(row.updated_at || row.created_at) +
        (row.end_reason ? "\nMotivo de finalización: " + String(row.end_reason).slice(0,300) : "")).join("\n\n")
      : "Todavía no hay solicitudes ni alianzas registradas.", config?.embed_config || DEFAULT_EMBED);
    embed.setFooter({ text: "NEXUS BOT · ALIANZAS · " + rows.length + " registro(s)" });
    await interaction.editReply({ embeds: [embed] });
    return;
  }
  if (subcommand === "estadisticas") {
    const result = (await pool.query(
      "SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE status='pending')::int AS pending, COUNT(*) FILTER (WHERE status='active')::int AS active, COUNT(*) FILTER (WHERE status='rejected')::int AS rejected, COUNT(*) FILTER (WHERE status='ended')::int AS ended FROM alliances_applications WHERE guild_id=$1",
      [interaction.guildId]
    )).rows[0];
    const embed = makeEmbed("📊 Estadísticas de Alianzas", "Resumen de la actividad de este servidor.", config?.embed_config || DEFAULT_EMBED)
      .addFields(
        { name: "Solicitudes totales", value: String(result.total), inline: true },
        { name: "Pendientes", value: String(result.pending), inline: true },
        { name: "Activas", value: String(result.active), inline: true },
        { name: "Rechazadas", value: String(result.rejected), inline: true },
        { name: "Finalizadas", value: String(result.ended), inline: true }
      );
    await interaction.editReply({ embeds: [embed] });
    return;
  }
  if (subcommand === "finalizar") {
    const id = interaction.options.getString("id", true).trim();
    const reason = interaction.options.getString("motivo", true).trim();
    if (!/^\d{1,20}$/.test(id) || !reason) {
      await interaction.editReply(replyEmbed("❌ Datos no válidos", "Indica un ID de alianza válido y el motivo de la finalización.", "#e05252"));
      return;
    }
    const application = (await pool.query(
      "UPDATE alliances_applications SET status='ended',end_reason=$3,ended_at=NOW(),reviewed_by=$4,updated_at=NOW() WHERE id=$1 AND guild_id=$2 AND status='active' RETURNING *",
      [id, interaction.guildId, reason, interaction.user.id]
    )).rows[0];
    if (!application) {
      await interaction.editReply(replyEmbed("⚠️ Alianza no encontrada", "No existe una alianza activa con ese ID en este servidor.", "#e0a12b"));
      return;
    }
    await pool.query(
      "INSERT INTO alliances_events(application_id,actor_id,event_type,details) VALUES($1,$2,'ended',$3::jsonb)",
      [application.id, interaction.user.id, JSON.stringify({ reason })]
    );
    const embed = makeEmbed("⛔ Alianza finalizada: " + application.server_name,
      "**Motivo:** " + reason + "\n**Gestionado por:** <@" + interaction.user.id + ">",
      config?.embed_config || DEFAULT_EMBED);
    const announcement = config?.announcement_channel_id
      ? await interaction.guild.channels.fetch(config.announcement_channel_id).catch(() => null) : null;
    if (announcement?.isTextBased() && !announcement.isDMBased()) {
      await announcement.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(error => console.error("[ALIANZAS] No se pudo publicar el cierre:", error));
    }
    const applicant = await interaction.client.users.fetch(application.requester_id).catch(() => null);
    const representative = await interaction.client.users.fetch(application.representative_user_id).catch(() => null);
    const notice = { embeds: [makeEmbed("⛔ Alianza finalizada", "La alianza con **" + interaction.guild.name + "** ha finalizado.\n**Motivo:** " + reason, config?.embed_config || DEFAULT_EMBED)] };
    await applicant?.send(notice).catch(() => {});
    if (representative && representative.id !== applicant?.id) await representative.send(notice).catch(() => {});
    if (application.target_bot_installed && application.target_guild_id) {
      const targetGuild = await interaction.client.guilds.fetch(application.target_guild_id).catch(() => null);
      const targetConfig = targetGuild ? await getConfig(targetGuild.id) : null;
      const targetChannel = targetConfig?.announcement_channel_id
        ? await targetGuild.channels.fetch(targetConfig.announcement_channel_id).catch(() => null) : null;
      if (targetChannel?.isTextBased() && !targetChannel.isDMBased()) {
        await targetChannel.send({ embeds: [makeEmbed("⛔ Alianza finalizada", "La colaboración con **" + interaction.guild.name + "** ha finalizado.\n**Motivo:** " + reason, targetConfig.embed_config || DEFAULT_EMBED)], allowedMentions: { parse: [] } }).catch(error => console.error("[ALIANZAS] No se pudo notificar el cierre en el servidor aliado:", error));
      }
    }
    await interaction.editReply({ embeds: [makeEmbed("✅ Alianza finalizada", "La alianza **" + application.server_name + "** (ID #" + application.id + ") se ha finalizado.\n**Motivo:** " + reason, config?.embed_config || DEFAULT_EMBED)] });
  }
}
export async function handleAlliancesInteraction(interaction) {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === "alianzas") {
      await handleAlliancesManagementCommand(interaction);
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith("nexus_alliance_request_info:")) {
      const [, id] = interaction.customId.split(":");
      await showRequestInfoModal(interaction, id);
      return;
    }
    if (interaction.isModalSubmit() && interaction.customId.startsWith("nexus_alliance_request_info_modal:")) {
      const [, id] = interaction.customId.split(":");
      await submitRequestInfo(interaction, id);
      return;
    }
    if (interaction.isButton() && interaction.customId.startsWith("nexus_alliance_rep_reply:")) {
      const [, id] = interaction.customId.split(":");
      await showRepresentativeReplyModal(interaction, id);
      return;
    }
    if (interaction.isModalSubmit() && interaction.customId.startsWith("nexus_alliance_rep_reply_modal:")) {
      const [, id] = interaction.customId.split(":");
      await submitRepresentativeReply(interaction, id);
      return;
    }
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
    if (action === "nexus_alliance_manual_approve") await approve(interaction, id, true);
    else if (action === "nexus_alliance_approve") await approve(interaction, id);
    else if (action === "nexus_alliance_reject") await reject(interaction, id);
    else if (action === "nexus_alliance_rep_accept") await representativeDecision(interaction, id, true);
    else if (action === "nexus_alliance_rep_reject") await representativeDecision(interaction, id, false);
    else if (action === "nexus_alliance_target_approve") await targetDecision(interaction, id, true);
    else if (action === "nexus_alliance_target_reject") await targetDecision(interaction, id, false);
  } catch (error) {
    console.error("[ALIANZAS] Error procesando interacción:", error);
    const payload = replyEmbed("⚠️ No se pudo completar la acción", "Comprueba los permisos del bot y vuelve a intentarlo.", "#e05252");
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => {});
    else await interaction.reply(payload).catch(() => {});
  }
}
