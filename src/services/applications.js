import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, EmbedBuilder,
  ModalBuilder, PermissionFlagsBits, SlashCommandBuilder, StringSelectMenuBuilder,
  TextInputBuilder, TextInputStyle
} from "discord.js";
import { pool } from "../database/database.js";
import { getGuildSettings } from "../database/guilds.js";

const COLOR = 0x5865f2;
const ALERT = 0xed4245;
const configs = new Map();
let processingApplicationReminders = false;
const DEFAULT_QUESTIONS = [
  "¿Por qué quieres formar parte del equipo?",
  "¿Qué experiencia tienes relacionada con este puesto?",
  "¿Cuánto tiempo puedes dedicar al servidor?"
];

export const applicationsCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("postulaciones")
    .setDescription("Crea y gestiona candidaturas del servidor.")
    .addSubcommand(sub => sub.setName("crear").setDescription("Publica el panel para que los miembros puedan postularse."))
    .addSubcommand(sub => sub.setName("configurar").setDescription("Muestra dónde configurar el módulo."))
    .addSubcommand(sub => sub.setName("puestos").setDescription("Consulta los puestos disponibles."))
    .addSubcommand(sub => sub.setName("historial").setDescription("Consulta el historial de postulaciones.")
      .addStringOption(option => option.setName("estado").setDescription("Filtra por estado.")
        .addChoices({name:"Abiertas",value:"open"},{name:"En revisión",value:"claimed"},{name:"Entrevista",value:"interview"},{name:"Aceptadas",value:"accepted"},{name:"Rechazadas",value:"rejected"},{name:"Cerradas",value:"closed"})))
    .addSubcommand(sub => sub.setName("tomar").setDescription("Asigna una postulación a tu usuario.")
      .addStringOption(option => option.setName("id").setDescription("ID de la postulación.").setRequired(true)))
    .addSubcommand(sub => sub.setName("aceptar").setDescription("Acepta una postulación y asigna el rol del puesto.")
      .addStringOption(option => option.setName("id").setDescription("ID de la postulación.").setRequired(true)))
    .addSubcommand(sub => sub.setName("rechazar").setDescription("Rechaza una postulación.")
      .addStringOption(option => option.setName("id").setDescription("ID de la postulación.").setRequired(true))
      .addStringOption(option => option.setName("motivo").setDescription("Motivo del rechazo.").setRequired(true).setMaxLength(1000)))
    .addSubcommand(sub => sub.setName("entrevista").setDescription("Programa o registra una entrevista.")
      .addStringOption(option => option.setName("id").setDescription("ID de la postulación.").setRequired(true))
      .addStringOption(option => option.setName("fecha").setDescription("Fecha y hora ISO 8601, por ejemplo 2026-12-25T18:00:00+01:00.").setRequired(true).setMaxLength(40))
      .addStringOption(option => option.setName("nota").setDescription("Nota para la entrevista.").setMaxLength(1000)))
    .addSubcommand(sub => sub.setName("cerrar").setDescription("Cierra el canal privado de una postulación.")
      .addStringOption(option => option.setName("id").setDescription("ID de la postulación.").setRequired(true))
      .addStringOption(option => option.setName("motivo").setDescription("Motivo del cierre.").setMaxLength(1000)))
    .addSubcommand(sub => sub.setName("estadisticas").setDescription("Consulta las estadísticas de postulaciones."))
    .toJSON()
];

function makeEmbed(title, description, color = COLOR) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description)
    .setFooter({ text: "NEXUS BOT · Postulaciones" }).setTimestamp();
}

function statusLabel(status) {
  return ({open:"Abierta",claimed:"En revisión",interview:"Entrevista",accepted:"Aceptada",rejected:"Rechazada",closed:"Cerrada"})[status] || status;
}

function validId(value) {
  return typeof value === "string" && /^\d{17,20}$/.test(value);
}

function cleanPositions(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).map(position => ({
    id: String(position?.id || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 64),
    name: String(position?.name || "").trim().slice(0, 80),
    description: String(position?.description || "").trim().slice(0, 500),
    roleId: validId(position?.role_id) ? position.role_id : null,
    enabled: position?.enabled !== false,
    questions: (Array.isArray(position?.questions) ? position.questions : []).map(question => String(question).trim().slice(0, 200)).filter(Boolean).slice(0, 5)
  })).filter(position => position.id && position.name);
}

