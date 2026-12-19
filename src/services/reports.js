import { EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { getGuildSettings } from "../database/guilds.js";

const COLOR = 0x5865f2;
const ALERT = 0xed4245;
const configs = new Map();
const FREE_CATEGORIES = ["acoso","spam","estafa","contenido inapropiado","otro"];

export const reportsCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("reportar")
    .setDescription("Envía un reporte privado al equipo de moderación.")
    .addSubcommand(sub => sub
      .setName("usuario")
      .setDescription("Reporta el comportamiento de un miembro.")
      .addUserOption(option => option.setName("miembro").setDescription("Miembro que quieres reportar.").setRequired(true))
      .addStringOption(option => option.setName("categoria").setDescription("Tipo de incidencia.").setRequired(true).setMaxLength(50))
      .addStringOption(option => option.setName("motivo").setDescription("Explica qué ha ocurrido.").setRequired(true).setMaxLength(1000))
      .addStringOption(option => option.setName("evidencia").setDescription("Enlace opcional a una prueba.").setMaxLength(2048)))
    .addSubcommand(sub => sub
      .setName("mensaje")
      .setDescription("Reporta un mensaje de este servidor.")
      .addStringOption(option => option.setName("enlace").setDescription("Enlace del mensaje de Discord.").setRequired(true).setMaxLength(2048))
      .addStringOption(option => option.setName("categoria").setDescription("Tipo de incidencia.").setRequired(true).setMaxLength(50))
      .addStringOption(option => option.setName("motivo").setDescription("Explica qué ocurre en el mensaje.").setRequired(true).setMaxLength(1000))
      .addStringOption(option => option.setName("evidencia").setDescription("Enlace opcional a una prueba adicional.").setMaxLength(2048)))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("reportes")
    .setDescription("Gestiona los reportes del servidor.")
    .addSubcommand(sub => sub.setName("listar").setDescription("Consulta la cola de reportes.")
      .addStringOption(option => option.setName("estado").setDescription("Filtra por estado.")
        .addChoices({name:"Abiertos",value:"open"},{name:"En revisión",value:"claimed"},{name:"Resueltos",value:"resolved"},{name:"Descartados",value:"dismissed"})))
    .addSubcommand(sub => sub.setName("ver").setDescription("Consulta un reporte.")
      .addStringOption(option => option.setName("id").setDescription("ID del reporte.").setRequired(true)))
    .addSubcommand(sub => sub.setName("tomar").setDescription("Asigna un reporte a tu usuario.")
      .addStringOption(option => option.setName("id").setDescription("ID del reporte.").setRequired(true)))
    .addSubcommand(sub => sub.setName("resolver").setDescription("Marca un reporte como resuelto.")
      .addStringOption(option => option.setName("id").setDescription("ID del reporte.").setRequired(true))
      .addStringOption(option => option.setName("motivo").setDescription("Resumen de la resolución.").setRequired(true).setMaxLength(1000)))
    .addSubcommand(sub => sub.setName("descartar").setDescription("Descarta un reporte.")
      .addStringOption(option => option.setName("id").setDescription("ID del reporte.").setRequired(true))
      .addStringOption(option => option.setName("motivo").setDescription("Motivo del descarte.").setRequired(true).setMaxLength(1000)))
    .toJSON()
];

function embed(title, description, color = COLOR) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description)
    .setFooter({ text: "NEXUS BOT · Reportes" }).setTimestamp();
}

function validId(value) {
  return typeof value === "string" && /^\d{17,20}$/.test(value);
}

function cleanCategories(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => String(item).trim().toLowerCase()).filter(item => item.length >= 2 && item.length <= 40))].slice(0, 20);
}

export function setReportsConfig(guildId, config, updatedAt) {
  if (!validId(guildId)) return false;
  const timestamp = new Date(updatedAt).getTime();
  if (!Number.isFinite(timestamp)) return false;
  const previous = configs.get(guildId);
  if (previous && previous.updatedAt >= timestamp) return false;
  const value = config && typeof config === "object" ? config : {};
  configs.set(guildId, {
    updatedAt: timestamp,
    enabled: value.enabled === true,
    reportChannelId: validId(value.report_channel_id) ? value.report_channel_id : null,
    staffRoleIds: Array.isArray(value.staff_role_ids) ? value.staff_role_ids.filter(validId).slice(0, 100) : [],
    anonymousReports: value.anonymous_reports === true,
    customCategories: cleanCategories(value.custom_categories)
  });
  return true;
}

