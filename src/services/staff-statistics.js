import { EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { isPermanentPremium } from "./antispam.js";

const configurations = new Map();

export function replaceStaffStatisticsConfigurations(items) {
  configurations.clear();
  for (const item of Array.isArray(items) ? items : []) {
    if (!/^\d{17,20}$/.test(item?.guildId || "") || !item?.config || !Number.isFinite(new Date(item.updatedAt).getTime())) continue;
    configurations.set(item.guildId, { enabled: item.config.enabled === true, staffRoleIds: Array.isArray(item.config.staff_role_ids) ? item.config.staff_role_ids.filter(id => /^\d{17,20}$/.test(id)).slice(0, 30) : [] });
  }
}

const PERIODS = [
  { name: "7 días", value: "7" },
  { name: "30 días", value: "30" },
  { name: "90 días", value: "90" },
  { name: "365 días", value: "365" }
];

export const staffStatisticsCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("staffstats")
    .setDescription("Consulta la actividad y el rendimiento del equipo de staff.")
    .addSubcommand(sub => sub.setName("resumen").setDescription("Resumen general de actividad del staff.")
      .addStringOption(option => option.setName("periodo").setDescription("Periodo que quieres consultar.")
        .addChoices(...PERIODS)))
    .addSubcommand(sub => sub.setName("mi_actividad").setDescription("Consulta tu actividad como miembro del staff.")
      .addStringOption(option => option.setName("periodo").setDescription("Periodo que quieres consultar.")
        .addChoices(...PERIODS)))
    .addSubcommand(sub => sub.setName("ranking").setDescription("Clasificación de actividad del equipo.")
      .addStringOption(option => option.setName("periodo").setDescription("Periodo que quieres consultar.")
        .addChoices(...PERIODS)))
    .toJSON()
];

function canViewStatistics(interaction, config) {
  const permissions = interaction.memberPermissions;
  const roles = interaction.member?.roles?.cache ? [...interaction.member.roles.cache.keys()] : Array.isArray(interaction.member?.roles) ? interaction.member.roles : [];
  return Boolean(
    config.staffRoleIds.some(id => roles.includes(id)) ||
    interaction.guild?.ownerId === interaction.user.id ||
    permissions?.has(PermissionFlagsBits.Administrator) ||
    permissions?.has(PermissionFlagsBits.ManageGuild) ||
    permissions?.has(PermissionFlagsBits.ModerateMembers) ||
    permissions?.has(PermissionFlagsBits.ManageMessages)
  );
}

async function getActivityRows(guildId, days) {
  const result = await pool.query(`
    WITH staff_events AS (
      SELECT moderator_id AS actor_id, 'moderation'::text AS category
      FROM moderation_actions
      WHERE guild_id = $1 AND created_at >= NOW() - ($2::text || ' days')::interval
      UNION ALL
      SELECT te.actor_id, 'tickets'::text
      FROM ticket_events te
      JOIN tickets t ON t.id = te.ticket_id
      WHERE t.guild_id = $1
        AND te.actor_id IS NOT NULL
        AND te.event_type IN ('claimed','closed')
        AND COALESCE((te.details->>'automatic')::boolean, FALSE) = FALSE
        AND te.created_at >= NOW() - ($2::text || ' days')::interval
      UNION ALL
      SELECT e.actor_id, 'reports'::text
      FROM member_report_events e
      JOIN member_reports r ON r.id = e.report_id
      WHERE r.guild_id = $1 AND e.actor_id IS NOT NULL
        AND e.event_type IN ('claimed','resolved','dismissed')
        AND e.created_at >= NOW() - ($2::text || ' days')::interval
      UNION ALL
      SELECT e.actor_id, 'applications'::text
      FROM application_events e
      JOIN applications a ON a.id = e.application_id
      WHERE a.guild_id = $1 AND e.actor_id IS NOT NULL
        AND e.event_type IN ('claimed','interview','accepted','rejected','closed')
        AND e.created_at >= NOW() - ($2::text || ' days')::interval
    )
    SELECT actor_id,
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE category='moderation')::int AS moderation,
      COUNT(*) FILTER (WHERE category='tickets')::int AS tickets,
      COUNT(*) FILTER (WHERE category='reports')::int AS reports,
      COUNT(*) FILTER (WHERE category='applications')::int AS applications
    FROM staff_events
    GROUP BY actor_id
    ORDER BY total DESC, actor_id ASC
  `, [guildId, String(days)]);
  return result.rows;
}

function statsEmbed(title, description, color = 0x397de8) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description)
    .setFooter({ text: "NEXUS BOT · Estadísticas del staff" }).setTimestamp();
}