export function setApplicationsConfig(guildId, config, updatedAt) {
  if (!validId(guildId)) return false;
  const timestamp = new Date(updatedAt).getTime();
  if (!Number.isFinite(timestamp)) return false;
  const previous = configs.get(guildId);
  if (previous && previous.updatedAt >= timestamp) return false;
  const value = config && typeof config === "object" ? config : {};
  const premium = value.premium_options && typeof value.premium_options === "object" ? value.premium_options : {};
  configs.set(guildId, {
    updatedAt: timestamp,
    enabled: value.enabled === true,
    panelChannelId: validId(value.panel_channel_id) ? value.panel_channel_id : null,
    categoryId: validId(value.ticket_category_id) ? value.ticket_category_id : null,
    staffRoleIds: Array.isArray(value.staff_role_ids) ? value.staff_role_ids.filter(validId).slice(0, 100) : [],
    positions: cleanPositions(value.positions),
    automatedInterviews: premium.automated_interviews === true,
    reminderMinutes: Number.isInteger(premium.reminder_minutes) ? Math.min(1440, Math.max(5, premium.reminder_minutes)) : 30
  });
  return true;
}

async function hasPermanentPremium(guildId) {
  const settings = await getGuildSettings(guildId).catch(() => null);
  return settings?.premium_status === "premium_permanent";
}

function memberRoleIds(interaction) {
  const roles = interaction.member?.roles;
  if (Array.isArray(roles)) return roles;
  if (roles?.cache) return [...roles.cache.keys()];
  return [];
}

function canManage(interaction, config) {
  if (interaction.guild?.ownerId === interaction.user.id) return true;
  const permissions = interaction.memberPermissions;
  if (permissions?.has(PermissionFlagsBits.Administrator) || permissions?.has(PermissionFlagsBits.ManageGuild) || permissions?.has(PermissionFlagsBits.ManageMessages) || permissions?.has(PermissionFlagsBits.ManageRoles)) return true;
  const roles = memberRoleIds(interaction);
  return config.staffRoleIds.some(id => roles.includes(id));
}

function roleIsManageable(role, guild) {
  return Boolean(role && !role.managed && role.id !== guild.id &&
    guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles) &&
    role.position < guild.members.me.roles.highest.position);
}

async function addEvent(applicationId, actorId, eventType, details = {}) {
  await pool.query("INSERT INTO application_events(application_id,actor_id,event_type,details) VALUES($1,$2,$3,$4::jsonb)", [applicationId, actorId || null, eventType, JSON.stringify(details)]);
}

async function getApplication(guildId, id) {
  if (!/^\d{1,20}$/.test(id || "")) return null;
  const result = await pool.query("SELECT * FROM applications WHERE guild_id=$1 AND id=$2", [guildId,id]);
  return result.rows[0] || null;
}

function applicationActionRow(id) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("nexus_application_claim:" + id).setLabel("Tomar").setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId("nexus_application_accept:" + id).setLabel("Aceptar").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("nexus_application_reject:" + id).setLabel("Rechazar").setStyle(ButtonStyle.Danger),
    new ButtonBuilder().setCustomId("nexus_application_close:" + id).setLabel("Cerrar").setStyle(ButtonStyle.Secondary)
  );
}

async function buildApplicationEmbed(application, answers = null) {
  const embed = makeEmbed("📨 Postulación #" + application.id + " · " + application.position_name,
    "**Solicitante:** <@" + application.user_id + ">\n**Puesto:** " + application.position_name +
    "\n**Estado:** " + statusLabel(application.status) +
    (application.assigned_to ? "\n**Responsable:** <@" + application.assigned_to + ">" : ""));
  const values = answers || application.answers || [];
  for (const answer of values.slice(0, 5)) {
    embed.addFields({ name:String(answer.question || "Pregunta").slice(0, 256), value:String(answer.answer || "—").slice(0, 1024), inline:false });
  }
  if (application.decision_reason) embed.addFields({ name:"Decisión / nota", value:application.decision_reason.slice(0, 1024), inline:false });
  if (application.interview_at) embed.addFields({ name:"Entrevista", value:"<t:" + Math.floor(new Date(application.interview_at).getTime()/1000) + ":F>" + (application.interview_note ? "\n" + application.interview_note : ""), inline:false });
  return embed;
}

async function refreshApplicationMessage(guild, application) {
  if (!application.channel_id) return;
  const channel = await guild.channels.fetch(application.channel_id).catch(() => null);
  if (!channel?.isTextBased()) return;
  if (!application.application_message_id) return;
  const original = await channel.messages.fetch(application.application_message_id).catch(() => null);
  if (!original) return;
  await original.edit({ embeds:[await buildApplicationEmbed(application)], components: application.status === "accepted" || application.status === "rejected" || application.status === "closed" ? [] : [applicationActionRow(application.id)], allowedMentions:{ parse:[] } }).catch(() => {});
}

