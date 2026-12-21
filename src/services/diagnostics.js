import {
  EmbedBuilder,
  GatewayIntentBits,
  PermissionFlagsBits,
  SlashCommandBuilder
} from "discord.js";
import { pool } from "../database/database.js";
import { env } from "../config/env.js";
import { isPermanentPremium } from "./antispam.js";

const DEFAULT_TIMEZONE = "Europe/Madrid";

export const diagnosticsCommandDefinitions = [
  new SlashCommandBuilder()
    .setName("diagnostico")
    .setDescription("Comprueba la conexión, permisos y configuración de NEXUS BOT.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand(command => command.setName("ejecutar").setDescription("Ejecutar un diagnóstico del servidor."))
    .addSubcommand(command => command.setName("historial").setDescription("Consultar los últimos diagnósticos (PREMIUM)."))
    .toJSON()
];

function endpoint() {
  if (!env.controlStatsUrl || !env.botStatsSecret) return null;
  try {
    const url = new URL(env.controlStatsUrl);
    if (!url.pathname.endsWith("/api/internal/bot-stats")) return null;
    url.pathname = url.pathname.slice(0, -"/api/internal/bot-stats".length) + "/api/internal/diagnostics-config";
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch { return null; }
}

export async function syncDiagnosticsConfigurations(client) {
  const url = endpoint();
  if (!url) return { skipped: true };
  try {
    const response = await fetch(url,{headers:{Authorization:"Bearer "+env.botStatsSecret},signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error("NEXUS CONTROL respondió HTTP "+response.status);
    const data=await response.json();
    if(!Array.isArray(data?.configs))throw new Error("Configuraciones de Diagnóstico no válidas.");
    let applied=0;
    for(const item of data.configs){
      if(!/^[0-9]{17,20}$/.test(item?.guildId||"")||!item.config||!item.updatedAt)continue;
      if(client&&!client.guilds.cache.has(item.guildId))continue;
      const result=await pool.query(`
        INSERT INTO diagnostics_settings (guild_id,enabled,control_updated_at,updated_at)
        VALUES ($1,$2,$3,NOW())
        ON CONFLICT (guild_id) DO UPDATE SET
          enabled=EXCLUDED.enabled,
          control_updated_at=EXCLUDED.control_updated_at,
          updated_at=NOW()
        WHERE diagnostics_settings.control_updated_at IS NULL
           OR diagnostics_settings.control_updated_at < EXCLUDED.control_updated_at
        RETURNING guild_id
      `,[item.guildId,item.config.enabled===true,item.updatedAt]);
      if(result.rowCount)applied++;
    }
    if(applied)console.log("[DIAGNÓSTICO] Configuraciones sincronizadas: "+applied+" servidor(es).");
    return {success:true,applied};
  }catch(error){
    console.error("[DIAGNÓSTICO] Error sincronizando NEXUS CONTROL:",error);
    return {success:false};
  }
}

async function checkChannel(guild,channelId,label,checks){
  if(!channelId){
    checks.push({label,ok:false,detail:"No hay ningún canal configurado para esta función.",critical:false});
    return;
  }
  const channel=await guild.channels.fetch(channelId).catch(()=>null);
  checks.push({
    label,
    ok:Boolean(channel),
    detail:channel?"Canal configurado disponible.":"El canal configurado no existe o el bot no puede consultarlo.",
    critical:false
  });
}

async function collectDiagnostics(client,guild){
  const checks=[];
  const me=guild.members.me || await guild.members.fetchMe().catch(()=>null);
  checks.push({label:"Conexión con Discord",ok:client.isReady(),detail:client.isReady()?"Gateway conectado.":"El cliente no está listo.",critical:true});
  checks.push({label:"Latencia de Discord",ok:client.ws.ping>=0,detail:client.ws.ping>=0?client.ws.ping+" ms":"Sin respuesta del gateway.",critical:true});

  let databaseOk=false;
  try{await pool.query("SELECT 1");databaseOk=true;}catch(error){console.error("[DIAGNÓSTICO] Error consultando PostgreSQL:",error);}
  checks.push({label:"Base de datos PostgreSQL",ok:databaseOk,detail:databaseOk?"Conexión y consulta correctas.":"No se pudo ejecutar una consulta de comprobación.",critical:true});

  const required=[
    ["ViewChannel","Ver canales",true],
    ["SendMessages","Enviar mensajes",true],
    ["EmbedLinks","Insertar enlaces y embeds",true],
    ["ReadMessageHistory","Leer historial",false],
    ["ManageRoles","Gestionar roles",false],
    ["ManageChannels","Gestionar canales",false],
    ["ManageMessages","Gestionar mensajes",false],
    ["ModerateMembers","Moderar miembros",false],
    ["KickMembers","Expulsar miembros",false],
    ["BanMembers","Banear miembros",false],
    ["ViewAuditLog","Ver registro de auditoría",false],
    ["ManageWebhooks","Gestionar webhooks",false],
    ["Connect","Conectar a voz",false],
    ["Speak","Hablar en voz",false]
  ];
  for(const [permission,label,critical] of required){
    const flag=PermissionFlagsBits[permission];
    const ok=Boolean(me&&flag&&me.permissions.has(flag));
    checks.push({label:"Permiso: "+label,ok,detail:ok?"Permiso concedido.":"NEXUS BOT no tiene este permiso en el servidor.",critical});
  }

  const intents=[
    ["GuildMembers",GatewayIntentBits.GuildMembers,"Miembros"],
    ["GuildMessages",GatewayIntentBits.GuildMessages,"Mensajes de servidor"],
    ["MessageContent",GatewayIntentBits.MessageContent,"Contenido de mensajes"],
    ["GuildVoiceStates",GatewayIntentBits.GuildVoiceStates,"Estados de voz"],
    ["GuildModeration",GatewayIntentBits.GuildModeration,"Moderación y auditoría"]
  ];
  for(const [key,flag,label] of intents){
    const ok=client.options.intents.has(flag);
    checks.push({label:"Intent: "+label,ok,detail:ok?"El intent está solicitado en el código; su aprobación en el portal de Discord se comprueba por separado.":"Intent no habilitado en el código del bot.",critical:false});
  }

  const configTables=[
    {table:"community_settings",columns:[["welcome_enabled","welcome_channel_id","Canal de bienvenida"],["goodbye_enabled","goodbye_channel_id","Canal de despedidas"],["presentation_enabled","presentation_channel_id","Canal de presentaciones"]]},
    {table:"levels_settings",columns:[["enabled","level_up_channel_id","Canal de subida de nivel"]]},
    {table:"tickets_settings",columns:[["enabled","panel_channel_id","Canal del panel de tickets"],["enabled","log_channel_id","Canal de registros"]]},
    {table:"verification_settings",columns:[["enabled","panel_channel_id","Canal de verificación"]]}
  ];
  for(const item of configTables){
    try{
      const result=await pool.query("SELECT * FROM "+item.table+" WHERE guild_id=$1",[guild.id]);
      const row=result.rows[0];
      if(!row)continue;
      for(const [enabledColumn,channelColumn,label] of item.columns){
        if(row[enabledColumn]===true)await checkChannel(guild,row[channelColumn],label,checks);
      }
    }catch(error){
      console.warn("[DIAGNÓSTICO] No se pudo comprobar "+item.table+":",error?.message||error);
    }
  }
  const errors=checks.filter(item=>!item.ok&&item.critical).length;
  const warnings=checks.filter(item=>!item.ok&&!item.critical).length;
  const status=errors?"error":warnings?"warning":"ok";
  return {checks,status,summary:{total:checks.length,passed:checks.length-errors-warnings,errors,warnings,ping:client.ws.ping}};
}

function reportEmbed(guild,report){
  const color=report.status==="error"?0xed4245:report.status==="warning"?0xfaa61a:0x57f287;
  const embed=new EmbedBuilder().setColor(color).setTitle("NEXUS BOT · Diagnóstico")
    .setDescription("Servidor: **"+guild.name+"**\nResultado: **"+(report.status==="ok"?"Correcto":report.status==="warning"?"Advertencias":"Errores críticos")+"**\nComprobaciones: "+report.summary.passed+"/"+report.summary.total+" correctas · "+report.summary.warnings+" advertencias · "+report.summary.errors+" errores críticos.")
    .setTimestamp();
  const grouped=[
    {name:"Conexión y servicios",items:report.checks.slice(0,3)},
    {name:"Permisos de Discord",items:report.checks.slice(3,10)},
    {name:"Permisos adicionales",items:report.checks.slice(10,17)},
    {name:"Intents del bot",items:report.checks.slice(17,22)},
    {name:"Canales configurados",items:report.checks.slice(22)}
  ];
  for(const group of grouped){
    if(!group.items.length)continue;
    const value=group.items.map(item=>(item.ok?"✅":"⚠️")+" **"+item.label+"**\n"+item.detail).join("\n").slice(0,1024);
    embed.addFields({name:group.name,value});
  }
  embed.setFooter({text:"El diagnóstico solo informa; no modifica la configuración."});
  return embed;
}

export async function handleDiagnosticsInteraction(interaction){
  if(!interaction.isChatInputCommand()||interaction.commandName!=="diagnostico")return;
  if(!interaction.guild){
    await interaction.reply({embeds:[new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Servidor requerido").setDescription("Este comando solo puede utilizarse dentro de un servidor.")],ephemeral:true});
    return;
  }
  try{
    const setting=await pool.query("SELECT enabled FROM diagnostics_settings WHERE guild_id=$1",[interaction.guild.id]);
    if(setting.rows[0]?.enabled!==true){
      await interaction.reply({embeds:[new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Módulo desactivado").setDescription("Activa Diagnóstico desde NEXUS CONTROL.")],ephemeral:true});
      return;
    }
    const subcommand=interaction.options.getSubcommand();
    if(subcommand==="historial"){
      if(!await isPermanentPremium(interaction.guild.id)){
        await interaction.reply({embeds:[new EmbedBuilder().setColor(0xfaa61a).setTitle("NEXUS BOT · Función PREMIUM").setDescription("El historial de diagnósticos requiere NEXUS BOT PREMIUM.")],ephemeral:true});
        return;
      }
      const result=await pool.query("SELECT id,status,summary,created_at FROM diagnostics_reports WHERE guild_id=$1 ORDER BY created_at DESC LIMIT 10",[interaction.guild.id]);
      const lines=result.rows.map(row=>{
        const icon=row.status==="ok"?"✅":row.status==="warning"?"⚠️":"❌";
        return icon+" **#"+row.id+"** · "+new Date(row.created_at).toLocaleString("es-ES",{timeZone:DEFAULT_TIMEZONE})+" · "+(row.summary?.passed||0)+"/"+(row.summary?.total||0)+" correctas";
      });
      await interaction.reply({embeds:[new EmbedBuilder().setColor(0x397ce2).setTitle("NEXUS BOT · Historial de diagnósticos").setDescription(lines.length?lines.join("\n"):"Todavía no hay diagnósticos guardados.")],ephemeral:true});
      return;
    }
    await interaction.deferReply({ephemeral:true});
    const report=await collectDiagnostics(interaction.client,interaction.guild);
    if(await isPermanentPremium(interaction.guild.id)){
      await pool.query("INSERT INTO diagnostics_reports (guild_id,requested_by,status,summary) VALUES ($1,$2,$3,$4::jsonb)",[interaction.guild.id,interaction.user.id,report.status,JSON.stringify(report.summary)]);
      await pool.query("DELETE FROM diagnostics_reports WHERE guild_id=$1 AND id NOT IN (SELECT id FROM diagnostics_reports WHERE guild_id=$1 ORDER BY created_at DESC LIMIT 50)",[interaction.guild.id]);
    }
    await interaction.editReply({embeds:[reportEmbed(interaction.guild,report)]});
  }catch(error){
    console.error("[DIAGNÓSTICO] Error ejecutando comprobaciones:",error);
    const payload={embeds:[new EmbedBuilder().setColor(0xed4245).setTitle("NEXUS BOT · Error de diagnóstico").setDescription("No se pudo completar el diagnóstico. Revisa los registros del bot.")],ephemeral:true};
    if(interaction.deferred||interaction.replied)await interaction.followUp(payload).catch(()=>null);
    else await interaction.reply(payload).catch(()=>null);
  }
}
