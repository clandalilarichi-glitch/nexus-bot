import { replyEmbed, followUpEmbed, editReplyEmbed } from "./embed-messages.js";
import { SlashCommandBuilder, EmbedBuilder } from "discord.js";
import { pool } from "../database/database.js";

function getMadridDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return values.year + "-" + values.month + "-" + values.day;
}

function getMadridWeekKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const monday = new Date(Date.UTC(Number(values.year), Number(values.month) - 1, Number(values.day)));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

export const achievementsCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("logros")
    .setDescription("Consulta tus logros desbloqueados y los que aún puedes conseguir.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro cuyos logros quieres consultar.").setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("desafios")
    .setDescription("Consulta los desafíos diarios, semanales y especiales.")
    .addStringOption(option => option.setName("tipo").setDescription("Filtra los desafíos por periodo.").setRequired(false)
      .addChoices(
        { name: "Todos", value: "all" },
        { name: "Diarios", value: "daily" },
        { name: "Semanales", value: "weekly" },
        { name: "Eventos", value: "event" },
        { name: "Historia", value: "story" }
      ))
    .addUserOption(option => option.setName("usuario").setDescription("Miembro cuyo progreso quieres consultar.").setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("titulos")
    .setDescription("Consulta los títulos que has desbloqueado.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro cuyos títulos quieres consultar.").setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("colecciones")
    .setDescription("Consulta tu progreso en las colecciones de logros.")
    .addUserOption(option => option.setName("usuario").setDescription("Miembro cuyas colecciones quieres consultar.").setRequired(false))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("top-logros")
    .setDescription("Muestra el ranking global de logros desbloqueados.")
    .toJSON()
];

function progressBar(progress, target) {
  const ratio = target > 0 ? Math.min(1, progress / target) : 0;
  const filled = Math.round(ratio * 10);
  return "▰".repeat(filled) + "▱".repeat(10 - filled);
}

async function listMissions(interaction, achievementsOnly) {
  const targetUser = interaction.options.getUser("usuario") || interaction.user;
  const dailyKey = getMadridDateKey();
  const weeklyKey = getMadridWeekKey();
  const selectedType = achievementsOnly ? "achievement" : (interaction.options.getString("tipo") || "all");
  const premiumResult = await pool.query(
    "SELECT premium_status FROM guild_settings WHERE guild_id=$1",
    [interaction.guildId]
  );
  const isPremium = premiumResult.rows[0]?.premium_status === "premium_permanent";
  const result = await pool.query(
    `SELECT m.mission_key,m.title,m.description,m.mission_type,m.objective_type,m.target,
            m.reward_coins,m.reward_xp,m.reward_items,m.metadata,
            COALESCE(p.progress,0) AS progress,p.completed_at,p.claimed_at
     FROM economy_missions m
     LEFT JOIN economy_user_missions p ON p.user_id=$1 AND p.mission_key=m.mission_key
       AND p.cycle_key=CASE m.mission_type
         WHEN 'daily' THEN $2
         WHEN 'weekly' THEN $3
         WHEN 'event' THEN 'event:' || to_char(m.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
         ELSE 'once' END
     WHERE m.active=TRUE
       AND (($4='all' AND m.mission_type<>'achievement') OR m.mission_type=$4)
       AND (m.starts_at IS NULL OR m.starts_at<=NOW())
       AND (m.ends_at IS NULL OR m.ends_at>=NOW())
       AND (COALESCE((m.metadata->>'premium_only')::boolean,FALSE)=FALSE OR $5=TRUE)
       AND (COALESCE((m.metadata->>'secret')::boolean,FALSE)=FALSE OR COALESCE(p.progress,0)>=m.target)
     ORDER BY CASE m.mission_type WHEN 'achievement' THEN 0 WHEN 'daily' THEN 1 WHEN 'weekly' THEN 2 WHEN 'event' THEN 3 ELSE 4 END,
              m.title
     LIMIT 20`,
    [targetUser.id,dailyKey,weeklyKey,selectedType,isPremium]
  );
  if (!result.rowCount) {
    await replyEmbed(interaction, {
      content: achievementsOnly
        ? "Todavía no hay logros disponibles para este servidor."
        : "No hay desafíos activos con ese filtro.",
      ephemeral: true
    });
    return;
  }

  const title = achievementsOnly ? "🏆 Logros de " + targetUser.username : "🎯 Desafíos de " + targetUser.username;
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(title)
    .setDescription("El progreso y las recompensas se comparten entre los servidores donde juegas con NEXUS BOT.");
  const typeLabels = { achievement: "Logro", daily: "Diario", weekly: "Semanal", event: "Evento", story: "Historia" };
  for (const mission of result.rows.slice(0, 10)) {
    const progress = Number(mission.progress);
    const target = Number(mission.target);
    const claimed = Boolean(mission.claimed_at);
    const completed = progress >= target;
    const status = claimed ? "✅ Recompensa reclamada" : completed ? "🎁 Completado · usa /missionclaim" : "🔄 En progreso";
    const rewards = [
      Number(mission.reward_coins) ? Number(mission.reward_coins).toLocaleString("es-ES") + " 🪙" : "",
      Number(mission.reward_xp) ? Number(mission.reward_xp) + " XP" : "",
      (Array.isArray(mission.reward_items) ? mission.reward_items : []).map(item => item.quantity + " × " + item.item_key).join(", "),
      mission.metadata?.title_reward ? "Título: " + mission.metadata.title_reward : ""
    ].filter(Boolean).join(" · ") || "Sin recompensa";
    const category = mission.metadata?.category ? " · " + mission.metadata.category : "";
    embed.addFields({
      name: (typeLabels[mission.mission_type] || mission.mission_type) + category + " · " + mission.title,
      value: mission.description + "\n" + progressBar(progress, target) + " **" + progress.toLocaleString("es-ES") + "/" + target.toLocaleString("es-ES") + "**\n" + status + "\nRecompensa: " + rewards
    });
  }
  if (result.rowCount > 10) embed.setFooter({ text: "Mostrando 10 de " + result.rowCount + ". Consulta el resto en NEXUS CONTROL." });
  await replyEmbed(interaction, { embeds: [embed], ephemeral: true });
}

