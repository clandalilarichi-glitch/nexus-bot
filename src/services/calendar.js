import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  SlashCommandBuilder, PermissionFlagsBits
} from "discord.js";
import { pool } from "../database/database.js";
import { replyEmbed } from "./embed-messages.js";

const COLOR = 0x5865f2;
const PREMIUM_STATUS = "premium_permanent";
let processingCalendarEvents = false;
const MAX_DURATION_MINUTES = 10080;

export const calendarCommandDefinitions = [
  new SlashCommandBuilder().setName("evento").setDescription("Organiza y consulta eventos del servidor.")
    .addSubcommand(sub => sub.setName("crear").setDescription("Publica un evento nuevo.")
      .addStringOption(o => o.setName("titulo").setDescription("Nombre del evento.").setMaxLength(180).setRequired(true))
      .addStringOption(o => o.setName("fecha").setDescription("Fecha ISO 8601 con zona horaria.").setMaxLength(40).setRequired(true))
      .addIntegerOption(o => o.setName("duracion").setDescription("Duración en minutos.").setMinValue(5).setMaxValue(MAX_DURATION_MINUTES).setRequired(true))
      .addChannelOption(o => o.setName("canal").setDescription("Canal donde se publicará el evento.").setRequired(false))
      .addStringOption(o => o.setName("descripcion").setDescription("Información del evento.").setMaxLength(1500).setRequired(false))
      .addIntegerOption(o => o.setName("aforo").setDescription("Máximo de participantes (opcional).").setMinValue(1).setMaxValue(10000).setRequired(false)))
    .addSubcommand(sub => sub.setName("listar").setDescription("Muestra los próximos eventos."))
    .addSubcommand(sub => sub.setName("editar").setDescription("Edita un evento programado.")
      .addIntegerOption(o => o.setName("id").setDescription("ID del evento.").setRequired(true))
      .addStringOption(o => o.setName("titulo").setDescription("Nuevo título.").setMaxLength(180))
      .addStringOption(o => o.setName("descripcion").setDescription("Nueva descripción.").setMaxLength(1500))
      .addStringOption(o => o.setName("fecha").setDescription("Nueva fecha ISO 8601 con zona horaria.").setMaxLength(40))
      .addIntegerOption(o => o.setName("duracion").setDescription("Nueva duración en minutos.").setMinValue(5).setMaxValue(MAX_DURATION_MINUTES)))
    .addSubcommand(sub => sub.setName("cancelar").setDescription("Cancela un evento.")
      .addIntegerOption(o => o.setName("id").setDescription("ID del evento.").setRequired(true))
      .addStringOption(o => o.setName("motivo").setDescription("Motivo de cancelación.").setMaxLength(500)))
    .toJSON()
];

async function getSettings(guildId) {
  const result = await pool.query("SELECT * FROM calendar_settings WHERE guild_id=$1", [guildId]);
  return result.rows[0] || null;
}

async function isPremium(guildId) {
  const result = await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1", [guildId]);
  return result.rows[0]?.premium_status === PREMIUM_STATUS;
}

async function canManage(interaction) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
    || interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  const settings = await getSettings(interaction.guildId);
  const allowed = Array.isArray(settings?.staff_role_ids) ? settings.staff_role_ids : [];
  if (!allowed.length) return false;
  const roles = interaction.member?.roles;
  if (Array.isArray(roles)) return allowed.some(roleId => roles.includes(roleId));
  if (roles?.cache) return allowed.some(roleId => roles.cache.has(roleId));
  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  return allowed.some(roleId => member?.roles?.cache?.has(roleId));
}

function parseDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})$/.test(value || "")) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) || date.getTime() <= Date.now() ? null : date;
}

async function participantCount(eventId) {
  const result = await pool.query("SELECT COUNT(*)::int AS count FROM calendar_event_rsvps WHERE event_id=$1", [eventId]);
  return result.rows[0].count;
}