function memberRoleIds(interaction) {
  const roles = interaction.member?.roles;
  if (Array.isArray(roles)) return roles;
  if (roles?.cache) return [...roles.cache.keys()];
  return [];
}

function canManageReports(interaction, config) {
  if (interaction.guild?.ownerId === interaction.user.id) return true;
  const permissions = interaction.memberPermissions;
  if (permissions?.has(PermissionFlagsBits.Administrator) || permissions?.has(PermissionFlagsBits.ManageGuild) || permissions?.has(PermissionFlagsBits.ManageMessages)) return true;
  const roles = memberRoleIds(interaction);
  return config.staffRoleIds.some(id => roles.includes(id));
}

function validEvidence(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    return ["http:","https:"].includes(url.protocol) && url.href.length <= 2048 ? url.href : null;
  } catch { return null; }
}

function normalizeCategory(value, config, premium) {
  const category = String(value || "").trim().toLowerCase();
  if (FREE_CATEGORIES.includes(category)) return category;
  if (premium && config.customCategories.includes(category)) return category;
  return null;
}

function parseMessageLink(value, guildId) {
  try {
    const url = new URL(value);
    const match = url.pathname.match(/^\/channels\/(\d{17,20})\/(\d{17,20})\/(\d{17,20})$/);
    if (!["https:","http:"].includes(url.protocol) || url.username || url.password || !["discord.com","www.discord.com","discordapp.com"].includes(url.hostname.toLowerCase()) || !match || match[1] !== guildId) return null;
    return { guildId: match[1], channelId: match[2], messageId: match[3], url: url.href };
  } catch { return null; }
}

async function getPremium(guildId) {
  const settings = await getGuildSettings(guildId).catch(() => null);
  return settings?.premium_status === "premium_permanent";
}

async function addEvent(reportId, actorId, type, details = {}) {
  await pool.query("INSERT INTO member_report_events(report_id,actor_id,event_type,details) VALUES($1,$2,$3,$4::jsonb)", [reportId, actorId || null, type, JSON.stringify(details)]);
}

async function buildReportEmbed(report, config, premium) {
  const fields = [];
  if (!(premium && config.anonymousReports)) fields.push({ name:"Reportado por", value:"<@" + report.reporter_id + "> (" + report.reporter_id + ")", inline:true });
  fields.push({ name:"Miembro señalado", value:report.target_user_id ? "<@" + report.target_user_id + ">" : "No identificado", inline:true });
  fields.push({ name:"Categoría", value:report.category, inline:true });
  fields.push({ name:"Motivo", value:report.reason.slice(0, 1024), inline:false });
  if (report.message_url) fields.push({ name:"Mensaje reportado", value:report.message_url.slice(0, 1024), inline:false });
  if (report.evidence_url) fields.push({ name:"Prueba adicional", value:report.evidence_url.slice(0, 1024), inline:false });
  if (report.assigned_to) fields.push({ name:"Responsable", value:"<@" + report.assigned_to + ">", inline:true });
  if (report.resolution_reason) fields.push({ name:"Resolución", value:report.resolution_reason.slice(0, 1024), inline:false });
  const status = ({ open:"🟠 Abierto", claimed:"🔵 En revisión", resolved:"🟢 Resuelto", dismissed:"⚫ Descartado" })[report.status] || report.status;
  return new EmbedBuilder().setColor(report.status === "resolved" ? 0x57f287 : report.status === "dismissed" ? 0x747f8d : report.status === "claimed" ? 0x5865f2 : ALERT)
    .setTitle("🚩 Reporte #" + report.id + " · " + status).addFields(fields).setFooter({ text:"NEXUS BOT · Reportes" }).setTimestamp(new Date(report.created_at));
}

async function refreshReportMessage(guild, report, config, premium) {
  if (!report.report_channel_id || !report.report_message_id) return;
  const channel = await guild.channels.fetch(report.report_channel_id).catch(() => null);
  if (!channel?.isTextBased()) return;
  const message = await channel.messages.fetch(report.report_message_id).catch(() => null);
  if (!message) return;
  const reportEmbed = await buildReportEmbed(report, config, premium);
  await message.edit({ embeds:[reportEmbed], allowedMentions:{ parse:[] } }).catch(error => console.error("[REPORTES] No se pudo actualizar el embed:", error));
}

