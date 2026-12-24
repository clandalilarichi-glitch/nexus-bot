import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, EmbedBuilder, PermissionFlagsBits,
  ModalBuilder, TextInputBuilder, TextInputStyle,
  ChannelType, SlashCommandBuilder
} from "discord.js";
import { pool } from "../database/database.js";

const TYPE_LABELS = { support: "Soporte", reports: "Reportes", questions: "Dudas", partner_renewal: "Renovación de socios" };
const TYPE_EMOJIS = { support: "🛟", reports: "🚩", questions: "❓", partner_renewal: "🤝" };

async function getInteractionMember(interaction) {
  return interaction.guild?.members.fetch(interaction.user.id).catch(() => null) ?? null;
}

function getTicketRoleIds(settings, type) {
  const key = { support: "support_role_ids", reports: "reports_role_ids", questions: "questions_role_ids", partner_renewal: "partners_role_ids" }[type];
  const selected = key && Array.isArray(settings?.[key]) ? settings[key] : [];
  const management = Array.isArray(settings?.management_role_ids) ? settings.management_role_ids : [];
  const legacy = Array.isArray(settings?.staff_role_ids) ? settings.staff_role_ids : [];
  return [...new Set([...management, ...(settings?.category_roles_configured === true ? selected : legacy)])];
}

function getAllTicketStaffRoleIds(settings) {
  return [...new Set(["management_role_ids", "support_role_ids", "reports_role_ids", "questions_role_ids", "partners_role_ids"].flatMap(key =>
    Array.isArray(settings?.[key]) ? settings[key] : []
  ).concat(Array.isArray(settings?.staff_role_ids) ? settings.staff_role_ids : []))];
}

function ticketEmbed(title, description, color = 0x397de8) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setFooter({ text: "NEXUS TICKETS" });
}

function ticketReply(title, description, color = 0x397de8) {
  return { embeds: [ticketEmbed(title, description, color)] };
}

function isStaff(member, roleIds = []) {
  if (!member || !Array.isArray(roleIds) || roleIds.length === 0) return false;
  return roleIds.some(id => member.roles.cache.has(id));
}

async function logTicketEvent(client, guildId, content) {
  try {
    const settings = (await pool.query("SELECT log_channel_id FROM tickets_settings WHERE guild_id=$1", [guildId])).rows[0];
    if (!settings?.log_channel_id) return;
    const channel = await client.channels.fetch(settings.log_channel_id).catch(() => null);
    if (channel?.isTextBased() && !channel.isDMBased()) {
      await channel.send({ embeds: [ticketEmbed("📋 Registro de Tickets", content)], allowedMentions: { parse: [] } });
    }
  } catch (error) {
    console.error("[TICKETS] No se pudo publicar el registro:", error);
  }
}

function ticketControls(ticketId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`nexus_ticket_claim:${ticketId}`).setLabel("Reclamar ticket").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId(`nexus_ticket_close:${ticketId}`).setLabel("Cerrar ticket").setStyle(ButtonStyle.Danger)
  );
}

function ratingControls(ticketId) {
  return new ActionRowBuilder().addComponents(
    ...[1,2,3,4,5].map(value => new ButtonBuilder()
      .setCustomId(`nexus_ticket_rate:${ticketId}:${value}`)
      .setLabel("⭐".repeat(value))
      .setStyle(value >= 4 ? ButtonStyle.Success : ButtonStyle.Secondary))
  );
}

