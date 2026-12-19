import { EmbedBuilder, SlashCommandBuilder, PermissionFlagsBits } from "discord.js";
import { pool } from "../database/database.js";
import { replyEmbed } from "./embed-messages.js";

const COLOR=0x5865f2;
const PREMIUM="premium_permanent";
const FREE_MAX=7*1440;
const PREMIUM_MAX=365*1440;
let processingTemporaryRoles=false;

export const temporaryRolesCommandDefinitions=[
  new SlashCommandBuilder()
    .setName("roltemporal")
    .setDescription("Gestiona roles con duración limitada.")
    .addSubcommand(sub=>sub.setName("asignar").setDescription("Asigna un rol temporal.")
      .addUserOption(option=>option.setName("miembro").setDescription("Miembro destinatario.").setRequired(true))
      .addRoleOption(option=>option.setName("rol").setDescription("Rol que se asignará.").setRequired(true))
      .addIntegerOption(option=>option.setName("duracion").setDescription("Duración en minutos.").setMinValue(1).setMaxValue(PREMIUM_MAX).setRequired(true))
      .addStringOption(option=>option.setName("motivo").setDescription("Motivo obligatorio.").setMaxLength(500).setRequired(true))
      .addIntegerOption(option=>option.setName("inicio").setDescription("Inicio programado (Unix timestamp, solo PREMIUM).").setMinValue(1)))
    .addSubcommand(sub=>sub.setName("renovar").setDescription("Renueva una asignación activa (PREMIUM).")
      .addIntegerOption(option=>option.setName("id").setDescription("ID de asignación.").setRequired(true))
      .addIntegerOption(option=>option.setName("duracion").setDescription("Minutos adicionales.").setMinValue(1).setMaxValue(PREMIUM_MAX).setRequired(true))
      .addStringOption(option=>option.setName("motivo").setDescription("Motivo obligatorio.").setMaxLength(500).setRequired(true)))
    .addSubcommand(sub=>sub.setName("listar").setDescription("Lista roles temporales activos y programados.")
      .addUserOption(option=>option.setName("miembro").setDescription("Filtrar por miembro.")))
    .addSubcommand(sub=>sub.setName("retirar").setDescription("Retira o cancela una asignación temporal.")
      .addIntegerOption(option=>option.setName("id").setDescription("ID de asignación.").setRequired(true))
      .addStringOption(option=>option.setName("motivo").setDescription("Motivo obligatorio.").setMaxLength(500).setRequired(true)))
    .toJSON()
];

const makeEmbed=(title,description,color=COLOR)=>new EmbedBuilder()
  .setColor(color).setTitle(title).setDescription(description)
  .setFooter({text:"NEXUS BOT · Roles temporales"}).setTimestamp();