async function publishApplicationPanel(interaction, config, premium) {
  if (!config.enabled) return interaction.reply({ embeds:[makeEmbed("Módulo desactivado","Activa Postulaciones desde NEXUS CONTROL.",ALERT)],ephemeral:true });
  if (!config.panelChannelId) return interaction.reply({ embeds:[makeEmbed("Panel sin configurar","Selecciona un canal para publicar el panel de puestos.",ALERT)],ephemeral:true });
  const channel = await interaction.guild.channels.fetch(config.panelChannelId).catch(() => null);
  const botMember = interaction.guild.members.me;
  if (!channel?.isTextBased() || !botMember || !channel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages) || !channel.permissionsFor(botMember)?.has(PermissionFlagsBits.EmbedLinks)) {
    return interaction.reply({ embeds:[makeEmbed("Canal no disponible","El bot no puede publicar el panel en el canal configurado.",ALERT)],ephemeral:true });
  }
  const positions = config.positions.filter(position => position.enabled).slice(0,premium ? 100 : 6);
  if (!positions.length) return interaction.reply({ embeds:[makeEmbed("Sin puestos","Activa al menos un puesto desde NEXUS CONTROL.",ALERT)],ephemeral:true });
  const groups = [];
  for (let index=0; index<positions.length; index+=25) groups.push(positions.slice(index,index+25));
  for (const group of groups) {
    const description = group.map(position => "**" + position.name + "** — " + (position.description || "Postulación abierta")).join("\n").slice(0, 4000);
    const menu = new StringSelectMenuBuilder().setCustomId("nexus_application_select").setPlaceholder("Selecciona el puesto al que quieres postularte")
      .addOptions(group.map(position => ({ label:position.name.slice(0,100), description:(position.description || "Iniciar postulación").slice(0,100), value:position.id })));
    await channel.send({ embeds:[makeEmbed("📋 Postulaciones abiertas",description + "\n\nSelecciona un puesto para completar el formulario.")], components:[new ActionRowBuilder().addComponents(menu)], allowedMentions:{ parse:[] } });
  }
  return interaction.reply({ embeds:[makeEmbed("Panel publicado","Se ha publicado el panel de Postulaciones en <#" + channel.id + "> con **" + positions.length + "** puestos.")],ephemeral:true });
}

async function showApplicationModal(interaction, config, positionId) {
  if (!config.enabled) return interaction.reply({ embeds:[makeEmbed("Postulaciones desactivadas","Este módulo no está activo en el servidor.",ALERT)],ephemeral:true });
  const premium = await hasPermanentPremium(interaction.guildId);
  const position = config.positions.filter(item => item.enabled).slice(0,premium ? 100 : 6).find(item => item.id === positionId);
  if (!position) return interaction.reply({ embeds:[makeEmbed("Puesto no disponible","Este puesto ya no está disponible en tu plan actual.",ALERT)],ephemeral:true });
  const questions = (position.questions.length ? position.questions : DEFAULT_QUESTIONS).slice(0,premium ? 5 : 3);
  const modal = new ModalBuilder().setCustomId("nexus_application_form:" + position.id).setTitle(("Postulación · " + position.name).slice(0,45));
  modal.addComponents(...questions.map((question,index) => {
    const input = new TextInputBuilder().setCustomId("answer_" + index).setLabel(question.slice(0,45)).setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(5).setMaxLength(1000);
    return new ActionRowBuilder().addComponents(input);
  }));
  return interaction.showModal(modal);
}