export async function publishTicketPanel(client, guildId) {
  const result = await pool.query("SELECT * FROM tickets_settings WHERE guild_id=$1", [guildId]);
  const settings = result.rows[0];
  if (!settings) return;
  const guild = await client.guilds.fetch(guildId).catch(() => null);
  if (!guild) return;
  const oldMessageId = settings.panel_message_id;
  if (!settings.enabled) {
    if (oldMessageId && settings.panel_channel_id) {
      const oldChannel = await guild.channels.fetch(settings.panel_channel_id).catch(() => null);
      const oldMessage = oldChannel?.isTextBased() ? await oldChannel.messages.fetch(oldMessageId).catch(() => null) : null;
      await oldMessage?.delete().catch(() => {});
    }
    await pool.query("UPDATE tickets_settings SET panel_message_id=NULL WHERE guild_id=$1", [guildId]);
    return;
  }
  const channel = await guild.channels.fetch(settings.panel_channel_id).catch(() => null);
  if (!channel?.isTextBased() || channel.isDMBased()) {
    console.warn("[TICKETS] Canal del panel no disponible en " + guildId);
    return;
  }
  const enabledTypes = [
    settings.support_enabled && ["support", "Soporte"],
    settings.reports_enabled && ["reports", "Reportes"],
    settings.questions_enabled && ["questions", "Dudas"],
    settings.partners_enabled && ["partner_renewal", "Renovación de socios"]
  ].filter(Boolean);
  if (!enabledTypes.length) {
    console.warn("[TICKETS] No hay tipos activos para publicar el panel en " + guildId);
    return;
  }
  const embed = new EmbedBuilder()
    .setColor(0x397de8)
    .setTitle(settings.panel_title || "Centro de tickets")
    .setDescription(settings.panel_description || "Selecciona el tipo de solicitud que necesitas abrir.")
    .addFields(enabledTypes.map(([key,label]) => ({ name: `${TYPE_EMOJIS[key]} ${label}`, value: key === "support" ? "Solicita ayuda del equipo." : key === "reports" ? "Comunica una incidencia o reporte." : key === "questions" ? "Resuelve tus dudas con el staff." : "Solicita la renovación de una alianza de socios.", inline: true })));
  if (settings.image_url) embed.setImage(settings.image_url);
  const row = new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("nexus_ticket_select")
      .setPlaceholder("Selecciona una categoría de ticket")
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(enabledTypes.map(([key,label]) => ({
        label,
        value: key,
        description: key === "support" ? "Ayuda y asistencia del equipo" : key === "reports" ? "Enviar un reporte o incidencia" : key === "questions" ? "Resolver dudas con el staff" : "Solicitar la renovación de socio",
        emoji: TYPE_EMOJIS[key]
      })))
  );
  let message = oldMessageId ? await channel.messages.fetch(oldMessageId).catch(() => null) : null;
  if (message) await message.edit({ embeds: [embed], components: [row] });
  else message = await channel.send({ embeds: [embed], components: [row] });
  await pool.query("UPDATE tickets_settings SET panel_message_id=$2 WHERE guild_id=$1", [guildId,message.id]);
}