function eventEmbed(event, count = 0) {
  const status = { scheduled: "Programado", started: "En curso", completed: "Finalizado", cancelled: "Cancelado" }[event.status] || event.status;
  return new EmbedBuilder().setColor(event.status === "cancelled" ? 0xe74c3c : COLOR)
    .setTitle((event.status === "cancelled" ? "❌ " : "📅 ") + event.title)
    .setDescription([
      event.description || "Evento de la comunidad.",
      "",
      "**Comienza:** <t:" + Math.floor(new Date(event.starts_at).getTime() / 1000) + ":F> (<t:" + Math.floor(new Date(event.starts_at).getTime() / 1000) + ":R>)",
      "**Finaliza:** <t:" + Math.floor(new Date(event.ends_at).getTime() / 1000) + ":t>",
      "**Participantes:** " + count + (event.capacity ? " / " + event.capacity : ""),
      "**Estado:** " + status,
      "**ID:** #" + event.id
    ].join("\n"))
    .setFooter({ text: "NEXUS BOT · Calendario y eventos" }).setTimestamp();
}

function eventButtons(id, disabled = false) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("calendar:join:" + id).setLabel("Asistiré").setEmoji("✅").setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId("calendar:leave:" + id).setLabel("No asistiré").setStyle(ButtonStyle.Secondary).setDisabled(disabled)
  )];
}

async function publishEvent(client, event, count) {
  const channel = await client.channels.fetch(event.channel_id).catch(() => null);
  if (!channel?.isTextBased()) return false;
  const botMember = channel.guild?.members?.me;
  const permissions = botMember ? channel.permissionsFor(botMember) : null;
  if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.SendMessages) || !permissions.has(PermissionFlagsBits.EmbedLinks)) return false;
  const message = event.message_id ? await channel.messages.fetch(event.message_id).catch(() => null) : null;
  const payload = { embeds: [eventEmbed(event, count)], components: eventButtons(event.id, event.status !== "scheduled"), allowedMentions: { parse: [] } };
  if (message) {
    await message.edit(payload);
  } else {
    const sent = await channel.send(payload);
    try {
      const linked = await pool.query("UPDATE calendar_events SET message_id=$2,updated_at=NOW() WHERE id=$1 RETURNING id", [event.id, sent.id]);
      if (!linked.rowCount) throw new Error("No se pudo vincular el mensaje al evento.");
    } catch (error) {
      await sent.delete().catch(() => {});
      throw error;
    }
  }
  return true;
}

async function recordEvent(eventId, actorId, action, details = {}) {
  await pool.query("INSERT INTO calendar_event_logs(event_id,actor_id,action,details) VALUES($1,$2,$3,$4::jsonb)",
    [eventId, actorId || null, action, JSON.stringify(details)]);
}