function hasUntrustedChannelAccess(channel, guild, config) {
  const everyone = channel.permissionsFor(guild.roles.everyone);
  if (everyone?.has(PermissionFlagsBits.ViewChannel)) return true;
  const trustedRoles = new Set(config.staffRoleIds || []);
  for (const role of guild.roles.cache.values()) {
    if (role.id === guild.id || trustedRoles.has(role.id)) continue;
    if (role.permissions.has(PermissionFlagsBits.Administrator)
      || role.permissions.has(PermissionFlagsBits.ManageGuild)
      || role.permissions.has(PermissionFlagsBits.ManageMessages)) continue;
    if (channel.permissionsFor(role)?.has(PermissionFlagsBits.ViewChannel)) return true;
  }
  for (const overwrite of channel.permissionOverwrites?.cache?.values?.() || []) {
    if (overwrite.type === 1 && overwrite.id !== guild.client.user.id
      && overwrite.allow.has(PermissionFlagsBits.ViewChannel)) return true;
  }
  return false;
}

async function createReport(interaction, config, premium, data) {
  if (!config.enabled) return interaction.reply({ embeds:[embed("Reportes desactivados","El sistema de reportes no está activado en este servidor.",ALERT)], ephemeral:true });
  if (!config.reportChannelId) return interaction.reply({ embeds:[embed("Canal sin configurar","El equipo de administración todavía no ha configurado el canal privado de reportes.",ALERT)], ephemeral:true });

  const channel = await interaction.guild.channels.fetch(config.reportChannelId).catch(() => null);
  const botMember = interaction.guild.members.me;
  if (!channel?.isTextBased() || !botMember) {
    return interaction.reply({ embeds:[embed("Canal no válido","El canal configurado no es un canal de texto compatible.",ALERT)], ephemeral:true });
  }
  const permissions = channel.permissionsFor(botMember);
  if (!permissions?.has(PermissionFlagsBits.SendMessages) || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return interaction.reply({ embeds:[embed("Permisos insuficientes","El bot necesita permisos para enviar mensajes y enlaces de embed en el canal de reportes.",ALERT)], ephemeral:true });
  }
  if (hasUntrustedChannelAccess(channel, interaction.guild, config)) {
    return interaction.reply({ embeds:[embed("Canal de reportes no privado","El canal permite el acceso a @everyone o a roles/personas ajenos al equipo autorizado. No se ha guardado el reporte. Configura un canal privado y vuelve a intentarlo.",ALERT)], ephemeral:true });
  }
  if (data.targetUserId === interaction.user.id) return interaction.reply({ embeds:[embed("Reporte no válido","No puedes reportarte a ti mismo.",ALERT)], ephemeral:true });
  const category = normalizeCategory(data.category, config, premium);
  if (!category) return interaction.reply({ embeds:[embed("Categoría no válida","Usa una categoría disponible: " + [...FREE_CATEGORIES, ...(premium ? config.customCategories : [])].join(", ") + ".",ALERT)], ephemeral:true });
  if (data.evidence && !validEvidence(data.evidence)) return interaction.reply({ embeds:[embed("Prueba no válida","El enlace de evidencia debe ser una URL HTTP o HTTPS válida.",ALERT)], ephemeral:true });

  const recent = await pool.query("SELECT COUNT(*)::int AS total FROM member_reports WHERE guild_id=$1 AND reporter_id=$2 AND created_at>NOW()-INTERVAL '1 hour'",[interaction.guildId,interaction.user.id]);
  const limit = premium ? 20 : 5;
  if (recent.rows[0]?.total >= limit) return interaction.reply({ embeds:[embed("Límite de reportes alcanzado","Has alcanzado el límite de reportes por hora (" + limit + ").",ALERT)], ephemeral:true });
  if (data.targetUserId) {
    const duplicate = await pool.query("SELECT id FROM member_reports WHERE guild_id=$1 AND reporter_id=$2 AND target_user_id=$3 AND status IN ('open','claimed') AND created_at>NOW()-INTERVAL '10 minutes' ORDER BY created_at DESC LIMIT 1",[interaction.guildId,interaction.user.id,data.targetUserId]);
    if (duplicate.rowCount) return interaction.reply({ embeds:[embed("Reporte ya registrado","Ya existe un reporte abierto sobre ese miembro: **#" + duplicate.rows[0].id + "**.",ALERT)], ephemeral:true });
  }

  const db = await pool.connect();
  let report;
  try {
    await db.query("BEGIN");
    const saved = await db.query(
      "INSERT INTO member_reports(guild_id,reporter_id,target_user_id,message_url,category,reason,evidence_url) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [interaction.guildId,interaction.user.id,data.targetUserId || null,data.messageUrl || null,category,data.reason.trim(),validEvidence(data.evidence)]
    );
    report = saved.rows[0];
    await db.query("INSERT INTO member_report_events(report_id,actor_id,event_type,details) VALUES($1,$2,'created',$3::jsonb)",[report.id,interaction.user.id,JSON.stringify({category,targetUserId:data.targetUserId || null})]);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    db.release();
  }

  let posted;
  try {
    const reportEmbed = await buildReportEmbed(report, config, premium);
    posted = await channel.send({ embeds:[reportEmbed], allowedMentions:{ parse:[] } });
    const linked = await pool.query("UPDATE member_reports SET report_channel_id=$2,report_message_id=$3,updated_at=NOW() WHERE id=$1 RETURNING id",[report.id,channel.id,posted.id]);
    if (!linked.rowCount) throw new Error("No se pudo vincular el mensaje al reporte.");
  } catch (error) {
    console.error("[REPORTES] No se pudo publicar o vincular el reporte:", error);
    if (posted) await posted.delete().catch(() => {});
    await pool.query("DELETE FROM member_reports WHERE id=$1 AND report_message_id IS NULL",[report.id]).catch(() => {});
    return interaction.reply({ embeds:[embed("No se pudo enviar el reporte","No se ha podido publicar el caso en el canal privado. Comprueba la configuración e inténtalo de nuevo.",ALERT)], ephemeral:true });
  }

  return interaction.reply({ embeds:[embed("Reporte enviado","Tu reporte se ha enviado de forma privada al equipo de moderación.\\n**Referencia:** #" + report.id)], ephemeral:true });
}