async function openTicket(interaction, type) {
  await interaction.deferReply({ ephemeral: true });
  const settingsResult = await pool.query("SELECT * FROM tickets_settings WHERE guild_id=$1", [interaction.guildId]);
  const settings = settingsResult.rows[0];
  const flag = { support: "support_enabled", reports: "reports_enabled", questions: "questions_enabled", partner_renewal: "partners_enabled" }[type];
  if (!settings?.enabled || !settings[flag]) {
    await interaction.editReply(ticketReply("⚠️ Ticket no disponible", "Este tipo de ticket no está disponible ahora mismo.", 0xe0a12b));
    return;
  }
  if (type === "partner_renewal") {
    const partner = (await pool.query("SELECT * FROM partners WHERE guild_id=$1 AND representative_user_id=$2 AND status='active' ORDER BY next_reminder_at ASC LIMIT 1", [interaction.guildId, interaction.user.id])).rows[0];
    if (!partner) { await interaction.editReply(ticketReply("🤝 Renovación no disponible", "Solo el representante de un socio activo puede abrir una solicitud de renovación.", 0xe0a12b)); return; }
    await createPartnerRenewalTicket(interaction, partner);
    return;
  }
  const existing = await pool.query(
    "SELECT channel_id FROM tickets WHERE guild_id=$1 AND user_id=$2 AND status IN ('open','awaiting_rating') LIMIT 1",
    [interaction.guildId, interaction.user.id]
  );
  if (existing.rowCount) {
    await interaction.editReply(ticketReply("🎫 Ya tienes un ticket abierto", "Continúa tu solicitud aquí: <#" + existing.rows[0].channel_id + ">."));
    return;
  }
  const guild = interaction.guild;
  // Cada categoría concede acceso únicamente a los roles seleccionados para ella.
  const staffRoles = getTicketRoleIds(settings, type);
  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory,PermissionFlagsBits.AttachFiles] },
    { id: interaction.client.user.id, allow: [PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory,PermissionFlagsBits.ManageChannels] },
    ...staffRoles.map(id => ({ id, allow: [PermissionFlagsBits.ViewChannel,PermissionFlagsBits.SendMessages,PermissionFlagsBits.ReadMessageHistory] }))
  ];
  const channel = await guild.channels.create({
    name: `ticket-${type}-${interaction.user.username}`.toLowerCase().replace(/[^a-z0-9-]/g,"-").slice(0,90),
    type: ChannelType.GuildText,
    parent: settings.category_id,
    permissionOverwrites: overwrites,
    topic: `NEXUS TICKET | ${type} | user:${interaction.user.id}`
  });
  let created;
  try {
    created = await pool.query(
      "INSERT INTO tickets (guild_id,channel_id,user_id,ticket_type) VALUES ($1,$2,$3,$4) RETURNING id",
      [guild.id,channel.id,interaction.user.id,type]
    );
  } catch (error) {
    await channel.delete("No se pudo registrar el ticket en la base de datos").catch(() => {});
    if (error?.code === "23505") {
      await interaction.editReply(ticketReply("🎫 Ticket existente", "Ya tienes otro ticket abierto. Comprueba tus canales privados.", 0xe0a12b));
      return;
    }
    throw error;
  }
  const ticketId = created.rows[0].id;
  try {
    await pool.query("INSERT INTO ticket_events(ticket_id,actor_id,event_type) VALUES($1,$2,'opened')",[ticketId,interaction.user.id]);
  } catch (error) {
    await pool.query("DELETE FROM tickets WHERE id=$1",[ticketId]).catch(() => {});
    await channel.delete("No se pudo registrar el evento de apertura").catch(() => {});
    throw error;
  }
  const openNoticeChannel = settings.open_channel_id ? await guild.channels.fetch(settings.open_channel_id).catch(() => null) : null;
  if (openNoticeChannel?.isTextBased() && !openNoticeChannel.isDMBased()) {
    await openNoticeChannel.send({embeds:[ticketEmbed("🎫 Nuevo ticket #"+ticketId,`**Tipo:** ${TYPE_LABELS[type]}\n**Solicitante:** <@${interaction.user.id}>\n**Canal:** <#${channel.id}>`)], allowedMentions: { users: [interaction.user.id] }}).catch(error => console.error("[TICKETS] No se pudo publicar el aviso de apertura:", error));
  }
  await logTicketEvent(interaction.client, guild.id, "🎫 Ticket #" + ticketId + " abierto · " + TYPE_LABELS[type] + " · <#" + channel.id + ">");
  const embed = new EmbedBuilder().setColor(0x397de8).setTitle(`${TYPE_EMOJIS[type]} ${TYPE_LABELS[type]}`)
    .setDescription(`Hola <@${interaction.user.id}>. El equipo de NEXUS BOT atenderá tu solicitud aquí.\n\nExplica el motivo con el mayor detalle posible. Un miembro del staff podrá reclamar el ticket.`)
    .addFields({name:"Estado",value:"Abierto",inline:true},{name:"Solicitante",value:`<@${interaction.user.id}>`,inline:true});
  const staffMentions=staffRoles.map(id=>`<@&${id}>`).join(" ");
  if(staffMentions)embed.setDescription(embed.data.description+"\n\n**Aviso al equipo:** "+staffMentions);
  try {
    await channel.send({embeds:[embed],components:[ticketControls(ticketId)],allowedMentions:{users:[interaction.user.id],roles:staffRoles}});
  } catch(error) {
    await pool.query("DELETE FROM ticket_events WHERE ticket_id=$1",[ticketId]).catch(()=>{});
    await pool.query("DELETE FROM tickets WHERE id=$1",[ticketId]).catch(()=>{});
    await channel.delete("No se pudo publicar el panel inicial del ticket").catch(()=>{});
    throw error;
  }
  await interaction.editReply(ticketReply("✅ Ticket creado", "Tu ticket está listo: <#" + channel.id + ">."));
}