async function createEvent(interaction) {
  if (!(await canManage(interaction))) return replyEmbed(interaction, { content: "Necesitas Administrador, Gestionar servidor o un rol autorizado en NEXUS CONTROL para gestionar eventos.", ephemeral: true });
  const settings = await getSettings(interaction.guildId);
  if (!settings?.enabled) return replyEmbed(interaction, { content: "El módulo Calendario está desactivado. Un administrador puede activarlo desde NEXUS CONTROL.", ephemeral: true });
  const premium = await isPremium(interaction.guildId);
  const title = interaction.options.getString("titulo", true).trim();
  if (title.length < 3) return replyEmbed(interaction, { content: "El título debe tener al menos 3 caracteres.", ephemeral: true });
  const startsAt = parseDate(interaction.options.getString("fecha", true));
  const duration = interaction.options.getInteger("duracion", true);
  const channel = interaction.options.getChannel("canal")
    || (settings.announcement_channel_id ? await interaction.guild.channels.fetch(settings.announcement_channel_id).catch(() => null) : null)
    || interaction.channel;
  const description = interaction.options.getString("descripcion") || "";
  const capacity = interaction.options.getInteger("aforo");
  if (!startsAt) return replyEmbed(interaction, { content: "La fecha no es válida o ya ha pasado. Usa ISO 8601 e incluye la zona horaria, por ejemplo 2026-12-20T19:00:00+01:00.", ephemeral: true });
  if (!channel?.isTextBased() || !channel.send) return replyEmbed(interaction, { content: "Selecciona un canal de texto donde el bot pueda publicar.", ephemeral: true });
  const botMember = interaction.guild.members.me;
  const permissions = botMember ? channel.permissionsFor(botMember) : null;
  if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.SendMessages) || !permissions.has(PermissionFlagsBits.EmbedLinks)) {
    return replyEmbed(interaction, { content: "El bot necesita ver el canal y tener permisos para enviar mensajes y embeds.", ephemeral: true });
  }

  const endsAt = new Date(startsAt.getTime() + duration * 60000);
  const limit = premium && settings.premium_options?.expanded_limit ? 25 : 3;
  const db = await pool.connect();
  let event;
  try {
    await db.query("BEGIN");
    await db.query("SELECT id FROM guilds WHERE id=$1 FOR UPDATE", [interaction.guildId]);
    const active = await db.query("SELECT COUNT(*)::int AS count FROM calendar_events WHERE guild_id=$1 AND status IN ('scheduled','started') AND ends_at>NOW()", [interaction.guildId]);
    if (active.rows[0].count >= limit) {
      await db.query("ROLLBACK");
      return replyEmbed(interaction, { content: premium ? "Este servidor ha alcanzado el límite de eventos activos." : "FREE permite hasta 3 eventos activos. PREMIUM amplía este límite.", ephemeral: true });
    }
    const inserted = await db.query("INSERT INTO calendar_events(guild_id,channel_id,title,description,starts_at,ends_at,created_by,capacity) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
      [interaction.guildId, channel.id, title, description, startsAt, endsAt, interaction.user.id, capacity]);
    event = inserted.rows[0];
    await db.query("INSERT INTO calendar_event_logs(event_id,actor_id,action,details) VALUES($1,$2,'created',$3::jsonb)",
      [event.id, interaction.user.id, JSON.stringify({ channel_id: channel.id, starts_at: startsAt.toISOString() })]);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    db.release();
  }
  try {
    if (!(await publishEvent(interaction.client, event, 0))) throw new Error("No se pudo acceder al canal del evento.");
  } catch (error) {
    await pool.query("DELETE FROM calendar_events WHERE id=$1", [event.id]).catch(() => {});
    throw error;
  }
  return replyEmbed(interaction, { content: "✅ Evento #" + event.id + " publicado en <#" + channel.id + ">.", ephemeral: true });
}

async function listEvents(interaction) {
  const result = await pool.query("SELECT e.*,COUNT(r.user_id)::int AS participants FROM calendar_events e LEFT JOIN calendar_event_rsvps r ON r.event_id=e.id WHERE e.guild_id=$1 AND e.status IN ('scheduled','started') AND e.ends_at>NOW() GROUP BY e.id ORDER BY e.starts_at LIMIT 15",
    [interaction.guildId]);
  if (!result.rowCount) return replyEmbed(interaction, { content: "No hay próximos eventos programados.", ephemeral: true });
  const embed = new EmbedBuilder().setColor(COLOR).setTitle("📅 Próximos eventos")
    .setDescription(result.rows.map(event =>
      "**#" + event.id + " · " + event.title + "**\n<t:" + Math.floor(new Date(event.starts_at).getTime() / 1000) + ":F> · " +
      event.participants + (event.capacity ? "/" + event.capacity : "") + " participantes · " + (event.status === "started" ? "En curso" : "Programado")
    ).join("\n\n").slice(0,4000))
    .setFooter({ text: "NEXUS BOT · Calendario y eventos" }).setTimestamp();
  return interaction.reply({ embeds: [embed], ephemeral: true, allowedMentions: { parse: [] } });
}