async function submitApplication(interaction, config, positionId) {
  await interaction.deferReply({ ephemeral:true });
  if (!config.enabled) return interaction.editReply({ embeds:[makeEmbed("Postulaciones desactivadas","Este módulo no está activo.",ALERT)] });
  const premium = await hasPermanentPremium(interaction.guildId);
  const position = config.positions.filter(item => item.enabled).slice(0,premium ? 100 : 6).find(item => item.id === positionId);
  if (!position) return interaction.editReply({ embeds:[makeEmbed("Puesto no disponible","Este puesto ya no está disponible en tu plan actual.",ALERT)] });
  const questions = (position.questions.length ? position.questions : DEFAULT_QUESTIONS).slice(0,premium ? 5 : 3);
  const answers = questions.map((question,index) => ({ question, answer:interaction.fields.getTextInputValue("answer_" + index).trim() }));
  if (answers.some(answer => answer.answer.length < 5)) return interaction.editReply({ embeds:[makeEmbed("Formulario incompleto","Responde todas las preguntas con al menos 5 caracteres.",ALERT)] });
  const duplicate = await pool.query("SELECT id,channel_id FROM applications WHERE guild_id=$1 AND user_id=$2 AND position_id=$3 AND status IN ('open','claimed','interview')",[interaction.guildId,interaction.user.id,position.id]);
  if (duplicate.rowCount) return interaction.editReply({ embeds:[makeEmbed("Postulación existente","Ya tienes una postulación abierta para este puesto: <#" + duplicate.rows[0].channel_id + ">.",ALERT)] });
  const activeCount = await pool.query("SELECT COUNT(*)::int AS total FROM applications WHERE guild_id=$1 AND user_id=$2 AND status IN ('open','claimed','interview')",[interaction.guildId,interaction.user.id]);
  const activeLimit = premium ? 10 : 3;
  if (activeCount.rows[0]?.total >= activeLimit) return interaction.editReply({ embeds:[makeEmbed("Límite de postulaciones activas","Puedes tener hasta " + activeLimit + " postulaciones activas a la vez en este servidor.",ALERT)] });
  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member) return interaction.editReply({ embeds:[makeEmbed("Miembro no disponible","No se pudo verificar tu pertenencia al servidor.",ALERT)] });
  const overwrites = [
    { id:interaction.guild.roles.everyone.id, deny:[PermissionFlagsBits.ViewChannel] },
    { id:interaction.user.id, allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory,PermissionFlagsBits.AttachFiles] },
    { id:interaction.client.user.id, allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory,PermissionFlagsBits.ManageChannels,PermissionFlagsBits.EmbedLinks] },
    ...[...new Set([
      ...config.staffRoleIds,
      ...[...interaction.guild.roles.cache.values()]
        .filter(role => role.id !== interaction.guild.id && [
          PermissionFlagsBits.Administrator,
          PermissionFlagsBits.ManageGuild,
          PermissionFlagsBits.ManageMessages,
          PermissionFlagsBits.ManageRoles
        ].some(permission => role.permissions.has(permission)))
        .map(role => role.id)
    ])].map(id => ({ id, allow:[PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory] }))
  ];
  let channel;
  let applicationId = null;
  try {
    channel = await interaction.guild.channels.create({
      name:("postulacion-" + position.id + "-" + interaction.user.username).toLowerCase().replace(/[^a-z0-9-]/g,"-").slice(0,90),
      type:ChannelType.GuildText,
      parent:config.categoryId || undefined,
      permissionOverwrites:overwrites,
      topic:"NEXUS POSTULACIONES | position:" + position.id + " | user:" + interaction.user.id
    });
    const saved = await pool.query(
      "INSERT INTO applications(guild_id,user_id,position_id,position_name,assigned_role_id,channel_id,answers) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING *",
      [interaction.guildId,interaction.user.id,position.id,position.name,position.roleId,channel.id,JSON.stringify(answers)]
    );
    const application = saved.rows[0];
    applicationId = application.id;
    await addEvent(application.id,interaction.user.id,"created",{positionId:position.id});
    const posted = await channel.send({ embeds:[await buildApplicationEmbed(application,answers)],components:[applicationActionRow(application.id)],allowedMentions:{parse:[]} });
    await pool.query("UPDATE applications SET application_message_id=$2,updated_at=NOW() WHERE id=$1",[application.id,posted.id]);
    return interaction.editReply({ embeds:[makeEmbed("Postulación creada","Tu postulación para **" + position.name + "** está lista. Continúa en <#" + channel.id + ">\n**Referencia:** #" + application.id)] });
  } catch (error) {
    if (applicationId) await pool.query("DELETE FROM applications WHERE id=$1",[applicationId]).catch(() => {});
    if (channel) await channel.delete("No se pudo crear la postulación").catch(() => {});
    if (error?.code === "23505") return interaction.editReply({ embeds:[makeEmbed("Postulación existente","Ya tienes una postulación abierta para este puesto.",ALERT)] });
    throw error;
  }
}

async function takeApplication(interaction, application, config) {
  if (["accepted","rejected","closed"].includes(application.status)) return interaction.reply({ embeds:[makeEmbed("Caso cerrado","Esta postulación ya está cerrada.",ALERT)],ephemeral:true });
  if (application.assigned_to && application.assigned_to !== interaction.user.id) return interaction.reply({ embeds:[makeEmbed("Caso asignado","Otro miembro del equipo ya está gestionando esta postulación.",ALERT)],ephemeral:true });
  const updated = await pool.query("UPDATE applications SET status=CASE WHEN status='interview' THEN 'interview' ELSE 'claimed' END,assigned_to=$2,updated_at=NOW() WHERE id=$1 AND status IN ('open','claimed','interview') AND (assigned_to IS NULL OR assigned_to=$2) RETURNING *",[application.id,interaction.user.id]);
  if (!updated.rowCount) return interaction.reply({ embeds:[makeEmbed("Caso actualizado","Otro moderador ha cambiado esta postulación antes que tú.",ALERT)],ephemeral:true });
  await addEvent(application.id,interaction.user.id,"claimed",{});
  await refreshApplicationMessage(interaction.guild,updated.rows[0]);
  return interaction.reply({ embeds:[makeEmbed("Postulación asignada","Ahora eres responsable de la postulación **#" + application.id + "**.")],ephemeral:true });
}