export async function createPartnerRenewalTicket(interaction, partner) {
  const settings = (await pool.query("SELECT * FROM tickets_settings WHERE guild_id=$1", [interaction.guildId])).rows[0];
  if (!settings?.enabled || settings.partners_enabled !== true) throw new Error("Renovación de socios no está activada en la configuración de Tickets.");
  const existing = await pool.query("SELECT channel_id FROM tickets WHERE guild_id=$1 AND user_id=$2 AND status IN ('open','awaiting_rating') LIMIT 1", [interaction.guildId, interaction.user.id]);
  if (existing.rowCount) {
    if (interaction.deferred || interaction.replied) await interaction.editReply(ticketReply("🎫 Ya tienes un ticket abierto", "Continúa tu solicitud aquí: <#" + existing.rows[0].channel_id + ">."));
    return null;
  }
  const staffRoles = getTicketRoleIds(settings, "partner_renewal");
  const overwrites = [
    { id: interaction.guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: interaction.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.AttachFiles] },
    { id: interaction.client.user.id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageChannels] },
    ...staffRoles.map(id => ({ id, allow: [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory] }))
  ];
  const channel = await interaction.guild.channels.create({
    name: "ticket-renovacion-socio-" + interaction.user.username.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 55),
    type: ChannelType.GuildText, parent: settings.category_id, permissionOverwrites: overwrites,
    topic: "NEXUS TICKET | partner_renewal | partner:" + partner.id + " | user:" + interaction.user.id
  });
  let ticket;
  try {
    ticket = await pool.query("INSERT INTO tickets (guild_id,channel_id,user_id,ticket_type) VALUES ($1,$2,$3,'partner_renewal') RETURNING id", [interaction.guildId, channel.id, interaction.user.id]);
    await pool.query("INSERT INTO ticket_events(ticket_id,actor_id,event_type) VALUES($1,$2,'opened')", [ticket.rows[0].id, interaction.user.id]);
    const embed = new EmbedBuilder().setColor(0x397de8).setTitle("🤝 Renovación de socio #" + ticket.rows[0].id)
      .setDescription("Solicitud de renovación de **" + partner.server_name + "**.\n\n**Representante:** <@" + partner.representative_user_id + ">\n**Canal público:** <#" + partner.public_channel_id + ">\n\nEl equipo puede reclamar y gestionar esta renovación desde este ticket.")
      .addFields({ name: "Estado", value: "Abierto", inline: true }, { name: "Socio", value: String(partner.server_name), inline: true });
    const mentions = staffRoles.map(id => "<@&" + id + ">").join(" ");
    if (mentions) embed.addFields({ name: "Equipo de renovación", value: mentions });
    await channel.send({ embeds: [embed], components: [ticketControls(ticket.rows[0].id)], allowedMentions: { users: [interaction.user.id], roles: staffRoles } });
    await pool.query("INSERT INTO partner_events(partner_id,actor_id,event_type,details) VALUES($1,$2,'renewal_requested',$3::jsonb)", [partner.id, interaction.user.id, JSON.stringify({ ticketId: ticket.rows[0].id, ticketChannelId: channel.id })]);
    await logTicketEvent(interaction.client, interaction.guildId, "🤝 Renovación de socio #" + ticket.rows[0].id + " · **" + partner.server_name + "** · <#" + channel.id + ">");
  } catch (error) {
    if (ticket?.rows?.[0]?.id) await pool.query("DELETE FROM tickets WHERE id=$1", [ticket.rows[0].id]).catch(() => {});
    await channel.delete("No se pudo registrar la renovación de socio").catch(() => {});
    throw error;
  }
  if (interaction.deferred || interaction.replied) await interaction.editReply(ticketReply("✅ Renovación creada", "La renovación de **" + partner.server_name + "** está lista: <#" + channel.id + ">."));
  return channel;
}

