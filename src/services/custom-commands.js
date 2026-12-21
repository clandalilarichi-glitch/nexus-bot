import { EmbedBuilder, PermissionFlagsBits, SlashCommandBuilder } from "discord.js";
import { pool } from "../database/database.js";
import { env } from "../config/env.js";

const commandCache = new Map();

export const customCommandsCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("comando")
    .setDescription("Ejecuta un comando personalizado de este servidor.")
    .addStringOption(option => option.setName("nombre").setDescription("Nombre del comando personalizado.").setRequired(true).setAutocomplete(true))
    .toJSON()
];

function endpoint() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.slice(0, -"/api/internal/bot-stats".length) + "/api/internal/custom-commands-config";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncCustomCommandsConfigurations(client) {
  const url = endpoint();
  if (!url) return { skipped: true };
  try {
    const response = await fetch(url, { headers: { Authorization: "Bearer " + env.botStatsSecret }, signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error("NEXUS CONTROL respondió HTTP " + response.status);
    const data = await response.json();
    if (!Array.isArray(data?.configs)) throw new Error("Configuraciones de comandos no válidas.");
    let applied = 0;
    for (const item of data.configs) {
      if (!/^[0-9]{17,20}$/.test(item?.guildId || "") || !item.config || !Array.isArray(item.config.commands) || !item.updatedAt) continue;
      if (client && !client.guilds.cache.has(item.guildId)) continue;
      const result = await pool.query(`
        INSERT INTO custom_commands_settings (guild_id,enabled,commands,control_updated_at,updated_at)
        VALUES ($1,$2,$3::jsonb,$4,NOW())
        ON CONFLICT (guild_id) DO UPDATE SET
          enabled = EXCLUDED.enabled,
          commands = EXCLUDED.commands,
          control_updated_at = EXCLUDED.control_updated_at,
          updated_at = NOW()
        WHERE custom_commands_settings.control_updated_at IS NULL
           OR custom_commands_settings.control_updated_at < EXCLUDED.control_updated_at
        RETURNING guild_id
      `, [item.guildId,item.config.enabled === true,JSON.stringify(item.config.commands),item.updatedAt]);
      if (result.rowCount) applied++;
    }
    await pool.query("DELETE FROM custom_commands_cooldowns WHERE last_used_at < NOW() - INTERVAL '30 days'");
    const rows = await pool.query("SELECT guild_id,enabled,commands FROM custom_commands_settings");
    for (const row of rows.rows) {
      if (!client || client.guilds.cache.has(row.guild_id)) {
        commandCache.set(row.guild_id,{ enabled:row.enabled === true,commands:Array.isArray(row.commands)?row.commands:[] });
      }
    }
    if (applied) console.log("[COMANDOS PERSONALIZADOS] Configuraciones sincronizadas: "+applied+" servidor(es).");
    return { success:true,applied };
  } catch (error) {
    console.error("[COMANDOS PERSONALIZADOS] Error sincronizando NEXUS CONTROL:",error);
    return { success:false };
  }
}

function render(value,interaction) {
  const replacements = {
    "{user}":"<@"+interaction.user.id+">",
    "{username}":interaction.user.username,
    "{server}":interaction.guild.name,
    "{channel}":"<#"+interaction.channelId+">",
    "{member_count}":String(interaction.guild.memberCount || 0),
    "{date}":new Intl.DateTimeFormat("es-ES",{timeZone:"Europe/Madrid",dateStyle:"long"}).format(new Date()),
    "{time}":new Intl.DateTimeFormat("es-ES",{timeZone:"Europe/Madrid",timeStyle:"short"}).format(new Date())
  };
  let output=String(value||"");
  for(const [key,replacement] of Object.entries(replacements)) output=output.split(key).join(replacement);
  return output.slice(0,4000);
}

function hasRole(member,roleId) {
  if (member?.roles?.cache?.has) return member.roles.cache.has(roleId);
  if (Array.isArray(member?.roles)) return member.roles.includes(roleId);
  return false;
}

async function claimCooldown(guildId,command,userId,seconds) {
  if (!seconds) return true;
  const result=await pool.query(`
    INSERT INTO custom_commands_cooldowns (guild_id,command_key,user_id,last_used_at)
    VALUES ($1,$2,$3,NOW())
    ON CONFLICT (guild_id,command_key,user_id) DO UPDATE
      SET last_used_at=NOW()
      WHERE custom_commands_cooldowns.last_used_at <= NOW()-($4::integer*INTERVAL '1 second')
    RETURNING command_key
  `,[guildId,command.key,userId,seconds]);
  return result.rowCount>0;
}

async function recordUsage(guildId,key) {
  await pool.query(`
    INSERT INTO custom_commands_usage (guild_id,command_key,used_count,last_used_at)
    VALUES ($1,$2,1,NOW())
    ON CONFLICT (guild_id,command_key) DO UPDATE
      SET used_count=custom_commands_usage.used_count+1,last_used_at=NOW()
  `,[guildId,key]);
}

export async function handleCustomCommandsInteraction(interaction) {
  if (interaction.isAutocomplete() && interaction.commandName === "comando") {
    const config=commandCache.get(interaction.guildId);
    const focused=interaction.options.getFocused().toLocaleLowerCase();
    const choices=(config?.enabled?config.commands:[])
      .filter(item=>item.enabled && item.name.toLocaleLowerCase().includes(focused))
      .slice(0,25)
      .map(item=>({name:item.name,value:item.name}));
    await interaction.respond(choices).catch(()=>null);
    return;
  }
  if (!interaction.isChatInputCommand() || interaction.commandName !== "comando") return;
  if (!interaction.guild) {
    await interaction.reply({embeds:[new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Servidor requerido").setDescription("Este comando solo puede utilizarse dentro de un servidor.")],ephemeral:true});
    return;
  }
  const config=commandCache.get(interaction.guild.id);
  if (!config?.enabled) {
    await interaction.reply({embeds:[new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Módulo desactivado").setDescription("Activa Comandos personalizados desde NEXUS CONTROL.")],ephemeral:true});
    return;
  }
  const name=interaction.options.getString("nombre",true).toLocaleLowerCase();
  const command=config.commands.find(item=>item.enabled && item.name.toLocaleLowerCase()===name);
  if (!command) {
    await interaction.reply({embeds:[new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Comando no encontrado").setDescription("No existe un comando personalizado activo con ese nombre.")],ephemeral:true});
    return;
  }
  const owner=interaction.user.id===interaction.guild.ownerId;
  const administrator=interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)===true;
  const roles=Array.isArray(command.allowed_role_ids)?command.allowed_role_ids:[];
  if (roles.length && !owner && !administrator && !roles.some(roleId=>hasRole(interaction.member,roleId))) {
    await interaction.reply({embeds:[new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Acceso restringido").setDescription("No tienes ninguno de los roles permitidos para utilizar este comando.")],ephemeral:true});
    return;
  }
  try {
    const cooldown=Math.max(0,Math.min(86400,Number(command.cooldown_seconds)||0));
    if (!(await claimCooldown(interaction.guild.id,command,interaction.user.id,cooldown))) {
      await interaction.reply({embeds:[new EmbedBuilder().setColor(0xfaa61a).setTitle("NEXUS BOT · Espera un momento").setDescription("Este comando tiene un tiempo de espera. Inténtalo de nuevo más tarde.")],ephemeral:true});
      return;
    }
    const embed=new EmbedBuilder()
      .setColor(0x397ce2)
      .setTitle(render(command.embed_title,interaction).slice(0,256))
      .setDescription(render(command.embed_description,interaction))
      .setFooter({text:"NEXUS BOT · Comandos personalizados"})
      .setTimestamp();
    await interaction.reply({embeds:[embed],allowedMentions:{users:[interaction.user.id]}});
    await recordUsage(interaction.guild.id,command.key).catch(error=>console.warn("[COMANDOS PERSONALIZADOS] No se pudo guardar la estadística:",error?.message||error));
  } catch (error) {
    console.error("[COMANDOS PERSONALIZADOS] Error ejecutando comando:",error);
    const payload={embeds:[new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Error").setDescription("No se pudo ejecutar el comando personalizado.")],ephemeral:true};
    if(interaction.replied||interaction.deferred) await interaction.followUp(payload).catch(()=>null);
    else await interaction.reply(payload).catch(()=>null);
  }
}