async function acceptApplication(interaction, application) {
  if (["accepted","rejected","closed"].includes(application.status) || application.closed_at) return interaction.reply({ embeds:[makeEmbed("Caso cerrado","Esta postulación ya está cerrada.",ALERT)],ephemeral:true });
  const member = await interaction.guild.members.fetch(application.user_id).catch(() => null);
  if (!member) return interaction.reply({ embeds:[makeEmbed("Miembro no disponible","El solicitante ya no está en el servidor.",ALERT)],ephemeral:true });
  let role = null;
  let addedRole = false;
  if (application.assigned_role_id) {
    role = await interaction.guild.roles.fetch(application.assigned_role_id).catch(() => null);
    if (!roleIsManageable(role,interaction.guild)) return interaction.reply({ embeds:[makeEmbed("Rol no asignable","El rol configurado no existe o está por encima del rol de NEXUS BOT.",ALERT)],ephemeral:true });
    if (!member.roles.cache.has(role.id)) {
      await member.roles.add(role,"Postulación #" + application.id + " aceptada por " + interaction.user.tag);
      addedRole = true;
    }
  }
  let updated;
  try {
    updated = await pool.query("UPDATE applications SET status='accepted',assigned_to=COALESCE(assigned_to,$2),updated_at=NOW() WHERE id=$1 AND status IN ('open','claimed','interview') AND closed_at IS NULL RETURNING *",[application.id,interaction.user.id]);
    if (!updated.rowCount) {
      if (addedRole && role && member.roles.cache.has(role.id)) await member.roles.remove(role,"La postulación cambió de estado antes de aceptar.");
      return interaction.reply({ embeds:[makeEmbed("Caso actualizado","Otro moderador ha cambiado o cerrado esta postulación antes de aceptarla.",ALERT)],ephemeral:true });
    }
  } catch (error) {
    if (addedRole && role && member.roles.cache.has(role.id)) await member.roles.remove(role,"No se pudo registrar la aceptación de la postulación.").catch(() => {});
    throw error;
  }
  await addEvent(application.id,interaction.user.id,"accepted",{roleId:application.assigned_role_id});
  const channel = await interaction.guild.channels.fetch(application.channel_id).catch(() => null);
  if (channel?.isTextBased()) await channel.send({ embeds:[makeEmbed("✅ Postulación aceptada","La postulación **#" + application.id + "** ha sido aceptada. ¡Enhorabuena!")],allowedMentions:{parse:[]} }).catch(() => {});
  await refreshApplicationMessage(interaction.guild,updated.rows[0]);
  return interaction.reply({ embeds:[makeEmbed("Postulación aceptada","Se ha actualizado el estado de **#" + application.id + "**" + (application.assigned_role_id ? " y asignado el rol configurado." : ".") )],ephemeral:true });
}

async function rejectApplication(interaction, application, reason) {
  if (["accepted","rejected","closed"].includes(application.status)) return interaction.reply({ embeds:[makeEmbed("Caso cerrado","Esta postulación ya está cerrada.",ALERT)],ephemeral:true });
  const updated = await pool.query("UPDATE applications SET status='rejected',decision_reason=$2,assigned_to=COALESCE(assigned_to,$3),updated_at=NOW() WHERE id=$1 AND status IN ('open','claimed','interview') AND closed_at IS NULL RETURNING *",[application.id,reason,interaction.user.id]);
  if (!updated.rowCount) return interaction.reply({ embeds:[makeEmbed("Caso actualizado","Otro moderador ha cambiado o cerrado esta postulación antes de rechazarla.",ALERT)],ephemeral:true });
  await addEvent(application.id,interaction.user.id,"rejected",{reason});
  const channel = await interaction.guild.channels.fetch(application.channel_id).catch(() => null);
  if (channel?.isTextBased()) await channel.send({ embeds:[makeEmbed("Postulación rechazada","La postulación **#" + application.id + "** ha sido rechazada.\n**Motivo:** " + reason,ALERT)],allowedMentions:{parse:[]} }).catch(() => {});
  await refreshApplicationMessage(interaction.guild,updated.rows[0]);
  return interaction.reply({ embeds:[makeEmbed("Postulación rechazada","Se ha actualizado el estado de **#" + application.id + "**.")],ephemeral:true });
}