async function claimTicket(interaction, ticketId) {
  await interaction.deferReply({ephemeral:true});
  const result=await pool.query("SELECT * FROM tickets WHERE id=$1 AND guild_id=$2 AND status='open'",[ticketId,interaction.guildId]);
  const ticket=result.rows[0];
  if(!ticket){await interaction.editReply(ticketReply("⚠️ Ticket no disponible","Este ticket ya no está disponible.",0xe0a12b));return;}
  const cfg=(await pool.query("SELECT * FROM tickets_settings WHERE guild_id=$1",[interaction.guildId])).rows[0];
  const roles=getTicketRoleIds(cfg,ticket.ticket_type);
  const member=await getInteractionMember(interaction);
  if(!isStaff(member,roles)){await interaction.editReply(ticketReply("🔒 Acceso restringido","Solo el staff configurado para esta categoría puede reclamar este ticket.",0xe05252));return;}
  if(ticket.claimed_by && ticket.claimed_by!==interaction.user.id){await interaction.editReply(ticketReply("🧑‍💼 Ticket asignado",`Este ticket ya lo está atendiendo <@${ticket.claimed_by}>.`,0xe0a12b));return;}
  // Reclamo y evento se guardan juntos: evita asignaciones sin historial.
  const db=await pool.connect();
  let claimed;
  try {
    await db.query("BEGIN");
    claimed=await db.query(
      "UPDATE tickets SET claimed_by=$2,last_activity_at=NOW() WHERE id=$1 AND status='open' AND (claimed_by IS NULL OR claimed_by=$2) RETURNING id",
      [ticketId,interaction.user.id]
    );
    if(claimed.rowCount) {
      await db.query("INSERT INTO ticket_events(ticket_id,actor_id,event_type) VALUES($1,$2,'claimed')",[ticketId,interaction.user.id]);
    }
    await db.query("COMMIT");
  } catch(error) {
    await db.query("ROLLBACK").catch(()=>{});
    throw error;
  } finally {
    db.release();
  }
  if(!claimed.rowCount){
    const current=(await pool.query("SELECT claimed_by FROM tickets WHERE id=$1",[ticketId])).rows[0];
    await interaction.editReply(ticketReply("⚠️ No se pudo reclamar",current?.claimed_by? `Este ticket ya lo está atendiendo <@${current.claimed_by}>.` : "Este ticket ya no está disponible.",0xe0a12b));
    return;
  }
  await logTicketEvent(interaction.client, interaction.guildId, "🧑‍💼 Ticket #" + ticketId + " asignado a " + interaction.user.tag + " · <#" + ticket.channel_id + ">");
  await interaction.editReply(ticketReply("🧑‍💼 Ticket reclamado",`<@${interaction.user.id}> se ha hecho cargo de este ticket.`));
}

async function beginClose(client, ticket, actorId, channel, automatic=false) {
  const changed=await pool.query("UPDATE tickets SET status='awaiting_rating',closed_at=NOW() WHERE id=$1 AND status='open' RETURNING id",[ticket.id]);
  if(!changed.rowCount) return false;
  let closeEventSaved = false;
  try {
    await pool.query("INSERT INTO ticket_events(ticket_id,actor_id,event_type,details) VALUES($1,$2,'closed',$3::jsonb)",[ticket.id,actorId,JSON.stringify({automatic})]);
    closeEventSaved = true;
    if (!channel?.isTextBased() || channel.isDMBased()) {
      throw new Error("El canal del ticket no está disponible.");
    }
    await channel.permissionOverwrites.edit(ticket.user_id, {
      SendMessages: false,
      ViewChannel: true,
      ReadMessageHistory: true
    });
    const staffText=ticket.claimed_by?`<@${ticket.claimed_by}>`:"No se registró una persona asignada.";
    const closeEmbed=new EmbedBuilder()
      .setColor(0x397de8)
      .setTitle("🔒 Ticket cerrado")
      .setDescription(`Tu ticket se ha cerrado${automatic?" automáticamente":""}.\n\n**Persona que atendió:** ${staffText}\n\n**Valora la atención recibida seleccionando de 1 a 5 estrellas:**\n\n<@${ticket.user_id}>`)
      .addFields({name:"Solicitante",value:`<@${ticket.user_id}>`,inline:true},{name:"Ticket",value:`#${ticket.id}`,inline:true})
      .setFooter({text:"NEXUS TICKETS · Tu opinión nos ayuda a mejorar"});
    await channel.send({
      embeds: [closeEmbed],
      components: [ratingControls(ticket.id)],
      allowedMentions: { users: [ticket.user_id] }
    });
  } catch (error) {
    await pool.query("UPDATE tickets SET status='open',closed_at=NULL WHERE id=$1 AND status='awaiting_rating'",[ticket.id]).catch(rollbackError => {
      console.error("[TICKETS] No se pudo revertir el cierre:", rollbackError);
    });
    if (channel?.permissionOverwrites) {
      await channel.permissionOverwrites.edit(ticket.user_id, {
        SendMessages: true,
        ViewChannel: true,
        ReadMessageHistory: true
      }).catch(rollbackError => console.error("[TICKETS] No se pudieron restaurar los permisos del solicitante:",rollbackError));
    }
    if (closeEventSaved) {
      await pool.query("DELETE FROM ticket_events WHERE ticket_id=$1 AND event_type='closed' AND actor_id IS NOT DISTINCT FROM $2 AND details=$3::jsonb",
        [ticket.id,actorId,JSON.stringify({automatic})]).catch(rollbackError => console.error("[TICKETS] No se pudo revertir el evento de cierre:",rollbackError));
    }
    console.error("[TICKETS] No se pudo completar el cierre; el ticket vuelve a estar abierto:", error);
    throw error;
  }
  await logTicketEvent(client, ticket.guild_id, "🔒 Ticket #" + ticket.id + " cerrado" + (automatic ? " automáticamente" : "") + " · <#" + ticket.channel_id + ">");
  return true;
}

