import {
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder
} from "discord.js";
import { pool } from "../database/database.js";
import { env } from "../config/env.js";
import { applyEconomyTransaction } from "../database/economy.js";

const DEFAULT_TIMEZONE = "Europe/Madrid";

export const birthdaysCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("cumpleanos")
    .setDescription("Registra y consulta cumpleaños de la comunidad.")
    .addSubcommand(command => command.setName("registrar")
      .setDescription("Registra tu cumpleaños sin guardar el año de nacimiento.")
      .addIntegerOption(option => option.setName("dia").setDescription("Día de tu cumpleaños.").setRequired(true).setMinValue(1).setMaxValue(31))
      .addIntegerOption(option => option.setName("mes").setDescription("Mes de tu cumpleaños (1 a 12).").setRequired(true).setMinValue(1).setMaxValue(12))
      .addBooleanOption(option => option.setName("publico").setDescription("Permitir que aparezca en la lista pública de cumpleaños.").setRequired(false)))
    .addSubcommand(command => command.setName("privacidad")
      .setDescription("Cambiar la privacidad de tu cumpleaños.")
      .addBooleanOption(option => option.setName("publico").setDescription("Activado: visible en la lista pública. Desactivado: privado.").setRequired(true)))
    .addSubcommand(command => command.setName("eliminar")
      .setDescription("Eliminar tu cumpleaños registrado."))
    .addSubcommand(command => command.setName("lista")
      .setDescription("Consultar los cumpleaños públicos de este mes."))
    .toJSON()
];

function dateParts(timeZone) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timeZone || DEFAULT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());
  const get = type => Number(parts.find(item => item.type === type)?.value || 0);
  return { year: get("year"), month: get("month"), day: get("day") };
}

function validBirthday(day, month) {
  const date = new Date(Date.UTC(2000, month - 1, day));
  return date.getUTCDate() === day && date.getUTCMonth() === month - 1;
}

function birthdayEmbed(title, description, color = 0x397ce2) {
  return new EmbedBuilder()
    .setColor(color)
    .setTitle("NEXUS BOT · " + title)
    .setDescription(description)
    .setFooter({ text: "NEXUS BOT · Cumpleaños" })
    .setTimestamp();
}

async function getSettings(guildId) {
  const result = await pool.query("SELECT * FROM birthdays_settings WHERE guild_id = $1", [guildId]);
  return result.rows[0] || null;
}

function renderMessage(value, member, guild) {
  return String(value || "")
    .replaceAll("{user}", "<@" + member.id + ">")
    .replaceAll("{username}", member.user.username)
    .replaceAll("{server}", guild.name)
    .slice(0, 4000);
}