async function closeApplication(interaction, application, reason = "") {
  if (application.closed_at || application.status === "closed") return interaction.reply({ embeds:[makeEmbed("Canal ya cerrado","Esta postulación ya está cerrada.",ALERT)],ephemeral:true });
  const updated = await pool.query("UPDATE applications SET status=CASE WHEN status IN ('accepted','rejected') THEN status ELSE 'closed' END,decision_reason=COALESCE($2,decision_reason),closed_at=NOW(),updated_at=NOW() WHERE id=$1 AND closed_at IS NULL AND status<>'closed' RETURNING *",[application.id,reason || null]);
  if (!updated.rowCount) return interaction.reply({ embeds:[makeEmbed("Canal ya cerrado","Otro moderador ya ha cerrado esta postulación.",ALERT)],ephemeral:true });
  await addEvent(application.id,interaction.user.id,"closed",{reason});
  const channel = await interaction.guild.channels.fetch(application.channel_id).catch(() => null);
  if (channel?.isTextBased()) {
    await channel.permissionOverwrites.edit(application.user_id,{ SendMessages:false }).catch(() => {});
    await channel.send({ embeds:[makeEmbed("🔒 Postulación cerrada","El canal de la postulación **#" + application.id + "** se ha cerrado." + (reason ? "\n**Motivo:** " + reason : ""))],allowedMentions:{parse:[]} }).catch(() => {});
  }
  await refreshApplicationMessage(interaction.guild,updated.rows[0]);
  return interaction.reply({ embeds:[makeEmbed("Postulación cerrada","Se ha cerrado la postulación **#" + application.id + "**.")],ephemeral:true });
}

async function scheduleInterview(interaction, application, dateValue, note, config, premium) {
  if (["accepted","rejected","closed"].includes(application.status) || application.closed_at) return interaction.reply({ embeds:[makeEmbed("Caso cerrado","No se puede programar una entrevista para una postulación cerrada.",ALERT)],ephemeral:true });
  const interviewAt = new Date(dateValue);
  if (!Number.isFinite(interviewAt.getTime()) || interviewAt.getTime() <= Date.now()) return interaction.reply({ embeds:[makeEmbed("Fecha no válida","Indica una fecha futura en formato ISO 8601.",ALERT)],ephemeral:true });
  const reminderAt = premium && config.automatedInterviews ? new Date(interviewAt.getTime() - config.reminderMinutes * 60_000) : null;
  const updated = await pool.query("UPDATE applications SET status='interview',interview_at=$2,interview_note=$3,interview_reminder_at=$4,interview_reminder_sent=FALSE,assigned_to=COALESCE(assigned_to,$5),updated_at=NOW() WHERE id=$1 AND status IN ('open','claimed','interview') AND closed_at IS NULL RETURNING *",[application.id,interviewAt,note || null,reminderAt,interaction.user.id]);
  if (!updated.rowCount) return interaction.reply({ embeds:[makeEmbed("Caso actualizado","Otro moderador ha cambiado o cerrado esta postulación antes de programar la entrevista.",ALERT)],ephemeral:true });
  await addEvent(application.id,interaction.user.id,"interview",{interviewAt:interviewAt.toISOString(),automated:Boolean(reminderAt)});
  const channel = await interaction.guild.channels.fetch(application.channel_id).catch(() => null);
  if (channel?.isTextBased()) await channel.send({ embeds:[makeEmbed("📅 Entrevista programada","**Fecha:** <t:" + Math.floor(interviewAt.getTime()/1000) + ":F>" + (note ? "\n**Nota:** " + note : "") + (reminderAt ? "\nSe enviará un recordatorio automático al equipo." : "\nLa entrevista queda registrada manualmente."))],allowedMentions:{parse:[]} }).catch(() => {});
  await refreshApplicationMessage(interaction.guild,updated.rows[0]);
  return interaction.reply({ embeds:[makeEmbed("Entrevista registrada","La entrevista de **#" + application.id + "** se ha guardado.")],ephemeral:true });
}