async function closeTicket(interaction,ticketId) {
  await interaction.deferReply({ephemeral:true});
  const result=await pool.query("SELECT * FROM tickets WHERE id=$1 AND guild_id=$2 AND status='open'",[ticketId,interaction.guildId]);
  const ticket=result.rows[0];
  if(!ticket){await interaction.editReply(ticketReply("🔒 Ticket cerrado","Este ticket ya está cerrado.",0xe0a12b));return;}
  const cfg=(await pool.query("SELECT * FROM tickets_settings WHERE guild_id=$1",[interaction.guildId])).rows[0];
  const roles=getTicketRoleIds(cfg,ticket.ticket_type);
  const member=await getInteractionMember(interaction);
  if(!isStaff(member,roles)){await interaction.editReply(ticketReply("🔒 Acceso restringido","Solo el staff configurado para esta categoría puede cerrar este ticket.",0xe05252));return;}
  await interaction.editReply(ticketReply("🔒 Cerrando ticket","Se está cerrando el ticket y preparando la solicitud de valoración…"));
  await beginClose(interaction.client,ticket,interaction.user.id,interaction.channel,false);
}

async function rateTicket(interaction,ticketId,rating) {
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    await interaction.reply({ ...ticketReply("⭐ Valoración no válida","La valoración debe estar entre 1 y 5 estrellas.",0xe05252), ephemeral: true });
    return;
  }
  const result=await pool.query("SELECT * FROM tickets WHERE id=$1 AND status='awaiting_rating'",[ticketId]);
  const ticket=result.rows[0];
  if(!ticket){await interaction.reply({ ...ticketReply("⭐ Valoración no disponible","Esta valoración ya no está disponible.",0xe0a12b), ephemeral: true });return;}
  if(interaction.user.id!==ticket.user_id){await interaction.reply({ ...ticketReply("🔒 Acción no permitida","Solo la persona que abrió el ticket puede valorarlo.",0xe05252), ephemeral: true });return;}
  if(interaction.channelId!==ticket.channel_id){await interaction.reply({ ...ticketReply("⭐ Canal incorrecto","La valoración solo se puede enviar desde el canal original del ticket.",0xe05252), ephemeral: true });return;}
  const modal=new ModalBuilder().setCustomId(`nexus_ticket_rating_comment:${ticketId}:${rating}`).setTitle("Valora la atención recibida");
  const comment=new TextInputBuilder().setCustomId("comment").setLabel("Comentario (opcional)").setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(500);
  modal.addComponents(new ActionRowBuilder().addComponents(comment));
  await interaction.showModal(modal);
}