export async function handleBirthdaysInteraction(interaction) {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "cumpleanos") return;
  if (!interaction.guild) {
    await interaction.reply({ embeds: [birthdayEmbed("Solo disponible en servidores", "Este comando debe utilizarse dentro de un servidor.")], ephemeral: true });
    return;
  }
  try {
    const settings = await getSettings(interaction.guild.id);
    if (!settings?.enabled) {
      await interaction.reply({ embeds: [birthdayEmbed("Módulo desactivado", "Activa Cumpleaños desde NEXUS CONTROL para utilizar esta función.", 0xed4245)], ephemeral: true });
      return;
    }
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === "registrar") {
      const day = interaction.options.getInteger("dia", true);
      const month = interaction.options.getInteger("mes", true);
      if (!validBirthday(day, month)) {
        await interaction.reply({ embeds: [birthdayEmbed("Fecha no válida", "La fecha indicada no existe. Comprueba el día y el mes.", 0xed4245)], ephemeral: true });
        return;
      }
      const isPublic = interaction.options.getBoolean("publico") === true;
      await pool.query(`
        INSERT INTO birthdays_members (guild_id,user_id,day,month,is_public,updated_at)
        VALUES ($1,$2,$3,$4,$5,NOW())
        ON CONFLICT (guild_id,user_id) DO UPDATE SET
          day = EXCLUDED.day, month = EXCLUDED.month, is_public = EXCLUDED.is_public, updated_at = NOW()
      `, [interaction.guild.id, interaction.user.id, day, month, isPublic]);
      await interaction.reply({ embeds: [birthdayEmbed("Cumpleaños guardado", "Tu cumpleaños se ha registrado como **" + String(day).padStart(2,"0") + "/" + String(month).padStart(2,"0") + "**.\nPrivacidad: **" + (isPublic ? "público" : "privado") + "**.\nNo guardamos tu año de nacimiento.")], ephemeral: true });
      return;
    }
    if (subcommand === "privacidad") {
      const isPublic = interaction.options.getBoolean("publico", true);
      const result = await pool.query("UPDATE birthdays_members SET is_public = $3, updated_at = NOW() WHERE guild_id = $1 AND user_id = $2 RETURNING user_id", [interaction.guild.id, interaction.user.id, isPublic]);
      if (!result.rowCount) {
        await interaction.reply({ embeds: [birthdayEmbed("Sin cumpleaños registrado", "Primero registra tu cumpleaños con /cumpleanos registrar.")], ephemeral: true });
        return;
      }
      await interaction.reply({ embeds: [birthdayEmbed("Privacidad actualizada", "Tu cumpleaños ahora es **" + (isPublic ? "público" : "privado") + "**.")], ephemeral: true });
      return;
    }
    if (subcommand === "eliminar") {
      const result = await pool.query("DELETE FROM birthdays_members WHERE guild_id = $1 AND user_id = $2 RETURNING user_id", [interaction.guild.id, interaction.user.id]);
      await interaction.reply({ embeds: [birthdayEmbed(result.rowCount ? "Cumpleaños eliminado" : "No había cumpleaños", result.rowCount ? "Tu fecha de cumpleaños se ha eliminado de este servidor." : "No tenías ningún cumpleaños registrado.")], ephemeral: true });
      return;
    }
    if (subcommand === "lista") {
      const date = dateParts(settings.timezone || DEFAULT_TIMEZONE);
      const result = await pool.query(
        "SELECT user_id,day,month FROM birthdays_members WHERE guild_id = $1 AND is_public = TRUE AND month = $2 ORDER BY day,user_id LIMIT 100",
        [interaction.guild.id, date.month]
      );
      const lines = result.rows.map(row => "**" + String(row.day).padStart(2,"0") + "/" + String(row.month).padStart(2,"0") + "** · <@" + row.user_id + ">");
      await interaction.reply({ embeds: [birthdayEmbed("Cumpleaños de este mes", lines.length ? lines.join("\n") : "No hay cumpleaños públicos registrados para este mes.")], ephemeral: false, allowedMentions: { parse: [] } });
    }
  } catch (error) {
    console.error("[CUMPLEAÑOS] Error procesando comando:", error);
    const payload = { embeds: [birthdayEmbed("No se pudo completar la operación", "Se ha producido un error al gestionar tu cumpleaños. Inténtalo de nuevo más tarde.", 0xed4245)], ephemeral: true };
    if (interaction.deferred || interaction.replied) await interaction.followUp(payload).catch(() => null);
    else await interaction.reply(payload).catch(() => null);
  }
}