async function staffCommand(interaction, config, premium, subcommand) {
  if (!canManage(interaction,config)) return interaction.reply({ embeds:[makeEmbed("Acceso restringido","Necesitas permisos de moderación o un rol revisor configurado.",ALERT)],ephemeral:true });
  if (subcommand === "crear") return publishApplicationPanel(interaction,config,premium);
  if (subcommand === "configurar") return interaction.reply({ embeds:[makeEmbed("Configuración de Postulaciones","Configura puestos, preguntas, roles y canales desde NEXUS CONTROL.")],ephemeral:true });
  if (subcommand === "puestos") {
    const positions = config.positions.filter(position => position.enabled).slice(0,premium ? 100 : 6);
    return interaction.reply({ embeds:[makeEmbed("📋 Puestos disponibles",positions.map(position => "**"+position.name+"**"+(position.roleId?" · rol asignado":"") +"\n"+(position.description||"—")).join("\n\n") || "No hay puestos activos.")],ephemeral:true });
  }
  if (subcommand === "historial") {
    const status = interaction.options.getString("estado");
    const limit = premium ? 100 : 15;
    const result = await pool.query("SELECT id,user_id,position_name,status,created_at FROM applications WHERE guild_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY created_at DESC LIMIT $3",[interaction.guildId,status,limit]);
    const description = result.rows.map(row => "**#"+row.id+"** · "+row.position_name+" · "+statusLabel(row.status)+" · <@"+row.user_id+"> · <t:"+Math.floor(new Date(row.created_at).getTime()/1000)+":R>").join("\n") || "No hay postulaciones para ese filtro.";
    return interaction.reply({ embeds:[makeEmbed("📚 Historial de postulaciones",description)],ephemeral:true,allowedMentions:{parse:[]} });
  }
  if (subcommand === "estadisticas") {
    const result = await pool.query("SELECT status,COUNT(*)::int AS total FROM applications WHERE guild_id=$1 GROUP BY status",[interaction.guildId]);
    const description = result.rows.map(row => "**"+statusLabel(row.status)+"**: "+row.total).join("\n") || "Todavía no hay postulaciones.";
    let extra = "";
    if (premium) {
      const byPosition = await pool.query("SELECT position_name,COUNT(*)::int AS total FROM applications WHERE guild_id=$1 GROUP BY position_name ORDER BY total DESC LIMIT 20",[interaction.guildId]);
      extra = "\n\n**Por puesto**\n" + byPosition.rows.map(row => row.position_name+": "+row.total).join("\n");
    }
    return interaction.reply({ embeds:[makeEmbed("📊 Estadísticas de postulaciones",description+extra)],ephemeral:true });
  }
  const id = interaction.options.getString("id",true).trim();
  const application = await getApplication(interaction.guildId,id);
  if (!application) return interaction.reply({ embeds:[makeEmbed("Postulación no encontrada","No existe una postulación con ese ID en este servidor.",ALERT)],ephemeral:true });
  if (subcommand === "tomar") return takeApplication(interaction,application,config);
  if (subcommand === "aceptar") return acceptApplication(interaction,application);
  if (subcommand === "rechazar") {
    const reason = interaction.options.getString("motivo",true).trim();
    if (reason.length < 3) return interaction.reply({ embeds:[makeEmbed("Motivo demasiado corto","Añade un motivo de al menos 3 caracteres.",ALERT)],ephemeral:true });
    return rejectApplication(interaction,application,reason);
  }
  if (subcommand === "entrevista") return scheduleInterview(interaction,application,interaction.options.getString("fecha",true),interaction.options.getString("nota"),config,premium);
  if (subcommand === "cerrar") return closeApplication(interaction,application,interaction.options.getString("motivo") || "");
}

async function handlePanelSelection(interaction, config) {
  const positionId = interaction.values?.[0];
  return showApplicationModal(interaction,config,positionId);
}

async function handleApplicationStaffButton(interaction, config, premium) {
  if (!canManage(interaction,config)) return interaction.reply({ embeds:[makeEmbed("Acceso restringido","No tienes permisos para gestionar postulaciones.",ALERT)],ephemeral:true });
  const [prefix,id] = interaction.customId.split(":");
  const action = prefix.replace("nexus_application_","");
  const application = await getApplication(interaction.guildId,id);
  if (!application) return interaction.reply({ embeds:[makeEmbed("Postulación no encontrada","No existe ese caso.",ALERT)],ephemeral:true });
  if (action === "claim") return takeApplication(interaction,application,config);
  if (action === "accept") return acceptApplication(interaction,application);
  if (action === "close") return closeApplication(interaction,application);
  if (action === "reject") {
    const modal = new ModalBuilder().setCustomId("nexus_application_reject_form:" + id).setTitle("Motivo del rechazo");
    const input = new TextInputBuilder().setCustomId("reason").setLabel("Motivo del rechazo").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    return interaction.showModal(modal);
  }
}