async function submitTicketRating(interaction,ticketId,rating) {
  await interaction.deferReply({ephemeral:true});
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    await interaction.editReply(ticketReply("⭐ Valoración no válida","La valoración debe estar entre 1 y 5 estrellas.",0xe05252));
    return;
  }
  const result=await pool.query("SELECT * FROM tickets WHERE id=$1 AND status='awaiting_rating'",[ticketId]);
  const ticket=result.rows[0];
  if(!ticket||interaction.user.id!==ticket.user_id){await interaction.editReply(ticketReply("⭐ Valoración no disponible","Esta valoración ya no está disponible.",0xe0a12b));return;}
  if(interaction.channelId!==ticket.channel_id){await interaction.editReply(ticketReply("⭐ Canal incorrecto","La valoración solo se puede enviar desde el canal original del ticket.",0xe05252));return;}
  const comment=interaction.fields.getTextInputValue("comment")?.trim()||null;
  const db = await pool.connect();
  let saved;
  try {
    await db.query("BEGIN");
    saved = await db.query("UPDATE tickets SET rating=$2,rating_comment=$3,rated_at=NOW(),status='closed' WHERE id=$1 AND status='awaiting_rating' RETURNING id",[ticketId,rating,comment]);
    if (saved.rowCount) {
      await db.query("INSERT INTO ticket_events(ticket_id,actor_id,event_type,details) VALUES($1,$2,'rated',$3::jsonb)",[ticketId,interaction.user.id,JSON.stringify({rating,comment})]);
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    db.release();
  }
  if(!saved.rowCount){await interaction.editReply(ticketReply("⭐ Valoración registrada","Esta valoración ya fue registrada.",0xe0a12b));return;}
  await interaction.editReply(ticketReply("⭐ ¡Gracias por tu valoración!",`Has valorado la atención con ${rating}/5 estrellas.`));
  const guild=await interaction.client.guilds.fetch(ticket.guild_id).catch(()=>null);
  const channel=guild?await guild.channels.fetch(ticket.channel_id).catch(()=>null):null;
  const closedSettings=(await pool.query("SELECT closed_channel_id,log_channel_id FROM tickets_settings WHERE guild_id=$1",[ticket.guild_id])).rows[0];
  const closedChannel=closedSettings?.closed_channel_id?await guild?.channels.fetch(closedSettings.closed_channel_id).catch(()=>null):null;
  if(closedChannel?.isTextBased() && !closedChannel.isDMBased()) {
    const summary=new EmbedBuilder().setColor(0x397de8).setTitle(`Ticket #${ticket.id} · ${TYPE_LABELS[ticket.ticket_type]} · Cerrado`)
      .addFields(
        {name:"Solicitante",value:`<@${ticket.user_id}>`,inline:true},
        {name:"Staff",value:ticket.claimed_by?`<@${ticket.claimed_by}>`:"Sin asignar",inline:true},
        {name:"Valoración",value:`${rating}/5 ⭐`,inline:true},
        {name:"Comentario",value:comment||"Sin comentario"}
      ).setFooter({text:"NEXUS TICKETS · Historial conservado"});
    await closedChannel.send({embeds:[summary],allowedMentions:{parse:[]}}).catch(error=>console.error("[TICKETS] No se pudo publicar el resumen del ticket cerrado:",error));
  }
  if(channel) await channel.delete("Ticket valorado; historial conservado en PostgreSQL").catch(error=>console.error("[TICKETS] No se pudo eliminar el canal tras la valoración; se reintentará:",error));
  if(ticket.claimed_by){
    const settings=(await pool.query("SELECT log_channel_id FROM tickets_settings WHERE guild_id=$1",[ticket.guild_id])).rows[0];
    const logChannel=settings?.log_channel_id?await guild?.channels.fetch(settings.log_channel_id).catch(()=>null):null;
    if(logChannel?.isTextBased()) await logChannel.send({embeds:[ticketEmbed("⭐ Valoración del ticket #"+ticket.id,`**Valoración:** ${rating}/5\\n**Staff:** <@${ticket.claimed_by}>\\n**Usuario:** <@${ticket.user_id}>${comment?"\\n**Comentario:** "+comment:""}`)]}).catch(()=>{});
  }
}


export const ticketsCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("tickets")
    .setDescription("Abre el panel de gestión y estadísticas de Tickets.")
    .toJSON()
];

async function handleTicketsCommand(interaction) {
  if (!interaction.inGuild()) return;
  await interaction.deferReply({ephemeral:true});
  const settings=(await pool.query("SELECT * FROM tickets_settings WHERE guild_id=$1",[interaction.guildId])).rows[0];
  const roles=getAllTicketStaffRoleIds(settings);
  const member=await getInteractionMember(interaction);
  if(!isStaff(member,roles)){
    await interaction.editReply(ticketReply("🔒 Acceso restringido","Este panel está reservado al equipo de staff.",0xe05252));
    return;
  }
  const [open,stats]=await Promise.all([
    pool.query("SELECT id,channel_id,user_id,ticket_type,claimed_by,created_at FROM tickets WHERE guild_id=$1 AND status='open' ORDER BY created_at ASC LIMIT 10",[interaction.guildId]),
    pool.query("SELECT COUNT(*)::int AS total,ROUND(AVG(rating)::numeric,2) AS average,COUNT(rating)::int AS rated FROM tickets WHERE guild_id=$1 AND claimed_by=$2",[interaction.guildId,interaction.user.id])
  ]);
  const own=stats.rows[0];
  const lines=open.rows.map(ticket=>`• **#${ticket.id}** · ${TYPE_LABELS[ticket.ticket_type]} · <#${ticket.channel_id}> · ${ticket.claimed_by?`Staff: <@${ticket.claimed_by}>`:"Sin asignar"}`);
  const embed=new EmbedBuilder().setColor(0x397de8).setTitle("NEXUS · Gestión de tickets")
    .setDescription(lines.length?lines.join("\n"):"No hay tickets abiertos en este momento.")
    .addFields(
      {name:"Tus tickets atendidos",value:String(own.total),inline:true},
      {name:"Valoración media",value:own.average===null?"Sin valoraciones":`${own.average}/5 ⭐`,inline:true},
      {name:"Valoraciones recibidas",value:String(own.rated),inline:true}
    )
    .setFooter({text:"Mostrando hasta 10 tickets abiertos. Abre el canal para atenderlos."});
  await interaction.editReply({embeds:[embed]});
}