export async function syncBirthdaysConfigurations(client) {
  const url = env.controlStatsUrl;
  const secret = env.botStatsSecret;
  if (!url || !secret) return { skipped: true };
  let endpoint;
  try {
    const parsed = new URL(url);
    if (!parsed.pathname.endsWith("/api/internal/bot-stats")) return { skipped: true };
    parsed.pathname = parsed.pathname.slice(0, -"/api/internal/bot-stats".length) + "/api/internal/birthdays-config";
    parsed.search = "";
    parsed.hash = "";
    endpoint = parsed.toString();
  } catch { return { skipped: true }; }
  try {
    const response = await fetch(endpoint, { headers: { Authorization: "Bearer " + secret }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("NEXUS CONTROL respondió HTTP " + response.status);
    const data = await response.json();
    if (!Array.isArray(data?.configs)) throw new Error("Configuraciones de Cumpleaños no válidas.");
    let applied = 0;
    for (const item of data.configs) {
      if (!/^[0-9]{17,20}$/.test(item?.guildId || "") || !item.config || !item.updatedAt) continue;
      if (client && !client.guilds.cache.has(item.guildId)) continue;
      const config = item.config;
      const result = await pool.query(`
        INSERT INTO birthdays_settings
          (guild_id,enabled,channel_id,role_id,reward_coins,role_duration_hours,timezone,message_title,message_description,control_updated_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
        ON CONFLICT (guild_id) DO UPDATE SET
          enabled = EXCLUDED.enabled,
          channel_id = EXCLUDED.channel_id,
          role_id = EXCLUDED.role_id,
          reward_coins = EXCLUDED.reward_coins,
          role_duration_hours = EXCLUDED.role_duration_hours,
          timezone = EXCLUDED.timezone,
          message_title = EXCLUDED.message_title,
          message_description = EXCLUDED.message_description,
          control_updated_at = EXCLUDED.control_updated_at,
          updated_at = NOW()
        WHERE birthdays_settings.control_updated_at IS NULL
           OR birthdays_settings.control_updated_at < EXCLUDED.control_updated_at
        RETURNING guild_id
      `, [
        item.guildId, config.enabled === true,
        /^[0-9]{17,20}$/.test(config.channel_id || "") ? config.channel_id : null,
        /^[0-9]{17,20}$/.test(config.role_id || "") ? config.role_id : null,
        Math.max(0, Math.min(1000000, Number(config.reward_coins) || 0)),
        Math.max(1, Math.min(168, Number(config.role_duration_hours) || 24)),
        typeof config.timezone === "string" ? config.timezone.slice(0,80) : DEFAULT_TIMEZONE,
        typeof config.message_title === "string" ? config.message_title.slice(0,256) : "¡Feliz cumpleaños!",
        typeof config.message_description === "string" ? config.message_description.slice(0,4000) : "Hoy celebramos el cumpleaños de {user}. ¡Que tengas un día increíble!",
        item.updatedAt
      ]);
      if (result.rowCount) applied++;
    }
    if (applied) console.log("[CUMPLEAÑOS] Configuraciones sincronizadas: " + applied + " servidor(es).");
    return { success: true, applied };
  } catch (error) {
    console.error("[CUMPLEAÑOS] Error sincronizando NEXUS CONTROL:", error);
    return { success: false };
  }
}

async function claimBirthdayDelivery(guildId, userId, year) {
  const result = await pool.query(`
    INSERT INTO birthdays_deliveries (guild_id,user_id,birthday_year,status,attempts)
    VALUES ($1,$2,$3,'pending',1)
    ON CONFLICT (guild_id,user_id,birthday_year) DO UPDATE
      SET status = 'pending', attempts = birthdays_deliveries.attempts + 1, last_error = NULL
      WHERE birthdays_deliveries.attempts < 3 AND (
        birthdays_deliveries.status = 'failed' OR
        (birthdays_deliveries.status = 'pending' AND birthdays_deliveries.created_at < NOW() - INTERVAL '15 minutes')
      )
    RETURNING user_id
  `, [guildId,userId,year]);
  return result.rowCount > 0;
}

export async function processBirthdays(client) {
  if (!client) return { processed: 0 };
  const settingsResult = await pool.query("SELECT * FROM birthdays_settings WHERE enabled = TRUE AND channel_id IS NOT NULL");
  let processed = 0;
  for (const settings of settingsResult.rows) {
    const guild = client.guilds.cache.get(settings.guild_id);
    if (!guild) continue;
    const date = dateParts(settings.timezone || DEFAULT_TIMEZONE);
    const birthdays = await pool.query(
      "SELECT user_id,is_public FROM birthdays_members WHERE guild_id = $1 AND month = $2 AND day = $3",
      [guild.id,date.month,date.day]
    );
    if (!birthdays.rowCount) continue;
    const channel = await guild.channels.fetch(settings.channel_id).catch(() => null);
    for (const birthday of birthdays.rows) {
      if (!(await claimBirthdayDelivery(guild.id,birthday.user_id,date.year))) continue;
      try {
        const member = await guild.members.fetch(birthday.user_id).catch(() => null);
        if (!member) {
          await pool.query("UPDATE birthdays_deliveries SET status='failed',last_error='Miembro no disponible' WHERE guild_id=$1 AND user_id=$2 AND birthday_year=$3",[guild.id,birthday.user_id,date.year]);
          continue;
        }
        const economy = await pool.query("SELECT enabled,currency_name,currency_emoji FROM economy_settings WHERE guild_id=$1",[guild.id]);
        const reward = Number(settings.reward_coins) || 0;
        if (reward > 0 && economy.rows[0]?.enabled === true) {
          await applyEconomyTransaction({
            guildId:guild.id,userId:member.id,amount:reward,transactionType:"birthday_reward",
            idempotencyKey:"birthday:"+guild.id+":"+member.id+":"+date.year,
            metadata:{ source:"birthdays", birthdayYear:date.year }
          });
        }
        const roleId = settings.role_id;
        if (roleId) {
          const role = await guild.roles.fetch(roleId).catch(() => null);
          const botMember = guild.members.me;
          if (role && !role.managed && botMember?.permissions.has(PermissionFlagsBits.ManageRoles) && role.position < botMember.roles.highest.position) {
            await member.roles.add(role,"NEXUS BOT · Recompensa de cumpleaños");
            const hours = Math.max(1,Math.min(168,Number(settings.role_duration_hours)||24));
            await pool.query(`
              INSERT INTO birthdays_role_assignments (guild_id,user_id,role_id,expires_at)
              VALUES ($1,$2,$3,NOW()+($4::integer*INTERVAL '1 hour'))
              ON CONFLICT (guild_id,user_id) DO UPDATE SET role_id=EXCLUDED.role_id,expires_at=EXCLUDED.expires_at,created_at=NOW()
            `,[guild.id,member.id,role.id,hours]);
          }
        }
        if (birthday.is_public === true && channel?.isTextBased() && !channel.isDMBased()) {
          const embed = new EmbedBuilder()
            .setColor(0x9b59b6)
            .setTitle(renderMessage(settings.message_title,member,guild))
            .setDescription(renderMessage(settings.message_description,member,guild))
            .setThumbnail(member.displayAvatarURL({ size:256 }))
            .setFooter({ text:"NEXUS BOT · Cumpleaños" })
            .setTimestamp();
          if (reward > 0 && economy.rows[0]?.enabled === true) {
            embed.addFields({ name:"Recompensa",value:"+"+reward.toLocaleString("es-ES")+" "+(economy.rows[0].currency_emoji||"🪙")+" "+(economy.rows[0].currency_name||"monedas"),inline:true });
          }
          await channel.send({ embeds:[embed],allowedMentions:{ users:[member.id] } });
        }
        await pool.query("UPDATE birthdays_deliveries SET status='sent',delivered_at=NOW(),last_error=NULL WHERE guild_id=$1 AND user_id=$2 AND birthday_year=$3",[guild.id,member.id,date.year]);
        processed++;
      } catch (error) {
        console.error("[CUMPLEAÑOS] Error entregando recompensa a "+birthday.user_id+":",error?.message||error);
        await pool.query("UPDATE birthdays_deliveries SET status='failed',last_error=$4 WHERE guild_id=$1 AND user_id=$2 AND birthday_year=$3",[guild.id,birthday.user_id,date.year,String(error?.message||"Error").slice(0,1000)]).catch(()=>null);
      }
    }
  }
  return { processed };
}

export async function processExpiredBirthdayRoles(client) {
  const result = await pool.query("SELECT guild_id,user_id,role_id FROM birthdays_role_assignments WHERE expires_at <= NOW() LIMIT 100");
  let removed = 0;
  for (const item of result.rows) {
    const guild = client.guilds.cache.get(item.guild_id);
    let canDelete = true;
    if (guild) {
      const member = await guild.members.fetch(item.user_id).catch(() => null);
      const role = await guild.roles.fetch(item.role_id).catch(() => null);
      if (member && role && member.roles.cache.has(role.id)) {
        try {
          await member.roles.remove(role,"NEXUS BOT · Fin del rol de cumpleaños");
        } catch (error) {
          canDelete = false;
          console.warn("[CUMPLEAÑOS] No se pudo retirar el rol:",error?.message||error);
        }
      }
    }
    if (canDelete) {
      await pool.query("DELETE FROM birthdays_role_assignments WHERE guild_id=$1 AND user_id=$2 AND expires_at <= NOW()",[item.guild_id,item.user_id]);
      removed++;
    }
  }
  return { removed };
}
