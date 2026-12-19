import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder,
  SlashCommandBuilder, PermissionFlagsBits
} from "discord.js";
import { randomInt } from "node:crypto";
import { pool } from "../database/database.js";

const COLOR = 0x5865f2;
const PREMIUM_STATUS = "premium_permanent";
const MAX_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

const replyEmbed = (title, description, color = COLOR) => ({
  embeds: [new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setTimestamp()],
  ephemeral: true
});

export const giveawaysCommandDefinitions = [
  new SlashCommandBuilder().setName("sorteo").setDescription("Crea y administra sorteos de este servidor.")
    .addSubcommand(sub => sub.setName("crear").setDescription("Publica un sorteo nuevo.")
      .addStringOption(o => o.setName("premio").setDescription("Premio del sorteo.").setMaxLength(200).setRequired(true))
      .addIntegerOption(o => o.setName("duracion").setDescription("Duración en minutos (1 a 43200).").setMinValue(1).setMaxValue(43200).setRequired(true))
      .addIntegerOption(o => o.setName("ganadores").setDescription("Número de ganadores (1 a 10).").setMinValue(1).setMaxValue(10).setRequired(false))
      .addChannelOption(o => o.setName("canal").setDescription("Canal donde se publicará.").setRequired(false))
      .addStringOption(o => o.setName("descripcion").setDescription("Detalles y condiciones públicas.").setMaxLength(1000).setRequired(false))
      .addRoleOption(o => o.setName("rol_requerido").setDescription("Rol necesario para participar (PREMIUM).").setRequired(false))
      .addIntegerOption(o => o.setName("antiguedad_cuenta").setDescription("Antigüedad mínima de cuenta en días (PREMIUM).").setMinValue(1).setMaxValue(3650).setRequired(false))
      .addIntegerOption(o => o.setName("antiguedad_servidor").setDescription("Antigüedad mínima en el servidor en días (PREMIUM).").setMinValue(1).setMaxValue(3650).setRequired(false)))
    .addSubcommand(sub => sub.setName("editar").setDescription("Edita un sorteo activo.")
      .addIntegerOption(o => o.setName("id").setDescription("ID del sorteo.").setRequired(true))
      .addStringOption(o => o.setName("premio").setDescription("Nuevo premio.").setMaxLength(200))
      .addStringOption(o => o.setName("descripcion").setDescription("Nueva descripción.").setMaxLength(1000))
      .addIntegerOption(o => o.setName("duracion_extra").setDescription("Minutos que se añadirán al plazo actual.").setMinValue(1).setMaxValue(43200)))
    .addSubcommand(sub => sub.setName("cancelar").setDescription("Cancela un sorteo activo.")
      .addIntegerOption(o => o.setName("id").setDescription("ID del sorteo.").setRequired(true))
      .addStringOption(o => o.setName("motivo").setDescription("Motivo de cancelación.").setMaxLength(300)))
    .addSubcommand(sub => sub.setName("reroll").setDescription("Vuelve a elegir un ganador sin repetir ganadores anteriores.")
      .addIntegerOption(o => o.setName("id").setDescription("ID del sorteo.").setRequired(true))
      .addIntegerOption(o => o.setName("ganadores").setDescription("Cantidad de nuevos ganadores.").setMinValue(1).setMaxValue(10)))
    .addSubcommand(sub => sub.setName("activos").setDescription("Consulta los sorteos activos de este servidor."))
    .toJSON()
];

async function isPremium(guildId) {
  const result = await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1", [guildId]);
  return result.rows[0]?.premium_status === PREMIUM_STATUS;
}

async function canManage(interaction) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)
    || interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  const settings = await pool.query("SELECT staff_role_ids FROM giveaways_settings WHERE guild_id=$1", [interaction.guildId]);
  const roles = Array.isArray(settings.rows[0]?.staff_role_ids) ? settings.rows[0].staff_role_ids : [];
  return roles.some(roleId => interaction.member?.roles?.cache?.has(roleId));
}
async function getGiveawaySettings(guildId) {
  const result = await pool.query("SELECT * FROM giveaways_settings WHERE guild_id=$1", [guildId]);
  return result.rows[0] || null;
}