export async function handleTicketsInteraction(interaction) {
  if (interaction.isChatInputCommand() && interaction.commandName === "tickets") {
    try { await handleTicketsCommand(interaction); }
    catch (error) {
      console.error("[TICKETS] Error en panel staff:", error);
      if (interaction.deferred || interaction.replied) await interaction.editReply(ticketReply("⚠️ Error de Tickets","No se pudo cargar el panel de Tickets. Inténtalo de nuevo.",0xe05252)).catch(() => {});
      else await interaction.reply({ ...ticketReply("⚠️ Error de Tickets","No se pudo cargar el panel de Tickets. Inténtalo de nuevo.",0xe05252), ephemeral: true }).catch(() => {});
    }
    return;
  }
  if (!interaction.isButton() && !interaction.isStringSelectMenu() && !interaction.isModalSubmit()) return;
  const id = interaction.customId;
  try {
    if (interaction.isModalSubmit() && id.startsWith("nexus_ticket_rating_comment:")) {
      const [, ticketId, rating] = id.split(":");
      await submitTicketRating(interaction, ticketId, Number(rating));
      return;
    }
    if (interaction.isStringSelectMenu() && id === "nexus_ticket_select") {
      await openTicket(interaction, interaction.values[0]);
      return;
    }
    if (!interaction.isButton()) return;
    if (id.startsWith("nexus_ticket_open:")) { await openTicket(interaction, id.split(":")[1]); return; }
    if (id.startsWith("nexus_ticket_claim:")) { await claimTicket(interaction, id.split(":")[1]); return; }
    if (id.startsWith("nexus_ticket_close:")) { await closeTicket(interaction, id.split(":")[1]); return; }
    if (id.startsWith("nexus_ticket_rate:")) {
      const [, ticketId, rating] = id.split(":");
      await rateTicket(interaction, ticketId, Number(rating));
      return;
    }
  } catch (error) {
    console.error("[TICKETS] Error procesando interacción:", error);
    const payload = { ...ticketReply("⚠️ No se pudo completar la acción","No se pudo completar esta acción de ticket. Inténtalo de nuevo.",0xe05252), ephemeral: true };
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => {});
    else await interaction.reply(payload).catch(() => {});
  }
}

export async function recordTicketActivity(message) {
  if(!message.guild||message.author.bot||message.webhookId||!message.channelId) return;
  await pool.query("UPDATE tickets SET last_activity_at=NOW() WHERE channel_id=$1 AND status='open'",[message.channelId]).catch(error=>console.error("[TICKETS] No se pudo actualizar actividad:",error));
}

export async function processInactiveTickets(client) {
  const result=await pool.query(
    "SELECT * FROM tickets WHERE status='open' AND last_activity_at <= NOW()-INTERVAL '24 hours' ORDER BY last_activity_at ASC LIMIT 50"
  );
  for(const ticket of result.rows){
    const channel=await client.channels.fetch(ticket.channel_id).catch(()=>null);
    await beginClose(client,ticket,null,channel,true).catch(error=>console.error("[TICKETS] Error en cierre automático:",error));
  }
}


export async function processRatedTicketCleanup(client) {
  const result = await pool.query(
    "SELECT id,channel_id,guild_id FROM tickets WHERE status='closed' AND rated_at IS NOT NULL ORDER BY rated_at DESC LIMIT 100"
  );
  for (const ticket of result.rows) {
    const channel = await client.channels.fetch(ticket.channel_id).catch(() => null);
    if (!channel) continue;
    await channel.delete("Limpieza de canal de ticket ya valorado").catch(error =>
      console.error("[TICKETS] No se pudo eliminar el canal del ticket #" + ticket.id + "; se reintentará:", error)
    );
  }
}
