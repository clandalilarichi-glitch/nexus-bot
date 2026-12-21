import { SlashCommandBuilder, EmbedBuilder, PermissionFlagsBits } from "discord.js";
import { pool } from "../database/database.js";
import { replyEmbed } from "./embed-messages.js";

const COLOR=0x5865f2;
const PREMIUM="premium_permanent";
let processing=false;

export const remindersCommandDefinitions=[
  new SlashCommandBuilder().setName("recordatorio").setDescription("Crea y gestiona tus recordatorios.")
    .addSubcommand(sub=>sub.setName("crear").setDescription("Programa un recordatorio.")
      .addStringOption(o=>o.setName("mensaje").setDescription("Texto del recordatorio.").setMinLength(2).setMaxLength(1000).setRequired(true))
      .addStringOption(o=>o.setName("fecha").setDescription("Fecha ISO 8601 con zona horaria, por ejemplo 2026-12-22T18:30:00+01:00").setMaxLength(40).setRequired(true))
      .addStringOption(o=>o.setName("tipo").setDescription("Dónde recibir el aviso.").addChoices({name:"Privado (mensaje directo)",value:"personal"},{name:"Canal del servidor (Premium)",value:"channel"}).setRequired(false))
      .addChannelOption(o=>o.setName("canal").setDescription("Canal de destino (Premium).").setRequired(false))
      .addStringOption(o=>o.setName("repeticion").setDescription("Repetición (Premium).").addChoices({name:"No repetir",value:"none"},{name:"Cada día",value:"daily"},{name:"Cada semana",value:"weekly"},{name:"Cada mes",value:"monthly"}).setRequired(false)))
    .addSubcommand(sub=>sub.setName("listar").setDescription("Consulta tus recordatorios pendientes."))
    .addSubcommand(sub=>sub.setName("cancelar").setDescription("Cancela uno de tus recordatorios.")
      .addIntegerOption(o=>o.setName("id").setDescription("ID del recordatorio.").setMinValue(1).setRequired(true)))
    .toJSON()
];