async function getReport(guildId, id) {
  if (!/^\d{1,20}$/.test(id || "")) return null;
  const result = await pool.query("SELECT * FROM member_reports WHERE guild_id=$1 AND id=$2",[guildId,id]);
  return result.rows[0] || null;
}

async function staffReply(interaction, title, description, color = COLOR) {
  return interaction.reply({ embeds:[embed(title,description,color)], ephemeral:true, allowedMentions:{ parse:[] } });
}

async function handleStaffCommand(interaction, config, premium, subcommand) {
  if (!canManageReports(interaction,config)) return staffReply(interaction,"Acceso restringido","Necesitas permisos de moderación o un rol de gestión de reportes configurado.",ALERT);
  if (subcommand === "listar") {
    const status = interaction.options.getString("estado");
    const result = await pool.query(
      "SELECT id,reporter_id,target_user_id,category,status,created_at FROM member_reports WHERE guild_id=$1 AND ($2::text IS NULL OR status=$2) ORDER BY created_at DESC LIMIT 15",
      [interaction.guildId,status]
    );
    const description = result.rows.map(row => "**#" + row.id + "** · " + row.category + " · " + row.status + " · " + (row.target_user_id ? "<@" + row.target_user_id + ">" : "mensaje") + " · <t:" + Math.floor(new Date(row.created_at).getTime()/1000) + ":R>").join("\n") || "No hay reportes para ese filtro.";
    return staffReply(interaction,"📋 Cola de reportes",description);
  }
  const id = interaction.options.getString("id",true).trim();
  const report = await getReport(interaction.guildId,id);
  if (!report) return staffReply(interaction,"Reporte no encontrado","No existe un reporte con ese ID en este servidor.",ALERT);
  if (subcommand === "ver") {
    const reportEmbed = await buildReportEmbed(report,config,premium);
    return interaction.reply({ embeds:[reportEmbed],ephemeral:true,allowedMentions:{parse:[]} });
  }
  if (subcommand === "tomar") {
    if (["resolved","dismissed"].includes(report.status)) return staffReply(interaction,"Reporte cerrado","Este reporte ya está cerrado y no se puede volver a asignar.",ALERT);
    if (report.status !== "open" && report.assigned_to !== interaction.user.id) return staffReply(interaction,"Reporte ya asignado","Este reporte ya está siendo gestionado por otro moderador.",ALERT);
    const updated = await pool.query("UPDATE member_reports SET status='claimed',assigned_to=$2,updated_at=NOW() WHERE id=$1 AND (status='open' OR (status='claimed' AND assigned_to=$2)) RETURNING *",[report.id,interaction.user.id]);
    if (!updated.rowCount) return staffReply(interaction,"Reporte ya asignado","Otro moderador ha tomado este reporte antes que tú.",ALERT);
    await addEvent(report.id,interaction.user.id,"claimed",{});
    await refreshReportMessage(interaction.guild,updated.rows[0],config,premium);
    return staffReply(interaction,"Reporte asignado","Ahora eres responsable del reporte **#" + report.id + "**.");
  }
  if (subcommand === "resolver" || subcommand === "descartar") {
    if (["resolved","dismissed"].includes(report.status)) return staffReply(interaction,"Reporte cerrado","Este reporte ya se ha resuelto o descartado.",ALERT);
    const reason = interaction.options.getString("motivo",true).trim();
    if (reason.length < 3) return staffReply(interaction,"Motivo demasiado corto","Añade un motivo de al menos 3 caracteres.",ALERT);
    const status = subcommand === "resolver" ? "resolved" : "dismissed";
    const updated = await pool.query("UPDATE member_reports SET status=$2,resolution_reason=$3,assigned_to=COALESCE(assigned_to,$4),resolved_at=NOW(),updated_at=NOW() WHERE id=$1 AND status IN ('open','claimed') RETURNING *",[report.id,status,reason,interaction.user.id]);
    if (!updated.rowCount) return staffReply(interaction,"Reporte cerrado","Otro moderador ya ha cerrado este reporte.",ALERT);
    await addEvent(report.id,interaction.user.id,status,{reason});
    await refreshReportMessage(interaction.guild,updated.rows[0],config,premium);
    return staffReply(interaction,status === "resolved" ? "Reporte resuelto" : "Reporte descartado","El reporte **#" + report.id + "** se ha actualizado correctamente.");
  }
}