async function manageEvent(interaction, sub) {
  if (!(await canManage(interaction))) return replyEmbed(interaction, { content: "Necesitas permisos de administración o un rol autorizado en NEXUS CONTROL.", ephemeral: true });
  const id = interaction.options.getInteger("id", true);
  const found = await pool.query("SELECT * FROM calendar_events WHERE id=$1 AND guild_id=$2", [id, interaction.guildId]);
  const event = found.rows[0];
  if (!event) return replyEmbed(interaction, { content: "No existe ese evento en este servidor.", ephemeral: true });

  if (sub === "editar") {
    if (event.status !== "scheduled") return replyEmbed(interaction, { content: "Solo se pueden editar eventos que aún no han comenzado.", ephemeral: true });
    const titleValue = interaction.options.getString("titulo");
    const title = titleValue === null ? null : titleValue.trim();
    const description = interaction.options.getString("descripcion");
    const dateText = interaction.options.getString("fecha");
    const duration = interaction.options.getInteger("duracion");
    const startsAt = dateText ? parseDate(dateText) : new Date(event.starts_at);
    if (dateText && !startsAt) return replyEmbed(interaction, { content: "La nueva fecha no es válida o ya ha pasado. Usa ISO 8601 con zona horaria.", ephemeral: true });
    if (title !== null && title.length < 3) return replyEmbed(interaction, { content: "El título debe tener al menos 3 caracteres.", ephemeral: true });
    if (title === null && description === null && !dateText && !duration) return replyEmbed(interaction, { content: "Indica al menos un campo que quieras modificar.", ephemeral: true });
    const oldDuration = Math.round((new Date(event.ends_at) - new Date(event.starts_at)) / 60000);
    const endsAt = new Date(startsAt.getTime() + (duration || oldDuration) * 60000);
    const db = await pool.connect();
    let updated;
    try {
      await db.query("BEGIN");
      updated = await db.query("UPDATE calendar_events SET title=COALESCE($2,title),description=COALESCE($3,description),starts_at=$4,ends_at=$5,updated_at=NOW() WHERE id=$1 AND guild_id=$6 AND status='scheduled' RETURNING *",
        [id, title, description, startsAt, endsAt, interaction.guildId]);
      if (!updated.rowCount) {
        await db.query("ROLLBACK");
        return replyEmbed(interaction, { content: "El evento ha comenzado o se ha cerrado mientras lo editabas.", ephemeral: true });
      }
      await db.query("INSERT INTO calendar_event_logs(event_id,actor_id,action,details) VALUES($1,$2,'edited',$3::jsonb)",
        [id, interaction.user.id, JSON.stringify({ title, description, starts_at: startsAt.toISOString(), ends_at: endsAt.toISOString() })]);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { db.release(); }
    const refreshed = await publishEvent(interaction.client, updated.rows[0], await participantCount(id)).catch(() => false);
    return replyEmbed(interaction, { content: refreshed ? "✅ Evento #" + id + " actualizado." : "El evento se ha actualizado, pero no se pudo refrescar su embed. Comprueba los permisos del canal.", ephemeral: true });
  }

  if (sub === "cancelar") {
    if (event.status === "cancelled" || event.status === "completed") return replyEmbed(interaction, { content: "Este evento ya está cerrado.", ephemeral: true });
    const reason = interaction.options.getString("motivo") || "Sin motivo indicado";
    const db = await pool.connect();
    let updated;
    try {
      await db.query("BEGIN");
      updated = await db.query("UPDATE calendar_events SET status='cancelled',cancelled_at=NOW(),cancel_reason=$2,updated_at=NOW() WHERE id=$1 AND guild_id=$3 AND status IN ('scheduled','started') RETURNING *", [id, reason, interaction.guildId]);
      if (!updated.rowCount) {
        await db.query("ROLLBACK");
        return replyEmbed(interaction, { content: "El evento ya se ha cerrado y no puede cancelarse.", ephemeral: true });
      }
      await db.query("INSERT INTO calendar_event_logs(event_id,actor_id,action,details) VALUES($1,$2,'cancelled',$3::jsonb)", [id, interaction.user.id, JSON.stringify({ reason })]);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { db.release(); }
    const refreshed = await publishEvent(interaction.client, updated.rows[0], await participantCount(id)).catch(() => false);
    return replyEmbed(interaction, { content: refreshed ? "Evento #" + id + " cancelado. Motivo: " + reason : "El evento se ha cancelado, pero no se pudo refrescar su embed. Motivo: " + reason, ephemeral: true });
  }
}

async function handleRsvp(interaction, id, joining) {
  const settings = await getSettings(interaction.guildId);
  if (!settings?.enabled) return replyEmbed(interaction, { content: "El módulo Calendario está desactivado y no admite nuevas confirmaciones.", ephemeral: true });
  const db = await pool.connect();
  let changed = false;
  try {
    await db.query("BEGIN");
    const locked = await db.query("SELECT * FROM calendar_events WHERE id=$1 AND guild_id=$2 AND status='scheduled' AND starts_at>NOW() FOR UPDATE", [id, interaction.guildId]);
    const event = locked.rows[0];
    if (!event) {
      await db.query("ROLLBACK");
      return replyEmbed(interaction, { content: "Este evento ya no admite nuevas confirmaciones.", ephemeral: true });
    }
    if (joining) {
      if (event.capacity) {
        const current = await db.query("SELECT COUNT(*)::int AS count FROM calendar_event_rsvps WHERE event_id=$1", [id]);
        if (current.rows[0].count >= event.capacity) {
          await db.query("ROLLBACK");
          return replyEmbed(interaction, { content: "El aforo de este evento está completo.", ephemeral: true });
        }
      }
      const result = await db.query("INSERT INTO calendar_event_rsvps(event_id,guild_id,user_id) VALUES($1,$2,$3) ON CONFLICT(event_id,user_id) DO NOTHING RETURNING user_id", [id, interaction.guildId, interaction.user.id]);
      if (!result.rowCount) {
        await db.query("ROLLBACK");
        return replyEmbed(interaction, { content: "Ya has confirmado tu asistencia.", ephemeral: true });
      }
      await db.query("INSERT INTO calendar_event_logs(event_id,actor_id,action,details) VALUES($1,$2,'rsvp_joined','{}'::jsonb)", [id, interaction.user.id]);
    } else {
      const result = await db.query("DELETE FROM calendar_event_rsvps WHERE event_id=$1 AND user_id=$2 RETURNING user_id", [id, interaction.user.id]);
      if (!result.rowCount) {
        await db.query("ROLLBACK");
        return replyEmbed(interaction, { content: "No tenías una asistencia confirmada.", ephemeral: true });
      }
      await db.query("INSERT INTO calendar_event_logs(event_id,actor_id,action,details) VALUES($1,$2,'rsvp_left','{}'::jsonb)", [id, interaction.user.id]);
    }
    await db.query("COMMIT");
    changed = true;
  } catch (error) {
    await db.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { db.release(); }
  if (!changed) return;
  const current = (await pool.query("SELECT * FROM calendar_events WHERE id=$1 AND guild_id=$2", [id, interaction.guildId])).rows[0];
  const refreshed = current ? await publishEvent(interaction.client, current, await participantCount(id)).catch(() => false) : false;
  const message = joining ? "✅ Has confirmado tu asistencia." : "Has retirado tu confirmación.";
  return replyEmbed(interaction, { content: refreshed ? message : message + " No se pudo refrescar el embed del evento; el equipo puede comprobar los permisos del canal.", ephemeral: true });
}

export async function processCalendarEvents(client) {
  if (processingCalendarEvents) return 0;
  processingCalendarEvents = true;
  try {
  // Si el bot estuvo desconectado durante todo el evento, se finaliza sin anunciar un inicio atrasado.
  const missed = await pool.query(
    "UPDATE calendar_events SET status='completed',updated_at=NOW() WHERE status='scheduled' AND ends_at<=NOW() RETURNING *"
  );
  for (const event of missed.rows) {
    await recordEvent(event.id, null, "completed", { missed_while_offline: true }).catch(error => console.error("[CALENDARIO] No se pudo registrar el cierre:", error));
  }

  // Solo se inicia un evento cuando el canal y los permisos están disponibles; si no, se reintentará.
  const due = await pool.query("SELECT * FROM calendar_events WHERE status='scheduled' AND starts_at<=NOW() AND ends_at>NOW() ORDER BY starts_at LIMIT 50");
  for (const event of due.rows) {
    try {
      const channel = await client.channels.fetch(event.channel_id).catch(() => null);
      const botMember = channel?.guild?.members?.me;
      const permissions = channel?.isTextBased() && botMember ? channel.permissionsFor(botMember) : null;
      if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.SendMessages) || !permissions.has(PermissionFlagsBits.EmbedLinks)) continue;
      const updated = await pool.query(
        "UPDATE calendar_events SET status='started',started_at=COALESCE(started_at,NOW()),updated_at=NOW() WHERE id=$1 AND status='scheduled' RETURNING *",
        [event.id]
      );
      if (!updated.rowCount) continue;
      await recordEvent(event.id, null, "started", {});
    } catch (error) {
      console.error("[CALENDARIO] Error iniciando el evento #" + event.id + ":", error);
    }
  }

  // Reintenta actualizar el embed principal hasta confirmar el cambio de estado.
  const startedPending = await pool.query("SELECT * FROM calendar_events WHERE status='started' AND started_message_updated_at IS NULL ORDER BY starts_at LIMIT 100");
  for (const event of startedPending.rows) {
    try {
      const count = await participantCount(event.id);
      if (await publishEvent(client, event, count)) {
        await pool.query("UPDATE calendar_events SET started_message_updated_at=NOW() WHERE id=$1 AND started_message_updated_at IS NULL", [event.id]);
      }
    } catch (error) {
      console.error("[CALENDARIO] Error actualizando el evento iniciado #" + event.id + ":", error);
    }
  }

  // El anuncio de inicio también se reintenta si el canal no estaba disponible.
  const announcements = await pool.query("SELECT * FROM calendar_events WHERE status='started' AND start_announcement_sent_at IS NULL AND ends_at>NOW() ORDER BY starts_at LIMIT 100");
  for (const event of announcements.rows) {
    try {
      const channel = await client.channels.fetch(event.channel_id).catch(() => null);
      const botMember = channel?.guild?.members?.me;
      const permissions = channel?.isTextBased() && botMember ? channel.permissionsFor(botMember) : null;
      if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.SendMessages) || !permissions.has(PermissionFlagsBits.EmbedLinks)) continue;
      const count = await participantCount(event.id);
      await channel.send({
        embeds: [new EmbedBuilder().setColor(COLOR).setTitle("🚀 El evento ha comenzado")
          .setDescription("**" + event.title + "** ya está en marcha.\nParticipantes confirmados: **" + count + "**.")
          .setTimestamp().setFooter({ text: "NEXUS BOT · Calendario y eventos" })],
        allowedMentions: { parse: [] }
      });
      await pool.query("UPDATE calendar_events SET start_announcement_sent_at=NOW() WHERE id=$1 AND start_announcement_sent_at IS NULL", [event.id]);
    } catch (error) {
      console.error("[CALENDARIO] Error enviando el anuncio de inicio #" + event.id + ":", error);
    }
  }

  const reminders = await pool.query("SELECT e.*,s.premium_options FROM calendar_events e LEFT JOIN calendar_settings s ON s.guild_id=e.guild_id WHERE e.status='scheduled' AND e.reminder_sent_at IS NULL AND e.starts_at>NOW() AND e.starts_at<=NOW()+INTERVAL '24 hours' ORDER BY e.starts_at LIMIT 100");
  for (const event of reminders.rows) {
    try {
      const premium = await isPremium(event.guild_id);
      const options = event.premium_options || {};
      const reminderMinutes = premium && options.custom_reminder ? Math.max(15, Math.min(1440, Number(options.reminder_minutes) || 60)) : 15;
      const remaining = new Date(event.starts_at).getTime() - Date.now();
      if (remaining > reminderMinutes * 60000) continue;
      const channel = await client.channels.fetch(event.channel_id).catch(() => null);
      const botMember = channel?.guild?.members?.me;
      const permissions = channel?.isTextBased() && botMember ? channel.permissionsFor(botMember) : null;
      if (!permissions?.has(PermissionFlagsBits.ViewChannel) || !permissions.has(PermissionFlagsBits.SendMessages) || !permissions.has(PermissionFlagsBits.EmbedLinks)) continue;
      await channel.send({
        embeds: [new EmbedBuilder().setColor(COLOR).setTitle("⏰ Recordatorio de evento")
          .setDescription("**" + event.title + "** comienza <t:" + Math.floor(new Date(event.starts_at).getTime() / 1000) + ":R>.")
          .setTimestamp().setFooter({ text: "NEXUS BOT · Calendario y eventos" })],
        allowedMentions: { parse: [] }
      });
      await pool.query("UPDATE calendar_events SET reminder_sent_at=NOW(),updated_at=NOW() WHERE id=$1 AND reminder_sent_at IS NULL", [event.id]);
    } catch (error) {
      console.error("[CALENDARIO] Error enviando recordatorio del evento #" + event.id + ":", error);
    }
  }

  const completed = await pool.query(
    "UPDATE calendar_events SET status='completed',updated_at=NOW() WHERE status='started' AND ends_at<=NOW() RETURNING *"
  );
  for (const event of completed.rows) {
    await recordEvent(event.id, null, "completed", {}).catch(error => console.error("[CALENDARIO] No se pudo registrar el cierre:", error));
  }

  const completedPending = await pool.query("SELECT * FROM calendar_events WHERE status='completed' AND completed_message_updated_at IS NULL ORDER BY ends_at LIMIT 100");
  for (const event of completedPending.rows) {
    try {
      const count = await participantCount(event.id);
      if (await publishEvent(client, event, count)) {
        await pool.query("UPDATE calendar_events SET completed_message_updated_at=NOW() WHERE id=$1 AND completed_message_updated_at IS NULL", [event.id]);
      }
    } catch (error) {
      console.error("[CALENDARIO] Error actualizando el evento finalizado #" + event.id + ":", error);
    }
  }
  } finally {
    processingCalendarEvents = false;
  }
}
export async function handleCalendarInteraction(interaction) {
  try {
    if (interaction.isButton() && interaction.customId.startsWith("calendar:")) {
      const [, action, rawId] = interaction.customId.split(":");
      const id = Number(rawId);
      if (!Number.isSafeInteger(id) || id <= 0 || !interaction.inGuild() || !["join","leave"].includes(action)) return replyEmbed(interaction, { content: "No se pudo identificar este evento.", ephemeral: true });
      return handleRsvp(interaction, id, action === "join");
    }
    if (!interaction.isChatInputCommand() || interaction.commandName !== "evento" || !interaction.inGuild()) return;
    const sub = interaction.options.getSubcommand();
    if (sub === "crear") return createEvent(interaction);
    if (sub === "listar") return listEvents(interaction);
    return manageEvent(interaction, sub);
  } catch (error) {
    console.error("[CALENDARIO] Error procesando interacción:", error);
    return replyEmbed(interaction, { content: "No se pudo completar la operación de Calendario. Inténtalo de nuevo más tarde.", ephemeral: true }).catch(() => {});
  }
}