function rowText(row, index) {
  return `**${index + 1}.** <@${row.actor_id}> — **${row.total}** acciones\nModeración: ${row.moderation} · Tickets: ${row.tickets} · Reportes: ${row.reports} · Postulaciones: ${row.applications}`;
}

export async function handleStaffStatisticsInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "staffstats") return;
  if (!interaction.guildId) {
    await interaction.reply({ embeds: [statsEmbed("Servidor requerido", "Este comando solo está disponible dentro de un servidor.", 0xe05252)], ephemeral: true });
    return;
  }
  const config = configurations.get(interaction.guildId) || { enabled: true, staffRoleIds: [] };
  if (!config.enabled) {\n    await interaction.reply({ embeds: [statsEmbed("Módulo desactivado", "Activa Estadísticas del staff desde NEXUS CONTROL.", 0xe0a12b)], ephemeral: true });\n    return;\n  }\n  if (!canViewStatistics(interaction, config)) {
    await interaction.reply({ embeds: [statsEmbed("Acceso restringido", "Necesitas ser propietario, administrador o disponer de permisos de gestión/moderación para consultar estas estadísticas.", 0xe05252)], ephemeral: true });
    return;
  }
  await interaction.deferReply({ ephemeral: true });
  try {
    const premium = await isPermanentPremium(interaction.guildId);
    const subcommand = interaction.options.getSubcommand();
    const requestedDays = Number(interaction.options.getString("periodo") || "7");
    if (![7, 30, 90, 365].includes(requestedDays)) throw new Error("Periodo no válido.");
    if (!premium && (requestedDays !== 7 || subcommand === "ranking")) {
      await interaction.editReply({ embeds: [statsEmbed("Función PREMIUM", "El resumen de 7 días está disponible en FREE. Los periodos ampliados y el ranking del equipo forman parte de NEXUS BOT PREMIUM.", 0xe0a12b)] });
      return;
    }
    const days = premium ? requestedDays : 7;
    const rows = await getActivityRows(interaction.guildId, days);
    const total = rows.reduce((sum, row) => sum + Number(row.total), 0);
    const periodLabel = days === 365 ? "365 días" : `${days} días`;
    if (subcommand === "mi_actividad") {
      const own = rows.find(row => row.actor_id === interaction.user.id);
      const data = own || { total: 0, moderation: 0, tickets: 0, reports: 0, applications: 0 };
      const embed = statsEmbed("📊 Tu actividad de staff", `Actividad registrada durante los últimos **${periodLabel}**.`)
        .addFields(
          { name: "Acciones registradas", value: String(data.total), inline: true },
          { name: "Moderación", value: String(data.moderation), inline: true },
          { name: "Tickets", value: String(data.tickets), inline: true },
          { name: "Reportes", value: String(data.reports), inline: true },
          { name: "Postulaciones", value: String(data.applications), inline: true }
        );
      await interaction.editReply({ embeds: [embed] });
      return;
    }
    if (subcommand === "ranking") {
      const description = rows.length ? rows.slice(0, 10).map(rowText).join("\n\n") : "Todavía no hay actividad registrada en este periodo.";
      await interaction.editReply({ embeds: [statsEmbed(`🏆 Ranking del staff · ${periodLabel}`, description).addFields({ name: "Acciones del equipo", value: String(total), inline: true }, { name: "Miembros activos", value: String(rows.length), inline: true })] });
      return;
    }
    const categories = rows.reduce((sum, row) => ({
      moderation: sum.moderation + Number(row.moderation),
      tickets: sum.tickets + Number(row.tickets),
      reports: sum.reports + Number(row.reports),
      applications: sum.applications + Number(row.applications)
    }), { moderation: 0, tickets: 0, reports: 0, applications: 0 });
    const embed = statsEmbed(`📈 Resumen del staff · ${periodLabel}`, "Actividad contabilizada a partir de acciones registradas por los módulos de NEXUS BOT.")
      .addFields(
        { name: "Acciones totales", value: String(total), inline: true },
        { name: "Staff activo", value: String(rows.length), inline: true },
        { name: "Moderación", value: String(categories.moderation), inline: true },
        { name: "Tickets", value: String(categories.tickets), inline: true },
        { name: "Reportes", value: String(categories.reports), inline: true },
        { name: "Postulaciones", value: String(categories.applications), inline: true }
      );
    await interaction.editReply({ embeds: [embed] });
  } catch (error) {
    console.error("[STAFF STATS] No se pudieron consultar las estadísticas:", error);
    await interaction.editReply({ embeds: [statsEmbed("No se pudieron cargar las estadísticas", "Ha ocurrido un error al consultar los registros. Inténtalo de nuevo más tarde.", 0xe05252)] });
  }
}