async function getConfig(guildId){
  const result=await pool.query("SELECT * FROM temporary_roles_settings WHERE guild_id=$1",[guildId]);
  return result.rows[0]||null;
}
async function isPremium(guildId){
  const result=await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1",[guildId]);
  return result.rows[0]?.premium_status===PREMIUM;
}
function canManage(interaction,config){
  if(interaction.guild?.ownerId===interaction.user.id)return true;
  const permissions=interaction.memberPermissions;
  if(permissions?.has(PermissionFlagsBits.Administrator)
    ||permissions?.has(PermissionFlagsBits.ManageRoles)
    ||permissions?.has(PermissionFlagsBits.ModerateMembers)
    ||permissions?.has(PermissionFlagsBits.ManageMessages))return true;
  return (Array.isArray(config.staff_role_ids)?config.staff_role_ids:[])
    .some(roleId=>interaction.member?.roles?.cache?.has(roleId));
}
function manageable(role,guild){
  const botMember=guild.members.me;
  return Boolean(role&&role.id!==guild.id&&!role.managed&&botMember
    &&botMember.permissions.has(PermissionFlagsBits.ManageRoles)
    &&role.position<botMember.roles.highest.position);
}
function premiumMaxMinutes(config){
  const days=Math.max(7,Math.min(365,Number(config.premium_options?.max_duration_days)||365));
  return days*1440;
}
async function appendFailure(id,message){
  await pool.query("UPDATE temporary_role_assignments SET status='failed',reason=LEFT(reason || E'\\n[Incidencia] ' || $2,500),updated_at=NOW() WHERE id=$1 AND status IN ('active','scheduled','activating')",[id,String(message).slice(0,200)]);
}
async function listAssignments(interaction){
  const member=interaction.options.getUser("miembro");
  const values=[interaction.guildId];
  let filter="guild_id=$1 AND status IN ('active','scheduled','activating') AND expires_at>NOW()";
  if(member){values.push(member.id);filter+=" AND user_id=$2";}
  const result=await pool.query("SELECT * FROM temporary_role_assignments WHERE "+filter+" ORDER BY starts_at,expires_at LIMIT 25",values);
  const description=(result.rows.map(row=>
    "**#"+row.id+"** "+(row.status==="scheduled"?"🕒 Programado":row.status==="activating"?"⚙️ Activando":"🟢 Activo")
    +" · <@&"+row.role_id+"> → <@"+row.user_id+">"
    +"\nInicio: <t:"+Math.floor(new Date(row.starts_at).getTime()/1000)+":F>"
    +" · Caduca: <t:"+Math.floor(new Date(row.expires_at).getTime()/1000)+":R>"
    +"\nMotivo: "+row.reason
  ).join("\n\n")||"No hay asignaciones activas ni programadas.").slice(0,4000);
  return interaction.reply({embeds:[makeEmbed("📋 Roles temporales",description)],ephemeral:true,allowedMentions:{parse:[]}});
}
async function renewAssignment(interaction,config){
  const id=interaction.options.getInteger("id",true);
  const minutes=interaction.options.getInteger("duracion",true);
  const reason=interaction.options.getString("motivo",true).trim();
  if(!reason)return replyEmbed(interaction,{content:"El motivo es obligatorio.",ephemeral:true});
  if(!(await isPremium(interaction.guildId))||config.premium_options?.allow_renewals!==true){
    return replyEmbed(interaction,{content:"La renovación requiere PREMIUM permanente y estar activada en NEXUS CONTROL.",ephemeral:true});
  }
  const maxMinutes=premiumMaxMinutes(config);
  if(minutes>maxMinutes)return replyEmbed(interaction,{content:"La renovación supera la duración máxima PREMIUM configurada.",ephemeral:true});
  const db=await pool.connect();
  let updated;
  try{
    await db.query("BEGIN");
    const found=await db.query("SELECT * FROM temporary_role_assignments WHERE id=$1 AND guild_id=$2 AND status='active' FOR UPDATE",[id,interaction.guildId]);
    const assignment=found.rows[0];
    if(!assignment||new Date(assignment.expires_at).getTime()<=Date.now()){
      await db.query("ROLLBACK");
      return replyEmbed(interaction,{content:"No existe esa asignación activa o ya ha caducado.",ephemeral:true});
    }
    const proposed=new Date(Math.max(Date.now(),new Date(assignment.expires_at).getTime())+minutes*60000);
    if(proposed.getTime()>Date.now()+maxMinutes*60000){
      await db.query("ROLLBACK");
      return replyEmbed(interaction,{content:"La renovación superaría el máximo total de "+Math.round(maxMinutes/1440)+" días desde ahora.",ephemeral:true});
    }
    updated=await db.query(
      "UPDATE temporary_role_assignments SET expires_at=$2,reason=LEFT(reason || E'\\nRenovación: ' || $3,500),updated_at=NOW() WHERE id=$1 AND status='active' RETURNING expires_at",
      [id,proposed,reason]
    );
    await db.query("COMMIT");
  }catch(error){
    await db.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{db.release();}
  if(!updated?.rowCount)return replyEmbed(interaction,{content:"No se pudo renovar esa asignación.",ephemeral:true});
  return interaction.reply({embeds:[makeEmbed("🔄 Rol temporal renovado",
    "Asignación: **#"+id+"**\nNueva caducidad: <t:"+Math.floor(new Date(updated.rows[0].expires_at).getTime()/1000)+":F>\nMotivo: "+reason)],ephemeral:true});
}
async function revokeAssignment(interaction){
  const id=interaction.options.getInteger("id",true);
  const reason=interaction.options.getString("motivo",true).trim();
  if(!reason)return replyEmbed(interaction,{content:"El motivo es obligatorio.",ephemeral:true});
  const result=await pool.query("SELECT * FROM temporary_role_assignments WHERE id=$1 AND guild_id=$2 AND status IN ('active','scheduled','activating')",[id,interaction.guildId]);
  const assignment=result.rows[0];
  if(!assignment)return replyEmbed(interaction,{content:"No existe esa asignación activa o programada.",ephemeral:true});
  if(assignment.status==="active"||assignment.status==="activating"){
    const member=await interaction.guild.members.fetch(assignment.user_id).catch(()=>null);
    const role=await interaction.guild.roles.fetch(assignment.role_id).catch(()=>null);
    if(member?.roles.cache.has(assignment.role_id)){
      if(!manageable(role,interaction.guild))return replyEmbed(interaction,{content:"No puedo retirar ese rol por permisos o jerarquía.",ephemeral:true});
      await member.roles.remove(role,reason);
    }
  }
  const updated=await pool.query("UPDATE temporary_role_assignments SET status='revoked',reason=LEFT(reason || E'\\nRetirada: ' || $2,500),updated_at=NOW() WHERE id=$1 AND status IN ('active','scheduled','activating') RETURNING id",[id,reason]);
  if(!updated.rowCount)return replyEmbed(interaction,{content:"La asignación ya había cambiado de estado.",ephemeral:true});
  return interaction.reply({embeds:[makeEmbed("🗑️ Asignación retirada","La asignación **#"+id+"** ha sido retirada o cancelada.\nMotivo: "+reason)],ephemeral:true});
}
async function assignRole(interaction,config){
  const member=interaction.options.getMember("miembro");
  const role=interaction.options.getRole("rol");
  const minutes=interaction.options.getInteger("duracion",true);
  const reason=interaction.options.getString("motivo",true).trim();
  const startUnix=interaction.options.getInteger("inicio");
  const premium=await isPremium(interaction.guildId);
  if(!member||member.user.bot||!reason)return replyEmbed(interaction,{content:"Indica un miembro válido y un motivo obligatorio.",ephemeral:true});
  if(member.roles.cache.has(role.id))return replyEmbed(interaction,{content:"Ese miembro ya tiene el rol seleccionado; no se creará una asignación que luego pueda retirarlo por error.",ephemeral:true});
  if(!manageable(role,interaction.guild))return replyEmbed(interaction,{content:"No puedo gestionar ese rol. Comprueba permisos y jerarquía.",ephemeral:true});
  const allowed=Array.isArray(config.allowed_role_ids)?config.allowed_role_ids:[];
  if(allowed.length&&!allowed.includes(role.id))return replyEmbed(interaction,{content:"Ese rol no está permitido en NEXUS CONTROL.",ephemeral:true});
  const excluded=Array.isArray(config.excluded_role_ids)?config.excluded_role_ids:[];
  if(excluded.some(id=>member.roles.cache.has(id)))return replyEmbed(interaction,{content:"No se puede asignar el rol: el miembro tiene un rol excluido configurado en NEXUS CONTROL.",ephemeral:true});
  const maxMinutes=premium?premiumMaxMinutes(config):FREE_MAX;
  if(minutes>maxMinutes)return replyEmbed(interaction,{content:premium?"La duración máxima PREMIUM configurada es de "+Math.round(maxMinutes/1440)+" días.":"FREE permite hasta 7 días; PREMIUM amplía el límite según la configuración del panel.",ephemeral:true});
  const starts=startUnix?new Date(startUnix*1000):new Date();
  if(startUnix&&(!premium||starts.getTime()<Date.now()+60000||starts.getTime()>Date.now()+30*86400000))return replyEmbed(interaction,{content:"La programación requiere PREMIUM y una fecha entre 1 minuto y 30 días en el futuro.",ephemeral:true});
  const duplicate=await pool.query("SELECT id FROM temporary_role_assignments WHERE guild_id=$1 AND user_id=$2 AND role_id=$3 AND status IN ('active','scheduled')",[interaction.guildId,member.id,role.id]);
  if(duplicate.rowCount)return replyEmbed(interaction,{content:"Ese miembro ya tiene una asignación activa o programada de ese rol.",ephemeral:true});
  const expires=new Date(starts.getTime()+minutes*60000);
  const status=startUnix?"scheduled":"active";
  const saved=await pool.query(
    "INSERT INTO temporary_role_assignments(guild_id,user_id,role_id,assigned_by,reason,starts_at,expires_at,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
    [interaction.guildId,member.id,role.id,interaction.user.id,reason,starts,expires,status]
  );
  if(!startUnix){
    try{await member.roles.add(role,reason);}
    catch(error){
      await pool.query("UPDATE temporary_role_assignments SET status='failed',reason=LEFT(reason || E'\\n[Error de asignación] ' || $2,500),updated_at=NOW() WHERE id=$1",[saved.rows[0].id,String(error?.message||"No se pudo añadir el rol.").slice(0,200)]);
      throw error;
    }
  }
  return interaction.reply({embeds:[makeEmbed(startUnix?"🕒 Rol temporal programado":"⏳ Rol temporal asignado",
    "Miembro: <@"+member.id+">\nRol: <@&"+role.id+">\nDuración: **"+minutes+" minutos**\nInicio: <t:"+Math.floor(starts.getTime()/1000)+":F>\nCaduca: <t:"+Math.floor(expires.getTime()/1000)+":F>\nMotivo: "+reason+"\nID: **#"+saved.rows[0].id+"**")],ephemeral:true,allowedMentions:{parse:[]}});
}
export async function handleTemporaryRolesInteraction(interaction){
  if(!interaction.isChatInputCommand()||interaction.commandName!=="roltemporal")return;
  if(!interaction.inGuild())return replyEmbed(interaction,{content:"Roles temporales solo funciona dentro de un servidor.",ephemeral:true});
  try{
    const config=await getConfig(interaction.guildId);
    if(!config?.enabled)return replyEmbed(interaction,{content:"El módulo Roles temporales está desactivado. Actívalo desde NEXUS CONTROL.",ephemeral:true});
    if(!canManage(interaction,config))return replyEmbed(interaction,{content:"Necesitas ser propietario, administrador o moderador con permisos de moderación/gestión de roles, o tener un rol autorizado en NEXUS CONTROL.",ephemeral:true});
    const subcommand=interaction.options.getSubcommand();
    if(subcommand==="listar")return await listAssignments(interaction);
    if(subcommand==="renovar")return await renewAssignment(interaction,config);
    if(subcommand==="retirar")return await revokeAssignment(interaction);
    return await assignRole(interaction,config);
  }catch(error){
    console.error("[ROLES TEMPORALES] Error:",error);
    return replyEmbed(interaction,{content:"No se pudo completar la operación. Revisa permisos, jerarquía y registros.",ephemeral:true});
  }
}
async function markAssignmentFailed(id,message){
  await pool.query("UPDATE temporary_role_assignments SET status='failed',reason=LEFT(reason || E'\\n[Incidencia] ' || $2,500),updated_at=NOW() WHERE id=$1 AND status IN ('scheduled','activating')",[id,String(message).slice(0,200)]);
}
export async function processExpiredTemporaryRoles(client){
  if(processingTemporaryRoles)return 0;
  processingTemporaryRoles=true;
  try{
  await pool.query("UPDATE temporary_role_assignments SET status='expired',updated_at=NOW() WHERE status IN ('scheduled','activating') AND expires_at<=NOW()");
  const scheduled=await pool.query("SELECT * FROM temporary_role_assignments WHERE status IN ('scheduled','activating') AND starts_at<=NOW() AND expires_at>NOW() ORDER BY starts_at LIMIT 100");
  for(const assignment of scheduled.rows){
    const guild=client.guilds.cache.get(assignment.guild_id);
    if(!guild){await markAssignmentFailed(assignment.id,"El bot ya no está en el servidor.");continue;}
    const member=await guild.members.fetch(assignment.user_id).catch(()=>null);
    const role=await guild.roles.fetch(assignment.role_id).catch(()=>null);
    if(!member){await markAssignmentFailed(assignment.id,"El miembro ya no está en el servidor.");continue;}
    if(!role){await markAssignmentFailed(assignment.id,"El rol ya no existe.");continue;}
    if(assignment.status==="scheduled"){
      if(member.roles.cache.has(role.id)){await markAssignmentFailed(assignment.id,"El miembro ya tenía el rol antes del inicio programado.");continue;}
      const settings=await getConfig(assignment.guild_id);
      if(!settings?.enabled){await markAssignmentFailed(assignment.id,"El módulo se desactivó antes del inicio programado.");continue;}
      const allowed=Array.isArray(settings.allowed_role_ids)?settings.allowed_role_ids:[];
      if(allowed.length&&!allowed.includes(role.id)){await markAssignmentFailed(assignment.id,"El rol dejó de estar permitido antes del inicio programado.");continue;}
      const excluded=Array.isArray(settings.excluded_role_ids)?settings.excluded_role_ids:[];
      if(excluded.some(id=>member.roles.cache.has(id))){await markAssignmentFailed(assignment.id,"El miembro obtuvo un rol excluido antes del inicio programado.");continue;}
      if(!manageable(role,guild)){console.error("[ROLES TEMPORALES] El rol #"+role.id+" no es gestionable; se reintentará la asignación #"+assignment.id+".");continue;}
      const claimed=await pool.query("UPDATE temporary_role_assignments SET status='activating',updated_at=NOW() WHERE id=$1 AND status='scheduled' RETURNING id",[assignment.id]);
      if(!claimed.rowCount)continue;
    }
    try{
      if(!member.roles.cache.has(role.id))await member.roles.add(role,"Inicio de asignación temporal programada.");
      const activated=await pool.query("UPDATE temporary_role_assignments SET status='active',updated_at=NOW() WHERE id=$1 AND status='activating' RETURNING id",[assignment.id]);
      if(!activated.rowCount&&member.roles.cache.has(role.id))await member.roles.remove(role,"La asignación temporal fue cancelada antes de activarse.");
    }catch(error){
      console.error("[ROLES TEMPORALES] Error al activar asignación programada #"+assignment.id+"; se reintentará.",error);
    }
  }
  const due=await pool.query("SELECT * FROM temporary_role_assignments WHERE status='active' AND expires_at<=NOW() ORDER BY expires_at LIMIT 100");
  for(const assignment of due.rows){
    const guild=client.guilds.cache.get(assignment.guild_id);
    if(!guild){await pool.query("UPDATE temporary_role_assignments SET status='failed',updated_at=NOW() WHERE id=$1 AND status='active'",[assignment.id]);continue;}
    const member=await guild.members.fetch(assignment.user_id).catch(()=>null);
    const role=await guild.roles.fetch(assignment.role_id).catch(()=>null);
    if(!member||!role){
      await pool.query("UPDATE temporary_role_assignments SET status='expired',updated_at=NOW() WHERE id=$1 AND status='active'",[assignment.id]);
      continue;
    }
    if(member.roles.cache.has(role.id)){
      if(!manageable(role,guild)){
        console.error("[ROLES TEMPORALES] El rol #"+role.id+" no es gestionable; se reintentará la expiración #"+assignment.id+".");
        continue;
      }
      try{await member.roles.remove(role,"La asignación temporal ha caducado.");}
      catch(error){console.error("[ROLES TEMPORALES] Error al retirar el rol de la asignación #"+assignment.id,error);continue;}
    }
    await pool.query("UPDATE temporary_role_assignments SET status='expired',updated_at=NOW() WHERE id=$1 AND status='active'",[assignment.id]);
  }
  return scheduled.rowCount+due.rowCount;
  }finally{processingTemporaryRoles=false;}
}