function parseDate(value){
  const match=/^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})(?::(\\d{2}))?(?:\\.\\d{1,3})?(Z|[+-](\\d{2}):?(\\d{2}))$/.exec(value||"");
  if(!match) return null;
  const [,yearText,monthText,dayText,hourText,minuteText,secondText,zone,offsetHourText,offsetMinuteText]=match;
  const year=Number(yearText),month=Number(monthText),day=Number(dayText),hour=Number(hourText),minute=Number(minuteText),second=Number(secondText||0);
  const daysInMonth=new Date(Date.UTC(year,month,0)).getUTCDate();
  if(month<1||month>12||day<1||day>daysInMonth||hour>23||minute>59||second>59) return null;
  if(zone!=="Z"&&(Number(offsetHourText)>14||Number(offsetMinuteText)>59||(Number(offsetHourText)===14&&Number(offsetMinuteText)!==0))) return null;
  const date=new Date(value);
  return Number.isNaN(date.getTime())||date.getTime()<=Date.now()?null:date;
}
async function getSettings(guildId){
  const result=await pool.query("SELECT * FROM reminders_settings WHERE guild_id=$1",[guildId]);
  return result.rows[0]||null;
}
async function isPremium(guildId){
  const result=await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1",[guildId]);
  return result.rows[0]?.premium_status===PREMIUM;
}
async function canManage(interaction,settings){
  if(interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)||interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  const allowed=Array.isArray(settings?.staff_role_ids)?settings.staff_role_ids:[];
  if(!allowed.length) return false;
  const roles=interaction.member?.roles;
  if(Array.isArray(roles)) return allowed.some(id=>roles.includes(id));
  if(roles?.cache) return allowed.some(id=>roles.cache.has(id));
  const member=await interaction.guild.members.fetch(interaction.user.id).catch(()=>null);
  return allowed.some(id=>member?.roles?.cache?.has(id));
}
function nextOccurrence(date,recurrence){
  const next=new Date(date);
  if(recurrence==="daily") next.setUTCDate(next.getUTCDate()+1);
  else if(recurrence==="weekly") next.setUTCDate(next.getUTCDate()+7);
  else if(recurrence==="monthly") {
    const day=next.getUTCDate();
    next.setUTCDate(1);
    next.setUTCMonth(next.getUTCMonth()+1);
    const lastDay=new Date(Date.UTC(next.getUTCFullYear(),next.getUTCMonth()+1,0)).getUTCDate();
    next.setUTCDate(Math.min(day,lastDay));
  }
  return next;
}
function reminderEmbed(row,personal=false){
  const due=Math.floor(new Date(row.due_at).getTime()/1000);
  return new EmbedBuilder().setColor(COLOR).setTitle("⏰ Recordatorio")
    .setDescription(String(row.message).slice(0,4000))
    .addFields({name:"Programado",value:"<t:"+due+":F> (<t:"+due+":R>)",inline:false},
      {name:"ID",value:"#"+row.id,inline:true})
    .setFooter({text:"NEXUS BOT · Recordatorios"+(personal?" · Privado":"")}).setTimestamp();
}
async function createReminder(interaction){
  const settings=await getSettings(interaction.guildId);
  if(!settings?.enabled) return replyEmbed(interaction,{content:"El módulo Recordatorios está desactivado. Un administrador puede activarlo desde NEXUS CONTROL.",ephemeral:true});
  const premium=await isPremium(interaction.guildId);
  const message=interaction.options.getString("mensaje",true).trim();
  const due=parseDate(interaction.options.getString("fecha",true));
  const type=interaction.options.getString("tipo")||"personal";
  const recurrence=interaction.options.getString("repeticion")||"none";
  if(message.length<2) return replyEmbed(interaction,{content:"Escribe un recordatorio de al menos 2 caracteres.",ephemeral:true});
  if(!due) return replyEmbed(interaction,{content:"La fecha no es válida o ya ha pasado. Incluye la zona horaria en formato ISO 8601.",ephemeral:true});
  if((type==="channel"||recurrence!=="none")&&!premium) return replyEmbed(interaction,{content:"Los recordatorios en canales y las repeticiones están disponibles con NEXUS BOT PREMIUM.",ephemeral:true});
  if(type==="channel"&&!await canManage(interaction,settings)) return replyEmbed(interaction,{content:"Necesitas Administrador, Gestionar servidor o un rol autorizado en CONTROL para programar avisos en canales.",ephemeral:true});
  const selectedChannel=interaction.options.getChannel("canal");
  const channel=type==="channel"?(selectedChannel|| (settings.announcement_channel_id?await interaction.guild.channels.fetch(settings.announcement_channel_id).catch(()=>null):null)):null;
  if(type==="channel"&&(!channel?.isTextBased()||!channel.send)) return replyEmbed(interaction,{content:"Selecciona un canal de texto válido o configura el canal de avisos en CONTROL.",ephemeral:true});
  if(type==="channel"){
    const permissions=interaction.guild.members.me?channel.permissionsFor(interaction.guild.members.me):null;
    if(!permissions?.has(PermissionFlagsBits.ViewChannel)||!permissions.has(PermissionFlagsBits.SendMessages)||!permissions.has(PermissionFlagsBits.EmbedLinks)) return replyEmbed(interaction,{content:"El bot necesita ver el canal y tener permisos para enviar mensajes y embeds.",ephemeral:true});
  }
  const limit=premium?Number(settings.premium_user_limit||50):Number(settings.free_user_limit||10);
  const count=await pool.query("SELECT COUNT(*)::int AS count FROM reminders WHERE guild_id=$1 AND user_id=$2 AND status='pending'",[interaction.guildId,interaction.user.id]);
  if(Number(count.rows[0]?.count||0)>=limit) return replyEmbed(interaction,{content:"Has alcanzado el límite de "+limit+" recordatorios pendientes por usuario en este servidor.",ephemeral:true});
  const inserted=await pool.query(
    "INSERT INTO reminders(guild_id,user_id,delivery_type,channel_id,message,due_at,recurrence) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,due_at,message",
    [interaction.guildId,interaction.user.id,type,type==="channel"?channel.id:null,message,due.toISOString(),recurrence]
  );
  const row=inserted.rows[0];
  const embed=new EmbedBuilder().setColor(COLOR).setTitle("✅ Recordatorio programado")
    .setDescription("**"+message.slice(0,1000)+"**")
    .addFields({name:"Fecha",value:"<t:"+Math.floor(new Date(row.due_at).getTime()/1000)+":F>",inline:true},
      {name:"Entrega",value:type==="channel"?"Canal":"Mensaje privado",inline:true},
      {name:"Repetición",value:recurrence==="none"?"No":({daily:"Diaria",weekly:"Semanal",monthly:"Mensual"}[recurrence]),inline:true},
      {name:"ID",value:"#"+row.id,inline:true})
    .setFooter({text:"NEXUS BOT · Recordatorios"}).setTimestamp();
  return replyEmbed(interaction,{embeds:[embed],ephemeral:true});
}
async function listReminders(interaction){
  const result=await pool.query("SELECT id,message,due_at,delivery_type,recurrence FROM reminders WHERE guild_id=$1 AND user_id=$2 AND status='pending' ORDER BY due_at ASC LIMIT 15",[interaction.guildId,interaction.user.id]);
  if(!result.rows.length) return replyEmbed(interaction,{content:"No tienes recordatorios pendientes.",ephemeral:true});
  const embed=new EmbedBuilder().setColor(COLOR).setTitle("⏰ Tus recordatorios")
    .setDescription(result.rows.map(row=>{
      const due=Math.floor(new Date(row.due_at).getTime()/1000);
      const repeat=row.recurrence==="none"?"":" · "+({daily:"diario",weekly:"semanal",monthly:"mensual"}[row.recurrence]||"");
      return "**#"+row.id+"** · "+String(row.message).replace(/\s+/g," ").slice(0,120)+"\n<t:"+due+":f> · "+(row.delivery_type==="channel"?"Canal":"Privado")+repeat;
    }).join("\n\n").slice(0,4000))
    .setFooter({text:"Usa /recordatorio cancelar para eliminar uno."});
  return replyEmbed(interaction,{embeds:[embed],ephemeral:true});
}
async function cancelReminder(interaction){
  const id=interaction.options.getInteger("id",true);
  const result=await pool.query("UPDATE reminders SET status='cancelled',updated_at=NOW() WHERE id=$1 AND guild_id=$2 AND user_id=$3 AND status='pending' RETURNING id",[id,interaction.guildId,interaction.user.id]);
  if(!result.rowCount) return replyEmbed(interaction,{content:"No se encontró un recordatorio pendiente tuyo con ese ID.",ephemeral:true});
  return replyEmbed(interaction,{content:"El recordatorio #"+id+" se ha cancelado.",ephemeral:true});
}
export async function handleRemindersInteraction(interaction){
  if(!interaction.isChatInputCommand()||!interaction.inGuild()||interaction.commandName!=="recordatorio") return;
  try{
    const settings=await getSettings(interaction.guildId);
    if(!settings?.enabled) return replyEmbed(interaction,{content:"El módulo Recordatorios está desactivado en este servidor.",ephemeral:true});
    const sub=interaction.options.getSubcommand();
    if(sub==="crear") await createReminder(interaction);
    else if(sub==="listar") await listReminders(interaction);
    else if(sub==="cancelar") await cancelReminder(interaction);
  }catch(error){
    console.error("[RECORDATORIOS] Error ejecutando comando:",error);
    const payload={content:"No se pudo completar la operación de recordatorios. Inténtalo de nuevo.",ephemeral:true};
    if(interaction.deferred||interaction.replied) await interaction.followUp(payload).catch(()=>{});
    else await replyEmbed(interaction,payload).catch(()=>{});
  }
}
export async function processDueReminders(client){
  if(processing) return {skipped:true};
  processing=true;
  let sent=0,failed=0;
  let db;
  try{
    db=await pool.connect();
    await db.query("BEGIN");
    const due=await db.query(
      "SELECT * FROM reminders WHERE status='pending' AND due_at<=NOW() ORDER BY due_at ASC LIMIT 50 FOR UPDATE SKIP LOCKED"
    );
    for(const row of due.rows){
      try{
        const embed=reminderEmbed(row,row.delivery_type==="personal");
        if(row.delivery_type==="personal"){
          const user=await client.users.fetch(row.user_id);
          await user.send({embeds:[embed],allowedMentions:{parse:[]}});
        }else{
          const channel=await client.channels.fetch(row.channel_id);
          if(!channel?.isTextBased()||!channel.send) throw new Error("Canal de destino no disponible.");
          const botMember=channel.guild?.members?.me;
          const permissions=botMember?channel.permissionsFor(botMember):null;
          if(!permissions?.has(PermissionFlagsBits.ViewChannel)||!permissions.has(PermissionFlagsBits.SendMessages)||!permissions.has(PermissionFlagsBits.EmbedLinks)) throw new Error("Permisos insuficientes en el canal.");
          await channel.send({embeds:[embed],allowedMentions:{parse:[]}});
        }
        if(row.recurrence==="none"){
          await db.query("UPDATE reminders SET status='sent',sent_at=NOW(),updated_at=NOW(),last_error=NULL WHERE id=$1",[row.id]);
        }else{
          const next=nextOccurrence(new Date(row.due_at),row.recurrence);
          while(next.getTime()<=Date.now()) next.setTime(nextOccurrence(next,row.recurrence).getTime());
          await db.query("UPDATE reminders SET due_at=$2,sent_at=NOW(),updated_at=NOW(),last_error=NULL WHERE id=$1",[row.id,next.toISOString()]);
        }
        sent++;
      }catch(error){
        await db.query("UPDATE reminders SET status='failed',last_error=$2,updated_at=NOW() WHERE id=$1",[row.id,String(error?.message||error).slice(0,500)]);
        failed++;
        console.error("[RECORDATORIOS] Falló el envío #"+row.id+":",error);
      }
    }
    await db.query("COMMIT");
    return {sent,failed};
  }catch(error){
    await db.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{db?.release();processing=false;}
}