async function listTitles(interaction) {
  const targetUser = interaction.options.getUser("usuario") || interaction.user;
  const result = await pool.query(
    "SELECT title FROM economy_user_titles WHERE user_id=$1 ORDER BY unlocked_at DESC LIMIT 25",
    [targetUser.id]
  );
  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle("🎖️ Títulos de " + targetUser.username)
    .setDescription(result.rowCount ? result.rows.map(row => "• **" + row.title + "**").join("\n") : "Todavía no ha desbloqueado ningún título.");
  await replyEmbed(interaction, { embeds: [embed], ephemeral: true });
}

async function listCollections(interaction) {
  const targetUser = interaction.options.getUser("usuario") || interaction.user;
  const premiumResult = await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1",[interaction.guildId]);
  const isPremium = premiumResult.rows[0]?.premium_status === "premium_permanent";
  const result = await pool.query(
    `SELECT m.metadata, m.target, COALESCE(p.progress,0) AS progress
     FROM economy_missions m
     LEFT JOIN economy_user_missions p ON p.user_id=$1 AND p.mission_key=m.mission_key AND p.cycle_key='once'
     WHERE m.active=TRUE AND m.mission_type='achievement'
       AND (COALESCE((m.metadata->>'premium_only')::boolean,FALSE)=FALSE OR $2=TRUE)
       AND (COALESCE((m.metadata->>'secret')::boolean,FALSE)=FALSE OR COALESCE(p.progress,0)>=m.target)`,
    [targetUser.id,isPremium]
  );
  const groups = new Map();
  for (const row of result.rows) {
    const category = String(row.metadata?.category || "General");
    const value = groups.get(category) || {total:0,unlocked:0};
    value.total += 1;
    if (Number(row.progress) >= Number(row.target)) value.unlocked += 1;
    groups.set(category,value);
  }
  const lines = [...groups.entries()].sort((a,b)=>a[0].localeCompare(b[0],"es")).map(([name,value]) =>
    "**" + name + "** · " + value.unlocked + "/" + value.total + " logros\n" + progressBar(value.unlocked,value.total)
  );
  const embed = new EmbedBuilder().setColor(0x5865f2).setTitle("📚 Colecciones de " + targetUser.username)
    .setDescription(lines.length ? lines.join("\n\n") : "Todavía no hay colecciones configuradas.");
  await replyEmbed(interaction, {embeds:[embed],ephemeral:true});
}

async function listTopAchievements(interaction) {
  const premiumResult = await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1",[interaction.guildId]);
  const isPremium = premiumResult.rows[0]?.premium_status === "premium_permanent";
  const result = await pool.query(
    `SELECT p.user_id,COUNT(*) FILTER (WHERE p.progress>=m.target)::INTEGER AS unlocked
     FROM economy_user_missions p
     JOIN economy_missions m ON m.mission_key=p.mission_key
     WHERE m.active=TRUE AND m.mission_type='achievement' AND p.cycle_key='once'
       AND (COALESCE((m.metadata->>'premium_only')::boolean,FALSE)=FALSE OR $1=TRUE)
       AND (COALESCE((m.metadata->>'secret')::boolean,FALSE)=FALSE OR p.progress>=m.target)
     GROUP BY p.user_id
     HAVING COUNT(*) FILTER (WHERE p.progress>=m.target)>0
     ORDER BY unlocked DESC,p.user_id
     LIMIT 10`,
    [isPremium]
  );
  const lines = result.rows.map((row,index) => (index+1) + ". <@" + row.user_id + "> · **" + row.unlocked + "** logros");
  const embed = new EmbedBuilder().setColor(0xf1c40f).setTitle("🏆 Ranking global de logros")
    .setDescription(lines.length ? lines.join("\n") : "Todavía no hay logros desbloqueados.");
  await replyEmbed(interaction, {embeds:[embed],ephemeral:false});
}

export async function handleAchievementsInteraction(interaction) {
  if (!interaction.isChatInputCommand() || !interaction.inGuild()) return;
  if (!["logros", "desafios", "titulos", "colecciones", "top-logros"].includes(interaction.commandName)) return;
  try {
    if (interaction.commandName === "logros") await listMissions(interaction, true);
    else if (interaction.commandName === "desafios") await listMissions(interaction, false);
    else if (interaction.commandName === "titulos") await listTitles(interaction);
    else if (interaction.commandName === "colecciones") await listCollections(interaction);
    else await listTopAchievements(interaction);
  } catch (error) {
    console.error("[LOGROS Y DESAFÍOS] Error procesando el comando:", error);
    const message = "No se pudo consultar el progreso. Inténtalo de nuevo más tarde.";
    if (interaction.replied || interaction.deferred) await followUpEmbed(interaction, { content: message, ephemeral: true }).catch(() => {});
    else await replyEmbed(interaction, { content: message, ephemeral: true }).catch(() => {});
  }
}