function giveawayEmbed(row, participantCount = 0, closed = false) {
  const embed = new EmbedBuilder().setColor(closed ? 0x2ecc71 : COLOR)
    .setTitle(row.status === "cancelled" ? "🚫 Sorteo cancelado" : (closed ? "🎉 Sorteo finalizado" : "🎁 " + row.prize))
    .setDescription([
      row.description || "¡Participa pulsando el botón de abajo!",
      "",
      "**Premio:** " + row.prize,
      "**Ganadores:** " + row.winner_count,
      "**Participantes:** " + participantCount,
      row.status === "cancelled" ? "**Estado:** Cancelado" : (closed ? "**Estado:** Finalizado" : "**Finaliza:** <t:" + Math.floor(new Date(row.ends_at).getTime() / 1000) + ":R>"),
      "**ID del sorteo:** #" + row.id
    ].join("\n"));
  if (closed) {
    const winners = Array.isArray(row.winners) ? row.winners : [];
    embed.addFields({ name: winners.length ? "Ganadores" : "Resultado", value: winners.length ? winners.map(id => "<@" + id + ">").join("\n") : "No hubo participantes." });
  }
  return embed.setFooter({ text: "NEXUS BOT · Sorteos" }).setTimestamp();
}

function giveawayButtons(id, disabled = false) {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("giveaway:enter:" + id).setLabel("Participar").setEmoji("🎉").setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId("giveaway:leave:" + id).setLabel("Retirarme").setStyle(ButtonStyle.Secondary).setDisabled(disabled)
  )];
}

async function publishGiveaway(client, row, count, closed = false) {
  const channel = await client.channels.fetch(row.channel_id).catch(() => null);
  if (!channel?.isTextBased()) return false;
  const message = row.message_id ? await channel.messages.fetch(row.message_id).catch(() => null) : null;
  const payload = { embeds: [giveawayEmbed(row, count, closed)], components: giveawayButtons(row.id, closed) };
  if (message) await message.edit(payload);
  else {
    const sent = await channel.send(payload);
    await pool.query("UPDATE giveaways SET message_id=$2,updated_at=NOW() WHERE id=$1", [row.id, sent.id]);
  }
  return true;
}

async function recordEvent(giveawayId, actorId, type, details = {}) {
  await pool.query("INSERT INTO giveaway_events(giveaway_id,actor_id,event_type,details) VALUES($1,$2,$3,$4::jsonb)",
    [giveawayId, actorId || null, type, JSON.stringify(details)]);
}

