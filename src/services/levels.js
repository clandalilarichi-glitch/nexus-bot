import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";

const XP_PER_LEVEL = 100;

export const levelsCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("rank")
    .setDescription("Consulta tu nivel, experiencia y racha.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro que quieres consultar.").setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("leaderboard")
    .setDescription("Muestra el top 10 de experiencia del servidor.")
    .toJSON()
];

function getGuildLocalDate(timeZone) {
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    formatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit' });
  }
  const parts = Object.fromEntries(formatter.formatToParts(new Date()).map(part => [part.type, part.value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
}
function calculateLevel(totalXp) {
  return Math.floor(Math.sqrt(Math.max(0, Number(totalXp)) / XP_PER_LEVEL));
}

async function handleRank(interaction) {
  const target = interaction.options.getUser("usuario") ?? interaction.user;
  const result = await pool.query(
    "SELECT total_xp, current_streak, longest_streak, last_active_date FROM levels_members WHERE guild_id = $1 AND user_id = $2",
    [interaction.guildId, target.id]
  );
  const progress = result.rows[0];

  if (!progress) {
    await interaction.reply({
      content: target.id === interaction.user.id
        ? "Todavía no tienes experiencia registrada en este servidor."
        : "Ese miembro todavía no tiene experiencia registrada.",
      ephemeral: true
    });
    return;
  }

  const totalXp = Number(progress.total_xp);
  const level = calculateLevel(totalXp);
  const currentLevelXp = totalXp - XP_PER_LEVEL * level ** 2;
  const requiredXp = XP_PER_LEVEL * ((level + 1) ** 2 - level ** 2);
  const percent = Math.min(100, Math.floor((currentLevelXp / requiredXp) * 100));
  const filled = Math.round(percent / 10);
  const progressBar = '▰'.repeat(filled) + '▱'.repeat(10 - filled);
  const rankResult = await pool.query(
    'SELECT COUNT(*)::INTEGER + 1 AS position FROM levels_members WHERE guild_id = $1 AND total_xp > $2',
    [interaction.guildId, totalXp]
  );
  const timezoneResult = await pool.query('SELECT timezone FROM guild_settings WHERE guild_id = $1', [interaction.guildId]);
  const today = getGuildLocalDate(timezoneResult.rows[0]?.timezone || 'Europe/Madrid');
  const lastActive = progress.last_active_date ? new Date(progress.last_active_date).toISOString().slice(0, 10) : null;
  const daysSinceActive = lastActive ? (Date.parse(today + 'T00:00:00Z') - Date.parse(lastActive + 'T00:00:00Z')) / 86400000 : Infinity;
  const currentStreak = daysSinceActive <= 1 ? Number(progress.current_streak) : 0;
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({ name: `Progreso de ${target.username}`, iconURL: target.displayAvatarURL() })
    .setDescription(`**Nivel ${level}** · Puesto **#${rankResult.rows[0].position}**\n${totalXp.toLocaleString('es-ES')} XP totales\n${progressBar} **${percent}%**\n${currentLevelXp} / ${requiredXp} XP para el siguiente nivel`)
    .addFields(
      { name: 'Racha actual', value: `${currentStreak} días`, inline: true },
      { name: 'Mejor racha', value: `${progress.longest_streak} días`, inline: true }
    );
  await interaction.reply({ embeds: [embed] });
}

async function handleLeaderboard(interaction) {
  const result = await pool.query(
    "SELECT user_id, total_xp, current_level FROM levels_members WHERE guild_id = $1 AND total_xp > 0 ORDER BY total_xp DESC, user_id ASC LIMIT 10",
    [interaction.guildId]
  );

  if (result.rowCount === 0) {
    await interaction.reply({ content: "Todavía no hay experiencia registrada en este servidor.", ephemeral: true });
    return;
  }

  const lines = await Promise.all(result.rows.map(async (row, index) => {
    const member = await interaction.guild.members.fetch(row.user_id).catch(() => null);
    const name = member?.displayName ?? "Miembro no disponible";
    return `**${index + 1}.** ${name} — Nivel ${row.current_level} · ${Number(row.total_xp).toLocaleString("es-ES")} XP`;
  }));

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`Clasificación de ${interaction.guild.name}`)
    .setDescription(lines.join("\n"));
  await interaction.reply({ embeds: [embed] });
}

export async function handleLevelsInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  if (interaction.commandName !== "rank" && interaction.commandName !== "leaderboard") return;

  try {
    if (interaction.commandName === "rank") await handleRank(interaction);
    else await handleLeaderboard(interaction);
  } catch (error) {
    console.error("[NIVELES] Error procesando comando:", error);
    const message = "No se pudo consultar el progreso. Inténtalo de nuevo más tarde.";
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({ content: message, ephemeral: true }).catch(() => {});
    } else {
      await interaction.reply({ content: message, ephemeral: true }).catch(() => {});
    }
  }
}