async function handleApplicationRejectModal(interaction, config) {
  const id = interaction.customId.split(":")[1];
  const application = await getApplication(interaction.guildId,id);
  if (!application) return interaction.reply({ embeds:[makeEmbed("Postulación no encontrada","No existe ese caso.",ALERT)],ephemeral:true });
  if (!canManage(interaction,config)) return interaction.reply({ embeds:[makeEmbed("Acceso restringido","No tienes permisos para gestionar postulaciones.",ALERT)],ephemeral:true });
  const reason=interaction.fields.getTextInputValue("reason").trim();
  if (reason.length<3) return interaction.reply({ embeds:[makeEmbed("Motivo demasiado corto","Añade un motivo de al menos 3 caracteres.",ALERT)],ephemeral:true });
  return rejectApplication(interaction,application,reason);
}

export async function processApplicationInterviewReminders(client) {
  if (processingApplicationReminders) return 0;
  processingApplicationReminders = true;
  try {
    const due = await pool.query("SELECT * FROM applications WHERE status='interview' AND interview_reminder_sent=FALSE AND interview_reminder_at IS NOT NULL AND interview_reminder_at<=NOW() ORDER BY interview_reminder_at LIMIT 100");
    for (const application of due.rows) {
      const guild = client.guilds.cache.get(application.guild_id);
      if (!guild) {
        await pool.query("UPDATE applications SET interview_reminder_sent=TRUE,updated_at=NOW() WHERE id=$1 AND interview_reminder_sent=FALSE",[application.id]);
        console.warn("[POSTULACIONES] Se omitió el recordatorio #" + application.id + ": el bot ya no está en el servidor.");
        continue;
      }
      const channel = await guild.channels.fetch(application.channel_id).catch(() => null);
      if (!channel?.isTextBased()) {
        await pool.query("UPDATE applications SET interview_reminder_sent=TRUE,updated_at=NOW() WHERE id=$1 AND interview_reminder_sent=FALSE",[application.id]);
        console.warn("[POSTULACIONES] Se omitió el recordatorio #" + application.id + ": el canal privado ya no existe.");
        continue;
      }
      try {
        await channel.send({ embeds:[makeEmbed("⏰ Recordatorio de entrevista","La entrevista de la postulación **#" + application.id + "** está programada para <t:" + Math.floor(new Date(application.interview_at).getTime()/1000) + ":R>. Solicitante: <@" + application.user_id + ">")],allowedMentions:{users:[application.user_id]} });
        await pool.query("UPDATE applications SET interview_reminder_sent=TRUE,updated_at=NOW() WHERE id=$1 AND interview_reminder_sent=FALSE",[application.id]);
      } catch (error) {
        console.error("[POSTULACIONES] No se pudo enviar recordatorio; se reintentará:",error);
      }
    }
    return due.rowCount;
  } finally {
    processingApplicationReminders = false;
  }
}

export async function handleApplicationsInteraction(interaction) {
  const isCommand = interaction.isChatInputCommand() && interaction.commandName === "postulaciones";
  const isSelect = interaction.isStringSelectMenu() && interaction.customId === "nexus_application_select";
  const isButton = interaction.isButton() && interaction.customId.startsWith("nexus_application_");
  const isModal = interaction.isModalSubmit() && interaction.customId.startsWith("nexus_application_");
  if (!isCommand && !isSelect && !isButton && !isModal) return;
  if (!interaction.guildId) return interaction.reply({ embeds:[makeEmbed("Servidor requerido","Postulaciones solo funciona dentro de un servidor.",ALERT)],ephemeral:true });
  const config = configs.get(interaction.guildId) || { enabled:false,panelChannelId:null,categoryId:null,staffRoleIds:[],positions:[],automatedInterviews:false,reminderMinutes:30 };
  const premium = await hasPermanentPremium(interaction.guildId).catch(() => false);
  try {
    if (isCommand) return await staffCommand(interaction,config,premium,interaction.options.getSubcommand());
    if (isSelect) return await handlePanelSelection(interaction,config);
    if (isButton && interaction.customId.startsWith("nexus_application_apply:")) return await showApplicationModal(interaction,config,interaction.customId.split(":")[1]);
    if (isButton && interaction.customId.startsWith("nexus_application_")) return await handleApplicationStaffButton(interaction,config,premium);
    if (isModal && interaction.customId.startsWith("nexus_application_form:")) return await submitApplication(interaction,config,interaction.customId.split(":")[1]);
    if (isModal && interaction.customId.startsWith("nexus_application_reject_form:")) return await handleApplicationRejectModal(interaction,config);
  } catch (error) {
    console.error("[POSTULACIONES] Error procesando interacción:",error);
    const payload = { embeds:[makeEmbed("Error de Postulaciones","No se pudo completar la acción. Inténtalo de nuevo o avisa al equipo de administración.",ALERT)],ephemeral:true };
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => {});
    else await interaction.reply(payload).catch(() => {});
  }
}