async function createGiveaway(interaction) {
  if (!(await canManage(interaction))) return interaction.reply(replyEmbed("⛔ Permisos insuficientes", "Necesitas Administrador, Gestionar servidor o un rol autorizado en NEXUS CONTROL para administrar sorteos."));
  const settings = await getGiveawaySettings(interaction.guildId);
  if (settings && !settings.enabled) return interaction.reply(replyEmbed("Sorteos desactivados", "Un administrador debe activar el módulo Sorteos desde NEXUS CONTROL."));
  const premium = await isPremium(interaction.guildId);
  const prize = interaction.options.getString("premio", true).trim();
  const duration = interaction.options.getInteger("duracion", true);
  const winnerCount = interaction.options.getInteger("ganadores") || 1;
  const channel = interaction.options.getChannel("canal") || (settings?.announcement_channel_id ? await interaction.guild.channels.fetch(settings.announcement_channel_id).catch(() => null) : null) || interaction.channel;
  const description = interaction.options.getString("descripcion") || "";
  const requiredRole = interaction.options.getRole("rol_requerido");
  const minAccountAge = interaction.options.getInteger("antiguedad_cuenta") || 0;
  const minServerAge = interaction.options.getInteger("antiguedad_servidor") || 0;
  if (!channel?.isTextBased() || !channel.send) return interaction.reply(replyEmbed("Canal no válido", "Selecciona un canal de texto donde el bot pueda publicar."));
  if (duration * 60000 > MAX_DURATION_MS) return interaction.reply(replyEmbed("Duración no válida", "La duración máxima es de 30 días."));
  if ((!premium && (winnerCount > 3 || requiredRole || minAccountAge || minServerAge))
    || (premium && winnerCount > 3 && !settings?.premium_options?.multiple_winners)
    || (premium && (requiredRole || minAccountAge || minServerAge) && !settings?.premium_options?.custom_requirements)) {
    return interaction.reply(replyEmbed("Función PREMIUM", "FREE permite hasta 3 ganadores. Las opciones avanzadas de ganadores y requisitos personalizados deben activarse en NEXUS CONTROL y requieren PREMIUM permanente."));
  }
  const active = await pool.query("SELECT COUNT(*)::int AS count FROM giveaways WHERE guild_id=$1 AND status='active'", [interaction.guildId]);
  const activeLimit = premium && settings?.premium_options?.expanded_active_limit ? 25 : 1;
  if (active.rows[0].count >= activeLimit) {
    return interaction.reply(replyEmbed("Límite de sorteos activos", premium ? "Este servidor ha alcanzado el límite de 25 sorteos activos." : "FREE permite un sorteo activo a la vez. PREMIUM amplía este límite."));
  }
  const endsAt = new Date(Date.now() + duration * 60000);
  const inserted = await pool.query(
    `INSERT INTO giveaways(guild_id,channel_id,prize,description,winner_count,ends_at,created_by,required_role_id,min_account_age_days,min_server_age_days)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [interaction.guildId, channel.id, prize, description, winnerCount, endsAt, interaction.user.id, requiredRole?.id || null, minAccountAge, minServerAge]
  );
  const row = inserted.rows[0];
  try {
    await publishGiveaway(interaction.client, row, 0, false);
  } catch (error) {
    await pool.query("DELETE FROM giveaways WHERE id=$1", [row.id]);
    throw error;
  }
  await recordEvent(row.id, interaction.user.id, "created", { channel_id: channel.id, ends_at: endsAt.toISOString() });
  return interaction.reply(replyEmbed("✅ Sorteo publicado", "El sorteo **#" + row.id + "** ya está publicado en <#" + channel.id + ">."));
}

async function updateGiveawayMessage(client, id) {
  const result = await pool.query(
    `SELECT g.*,COUNT(e.user_id)::int AS participant_count
     FROM giveaways g LEFT JOIN giveaway_entries e ON e.giveaway_id=g.id
     WHERE g.id=$1 GROUP BY g.id`, [id]);
  const row = result.rows[0];
  if (row) await publishGiveaway(client, row, row.participant_count, row.status !== "active");
}

async function handleEntry(interaction, id, joining) {
  const result = await pool.query("SELECT * FROM giveaways WHERE id=$1 AND guild_id=$2", [id, interaction.guildId]);
  const row = result.rows[0];
  if (!row || row.status !== "active" || new Date(row.ends_at).getTime() <= Date.now()) {
    return interaction.reply(replyEmbed("Sorteo cerrado", "Este sorteo ya no admite participaciones."));
  }
  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  if (!member) return interaction.reply(replyEmbed("No se pudo verificar tu participación", "Vuelve a intentarlo en unos instantes."));
  if (row.required_role_id && !member.roles.cache.has(row.required_role_id)) {
    return interaction.reply(replyEmbed("No cumples los requisitos", "Necesitas el rol <@&" + row.required_role_id + "> para participar."));
  }
  const accountAge = (Date.now() - interaction.user.createdTimestamp) / 86400000;
  const serverAge = (Date.now() - member.joinedTimestamp) / 86400000;
  if (accountAge < Number(row.min_account_age_days) || serverAge < Number(row.min_server_age_days)) {
    return interaction.reply(replyEmbed("No cumples los requisitos", "Tu cuenta o tu permanencia en este servidor todavía no alcanza la antigüedad mínima."));
  }
  if (joining) {
    const inserted = await pool.query(
      "INSERT INTO giveaway_entries(giveaway_id,guild_id,user_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING user_id",
      [id, interaction.guildId, interaction.user.id]);
    if (!inserted.rowCount) return interaction.reply(replyEmbed("Ya estás participando", "Tu participación ya está registrada."));
    await recordEvent(id, interaction.user.id, "entered");
  } else {
    const deleted = await pool.query("DELETE FROM giveaway_entries WHERE giveaway_id=$1 AND user_id=$2 RETURNING user_id", [id, interaction.user.id]);
    if (!deleted.rowCount) return interaction.reply(replyEmbed("No estabas participando", "No hay ninguna participación tuya que retirar."));
    await recordEvent(id, interaction.user.id, "left");
  }
  await updateGiveawayMessage(interaction.client, id);
  return interaction.reply(replyEmbed(joining ? "🎉 ¡Participación registrada!" : "Participación retirada", joining ? "Ya estás dentro del sorteo **#" + id + "**." : "Has retirado tu participación del sorteo **#" + id + "**."));
}

async function chooseWinners(giveawayId, requestedCount, actorId, reroll = false) {
  const result = await pool.query(
    "SELECT g.*,e.user_id FROM giveaways g LEFT JOIN giveaway_entries e ON e.giveaway_id=g.id WHERE g.id=$1 GROUP BY g.id,e.user_id",
    [giveawayId]);
  if (!result.rowCount) return null;
  const row = result.rows[0];
  const entrants = [...new Set(result.rows.map(item => item.user_id).filter(Boolean))];
  const previous = Array.isArray(row.previous_winners) ? row.previous_winners : [];
  const oldWinners = Array.isArray(row.winners) ? row.winners : [];
  const excluded = new Set(reroll ? [...previous, ...oldWinners] : []);
  const eligible = entrants.filter(id => !excluded.has(id));
  const count = Math.min(requestedCount || Number(row.winner_count), eligible.length);
  const winners = [];
  const poolCopy = [...eligible];
  for (let i = 0; i < count; i++) winners.push(poolCopy.splice(randomInt(poolCopy.length), 1)[0]);
  const nextPrevious = reroll ? [...previous, ...oldWinners] : previous;
  await pool.query(
    "UPDATE giveaways SET status=$2,winners=$3::jsonb,previous_winners=$4::jsonb,closed_at=CASE WHEN $2='completed' THEN NOW() ELSE closed_at END,updated_at=NOW() WHERE id=$1",
    [giveawayId, reroll ? (winners.length ? "completed" : row.status) : (winners.length ? "completed" : "no_entries"), JSON.stringify(winners), JSON.stringify(nextPrevious)]);
  await recordEvent(giveawayId, actorId, reroll ? "reroll" : "closed", { winners, eligible_count: eligible.length });
  return { ...row, winners, previous_winners: nextPrevious, status: reroll ? (winners.length ? "completed" : row.status) : (winners.length ? "completed" : "no_entries") };
}

export async function processDueGiveaways(client) {
  const due = await pool.query("SELECT id FROM giveaways WHERE status='active' AND ends_at<=NOW() ORDER BY ends_at LIMIT 50");
  for (const item of due.rows) {
    try {
      const row = await chooseWinners(item.id, null, null, false);
      if (row) {
        const count = await pool.query("SELECT COUNT(*)::int AS count FROM giveaway_entries WHERE giveaway_id=$1", [item.id]);
        await publishGiveaway(client, row, count.rows[0].count, true);
      }
    } catch (error) {
      console.error("[SORTEOS] No se pudo cerrar el sorteo #" + item.id + ":", error);
    }
  }
}

async function manageGiveaway(interaction, sub) {
  if (!(await canManage(interaction))) return interaction.reply(replyEmbed("⛔ Permisos insuficientes", "Necesitas Administrador, Gestionar servidor o un rol autorizado en NEXUS CONTROL para administrar sorteos."));
  const id = interaction.options.getInteger("id");
  const found = await pool.query("SELECT * FROM giveaways WHERE id=$1 AND guild_id=$2", [id, interaction.guildId]);
  const row = found.rows[0];
  if (!row) return interaction.reply(replyEmbed("Sorteo no encontrado", "No existe ese sorteo en este servidor."));
  if (sub === "editar") {
    if (row.status !== "active") return interaction.reply(replyEmbed("Sorteo cerrado", "Solo puedes editar sorteos activos."));
    const prize = interaction.options.getString("premio");
    const description = interaction.options.getString("descripcion");
    const extra = interaction.options.getInteger("duracion_extra");
    const changes = [];
    if (prize) { await pool.query("UPDATE giveaways SET prize=$2 WHERE id=$1", [id, prize]); changes.push("premio"); }
    if (description !== null) { await pool.query("UPDATE giveaways SET description=$2 WHERE id=$1", [id, description]); changes.push("descripción"); }
    if (extra) { await pool.query("UPDATE giveaways SET ends_at=ends_at+($2 * INTERVAL '1 minute') WHERE id=$1", [id, extra]); changes.push("plazo"); }
    if (!changes.length) return interaction.reply(replyEmbed("Sin cambios", "Indica al menos un campo que quieras modificar."));
    await recordEvent(id, interaction.user.id, "edited", { changes });
    await updateGiveawayMessage(interaction.client, id);
    return interaction.reply(replyEmbed("✅ Sorteo actualizado", "Se han actualizado: " + changes.join(", ") + "."));
  }
  if (sub === "cancelar") {
    if (row.status !== "active") return interaction.reply(replyEmbed("Sorteo cerrado", "Este sorteo ya no está activo."));
    const reason = interaction.options.getString("motivo") || "Sin motivo indicado";
    await pool.query("UPDATE giveaways SET status='cancelled',closed_at=NOW(),updated_at=NOW() WHERE id=$1", [id]);
    await recordEvent(id, interaction.user.id, "cancelled", { reason });
    await updateGiveawayMessage(interaction.client, id);
    return interaction.reply(replyEmbed("Sorteo cancelado", "El sorteo **#" + id + "** se ha cancelado. Motivo: " + reason, 0xe74c3c));
  }
  if (sub === "reroll") {
    if (!["completed","no_entries"].includes(row.status)) return interaction.reply(replyEmbed("Sorteo no finalizado", "Solo puedes repetir la selección cuando el sorteo ya ha terminado."));
    const count = interaction.options.getInteger("ganadores") || Number(row.winner_count);
    const result = await chooseWinners(id, count, interaction.user.id, true);
    const winners = result?.winners || [];
    const channel = await interaction.client.channels.fetch(row.channel_id).catch(() => null);
    if (channel?.isTextBased()) await channel.send({ embeds: [new EmbedBuilder().setColor(0x2ecc71).setTitle("🔄 Nuevo resultado del sorteo #" + id)
      .setDescription(winners.length ? winners.map(userId => "<@" + userId + ">").join("\n") : "No quedan participantes elegibles para un nuevo ganador.")
      .setFooter({ text: "NEXUS BOT · Sorteos" }).setTimestamp()], allowedMentions: { users: winners } });
    return interaction.reply(replyEmbed("✅ Nuevo resultado publicado", winners.length ? "Se han elegido " + winners.length + " nuevo(s) ganador(es)." : "No quedan participantes elegibles."));
  }
}

async function listActive(interaction) {
  const result = await pool.query("SELECT id,prize,ends_at,winner_count FROM giveaways WHERE guild_id=$1 AND status='active' ORDER BY ends_at LIMIT 20", [interaction.guildId]);
  const embed = new EmbedBuilder().setColor(COLOR).setTitle("🎁 Sorteos activos")
    .setDescription(result.rowCount ? result.rows.map(row => "**#" + row.id + "** · " + row.prize + " · " + row.winner_count + " ganador(es) · <t:" + Math.floor(new Date(row.ends_at).getTime()/1000) + ":R>").join("\n") : "No hay sorteos activos.");
  return interaction.reply({ embeds: [embed], ephemeral: true });
}

export async function handleGiveawaysInteraction(interaction) {
  try {
    if (interaction.isButton() && interaction.customId.startsWith("giveaway:")) {
      const [, action, rawId] = interaction.customId.split(":");
      const id = Number(rawId);
      if (!Number.isSafeInteger(id) || id <= 0) return interaction.reply(replyEmbed("Sorteo no válido", "No se pudo identificar este sorteo."));
      return handleEntry(interaction, id, action === "enter");
    }
    if (!interaction.isChatInputCommand() || interaction.commandName !== "sorteo" || !interaction.inGuild()) return;
    const sub = interaction.options.getSubcommand();
    if (sub === "crear") return createGiveaway(interaction);
    if (sub === "activos") return listActive(interaction);
    return manageGiveaway(interaction, sub);
  } catch (error) {
    console.error("[SORTEOS] Error procesando interacción:", error);
    const payload = replyEmbed("No se pudo completar la operación", "Ha ocurrido un error al gestionar el sorteo. Inténtalo de nuevo más tarde.", 0xe74c3c);
    if (interaction.replied || interaction.deferred) return interaction.followUp(payload).catch(() => {});
    return interaction.reply(payload).catch(() => {});
  }
}