async function applyLevelRoleRewards(guild, userId, level, configuredRewards) {
  if (!Array.isArray(configuredRewards) || configuredRewards.length === 0) return;
  const rewards = configuredRewards.filter(reward =>
    reward && Number(reward.level) === level && typeof reward.roleId === "string"
  );
  if (rewards.length === 0) return;

  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return;
  const me = guild.members.me ?? await guild.members.fetchMe().catch(() => null);
  if (!me?.permissions.has("ManageRoles")) {
    console.warn("[NIVELES] Falta ManageRoles en " + guild.id + "; no se asignó la recompensa.");
    return;
  }

  for (const reward of rewards) {
    const role = await guild.roles.fetch(reward.roleId).catch(() => null);
    if (!role || role.managed || role.position >= me.roles.highest.position) {
      console.warn("[NIVELES] Rol de recompensa no válido o fuera de jerarquía: " + reward.roleId);
      continue;
    }
    if (member.roles.cache.has(role.id)) continue;
    await member.roles.add(role, "Recompensa por alcanzar el nivel " + level).catch(error => {
      console.error("[NIVELES] No se pudo asignar el rol " + role.id + ":", error);
    });
  }
}

export async function awardMessageXp(message) {
  if (!message.guild || message.author.bot || message.webhookId || message.system) return;
  if (message.content.trim().length < 3) return;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const settingsResult = await client.query(
      "SELECT enabled, xp_min, xp_max, message_cooldown_seconds, level_up_channel_id, level_up_message, role_rewards FROM levels_settings WHERE guild_id = $1 FOR SHARE",
      [message.guild.id]
    );
    const settings = settingsResult.rows[0];
    if (!settings?.enabled) {
      await client.query("ROLLBACK");
      return;
    }

    const timezoneResult = await client.query("SELECT timezone FROM guild_settings WHERE guild_id = $1", [message.guild.id]);
    const localDate = getGuildLocalDate(timezoneResult.rows[0]?.timezone || "Europe/Madrid");

    const xpMin = Number(settings.xp_min);
    const xpMax = Number(settings.xp_max);
    const cooldown = Number(settings.message_cooldown_seconds);
    const gainedXp = Math.floor(Math.random() * (xpMax - xpMin + 1)) + xpMin;
    const result = await client.query(
      `INSERT INTO levels_members (
         guild_id, user_id, total_xp, current_level, current_streak,
         longest_streak, last_xp_at, last_active_date, updated_at
       )
       VALUES ($1, $2, $3, 0, 1, 1, NOW(), $5::date, NOW())
       ON CONFLICT (guild_id, user_id) DO UPDATE SET
         total_xp = levels_members.total_xp + EXCLUDED.total_xp,
         current_level = FLOOR(SQRT((levels_members.total_xp + EXCLUDED.total_xp)::NUMERIC / 100))::INTEGER,
         current_streak = CASE
           WHEN levels_members.last_active_date = $5::date THEN levels_members.current_streak
           WHEN levels_members.last_active_date = $5::date - 1 THEN levels_members.current_streak + 1
           ELSE 1
         END,
         longest_streak = GREATEST(
           levels_members.longest_streak,
           CASE
             WHEN levels_members.last_active_date = $5::date THEN levels_members.current_streak
             WHEN levels_members.last_active_date = $5::date - 1 THEN levels_members.current_streak + 1
             ELSE 1
           END
         ),
         last_xp_at = NOW(),
         last_active_date = $5::date,
         updated_at = NOW()
       WHERE levels_members.last_xp_at IS NULL
          OR levels_members.last_xp_at <= NOW() - ($4 * INTERVAL '1 second')
       RETURNING total_xp`,
      [message.guild.id, message.author.id, gainedXp, cooldown, localDate]
    );
    await client.query("COMMIT");
    if (result.rowCount === 0) return;

    const totalXp = Number(result.rows[0].total_xp);
    const previousLevel = calculateLevel(totalXp - gainedXp);
    const newLevel = calculateLevel(totalXp);
    if (newLevel > previousLevel) {
      await applyLevelRoleRewards(message.guild, message.author.id, newLevel, settings.role_rewards);

      if (settings.level_up_channel_id) {
        const channel = await message.guild.channels.fetch(settings.level_up_channel_id).catch(() => null);
        if (channel?.isTextBased()) {
          const content = String(settings.level_up_message || "¡{user} ha alcanzado el nivel {level}!")
            .replaceAll("{user}", `<@${message.author.id}>`)
            .replaceAll("{level}", String(newLevel));
          await channel.send({ content, allowedMentions: { users: [message.author.id] } }).catch(error => {
            console.error("[NIVELES] No se pudo publicar el aviso de nivel:", error);
          });
        }
      }
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("[NIVELES] No se pudo conceder XP por mensaje:", error);
  } finally {
    client.release();
  }
}