export async function handleReportsInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !["reportar","reportes"].includes(interaction.commandName)) return;
  if (!interaction.guildId) return interaction.reply({ embeds:[embed("Servidor requerido","Los reportes solo están disponibles dentro de un servidor.",ALERT)],ephemeral:true });
  const config = configs.get(interaction.guildId) || { enabled:false,reportChannelId:null,staffRoleIds:[],anonymousReports:false,customCategories:[] };
  const premium = await getPremium(interaction.guildId).catch(() => false);
  const subcommand = interaction.options.getSubcommand();
  if (interaction.commandName === "reportar") {
    const category = interaction.options.getString("categoria",true);
    const reason = interaction.options.getString("motivo",true);
    const evidence = interaction.options.getString("evidencia");
    if (reason.trim().length < 5) return interaction.reply({ embeds:[embed("Motivo demasiado corto","Explica lo ocurrido con al menos 5 caracteres.",ALERT)],ephemeral:true });
    if (subcommand === "usuario") {
      const target = interaction.options.getUser("miembro",true);
      if (target.bot) return interaction.reply({ embeds:[embed("Reporte no válido","No se pueden reportar bots mediante este comando.",ALERT)],ephemeral:true });
      return createReport(interaction,config,premium,{ targetUserId:target.id,category,reason,evidence });
    }
    const messageLink = parseMessageLink(interaction.options.getString("enlace",true).trim(),interaction.guildId);
    if (!messageLink) return interaction.reply({ embeds:[embed("Enlace no válido","Usa un enlace de mensaje de Discord perteneciente a este servidor.",ALERT)],ephemeral:true });
    let targetUserId = null;
    const channel = await interaction.guild.channels.fetch(messageLink.channelId).catch(() => null);
    if (channel?.isTextBased() && channel.messages?.fetch) {
      const targetMessage = await channel.messages.fetch(messageLink.messageId).catch(() => null);
      if (targetMessage && !targetMessage.author.bot) targetUserId = targetMessage.author.id;
    }
    return createReport(interaction,config,premium,{ targetUserId,messageUrl:messageLink.url,category,reason,evidence });
  }
  return handleStaffCommand(interaction,config,premium,subcommand);
}
