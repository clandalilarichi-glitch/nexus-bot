import { SlashCommandBuilder,EmbedBuilder,PermissionFlagsBits } from "discord.js";
import { pool } from "../database/database.js";
import { replyEmbed } from "./embed-messages.js";
const COLOR=0x5865f2,PREMIUM="premium_permanent";
let processing=false;
export const scheduledPostsCommandDefinitions=[
 new SlashCommandBuilder().setName("publicacion").setDescription("Publica mensajes manuales o programados.")
  .addSubcommand(sub=>sub.setName("enviar").setDescription("Publica un anuncio inmediatamente.")
   .addStringOption(o=>o.setName("titulo").setDescription("Título del anuncio.").setMaxLength(180).setRequired(true))
   .addStringOption(o=>o.setName("contenido").setDescription("Contenido del anuncio.").setMaxLength(4000).setRequired(true))
   .addChannelOption(o=>o.setName("canal").setDescription("Canal de destino.").setRequired(false))
   .addStringOption(o=>o.setName("imagen").setDescription("URL HTTPS de imagen (opcional y gratuita).").setMaxLength(1000).setRequired(false)))
  .addSubcommand(sub=>sub.setName("programar").setDescription("Programa un anuncio para una fecha y hora del servidor.")
   .addStringOption(o=>o.setName("titulo").setDescription("Título del anuncio.").setMaxLength(180).setRequired(true))
   .addStringOption(o=>o.setName("contenido").setDescription("Contenido del anuncio.").setMaxLength(4000).setRequired(true))
   .addStringOption(o=>o.setName("fecha").setDescription("Fecha y hora local YYYY-MM-DD HH:mm (zona horaria del servidor).").setMaxLength(16).setRequired(true))
   .addChannelOption(o=>o.setName("canal").setDescription("Canal de destino.").setRequired(false))
   .addStringOption(o=>o.setName("imagen").setDescription("URL HTTPS de imagen (opcional y gratuita).").setMaxLength(1000).setRequired(false)))
  .addSubcommand(sub=>sub.setName("listar").setDescription("Consulta publicaciones pendientes."))
  .addSubcommand(sub=>sub.setName("cancelar").setDescription("Cancela una publicación pendiente.")
   .addIntegerOption(o=>o.setName("id").setDescription("ID de la publicación.").setMinValue(1).setRequired(true)))
  .addSubcommand(sub=>sub.setName("historial").setDescription("Consulta el historial de publicaciones."))
  .toJSON()
];
async function getSettings(guildId){const r=await pool.query("SELECT * FROM scheduled_posts_settings WHERE guild_id=$1",[guildId]);return r.rows[0]||null;}
async function getTimezone(guildId){const r=await pool.query("SELECT timezone FROM guild_settings WHERE guild_id=$1",[guildId]);return r.rows[0]?.timezone||"Europe/Madrid";}
async function isPremium(guildId){const r=await pool.query("SELECT premium_status FROM guild_settings WHERE guild_id=$1",[guildId]);return r.rows[0]?.premium_status===PREMIUM;}
async function canManage(interaction,settings){
 if(interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)||interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild))return true;
 const allowed=Array.isArray(settings?.staff_role_ids)?settings.staff_role_ids:[];
 const roles=interaction.member?.roles;
 if(Array.isArray(roles))return allowed.some(id=>roles.includes(id));
 if(roles?.cache)return allowed.some(id=>roles.cache.has(id));
 const member=await interaction.guild.members.fetch(interaction.user.id).catch(()=>null);
 return allowed.some(id=>member?.roles?.cache?.has(id));
}
function localDateToUtc(value,timeZone){
 const match=/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(value||"");
 if(!match)return null;
 const [,y,m,d,h,min]=match.map((v,i)=>i===0?v:Number(v));
 const year=Number(y),month=Number(m),day=Number(d),hour=Number(h),minute=Number(min);
 const days=new Date(Date.UTC(year,month,0)).getUTCDate();
 if(month<1||month>12||day<1||day>days||hour>23||minute>59)return null;
 const desired=Date.UTC(year,month-1,day,hour,minute,0);
 let candidate=desired;
 try{
  const formatter=new Intl.DateTimeFormat("en-GB",{timeZone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
  for(let i=0;i<4;i++){
   const parts=Object.fromEntries(formatter.formatToParts(new Date(candidate)).filter(p=>p.type!=="literal").map(p=>[p.type,Number(p.value)]));
   const represented=Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute,parts.second);
   const delta=desired-represented;
   candidate+=delta;
   if(delta===0)break;
  }
  const check=Object.fromEntries(formatter.formatToParts(new Date(candidate)).filter(p=>p.type!=="literal").map(p=>[p.type,Number(p.value)]));
  if(check.year!==year||check.month!==month||check.day!==day||check.hour!==hour||check.minute!==minute)return null;
 }catch{return null;}
 const date=new Date(candidate);
 return date.getTime()>Date.now()?date:null;
}
function validateImage(value){
 if(!value)return null;
 try{const url=new URL(value);return url.protocol==="https:"&&url.hostname?url.toString():null;}catch{return null;}
}
function makeEmbed(row){
 const embed=new EmbedBuilder().setColor(COLOR).setTitle(row.title).setDescription(row.content)
  .setFooter({text:"NEXUS BOT · Publicaciones programadas"}).setTimestamp();
 if(row.image_url)embed.setImage(row.image_url);
 return embed;
}
async function resolveChannel(interaction,settings,chosen){
 const channel=chosen||(settings.default_channel_id?await interaction.guild.channels.fetch(settings.default_channel_id).catch(()=>null):null)||interaction.channel;
 if(!channel?.isTextBased()||!channel.send)return null;
 const permissions=interaction.guild.members.me?channel.permissionsFor(interaction.guild.members.me):null;
 if(!permissions?.has(PermissionFlagsBits.ViewChannel)||!permissions.has(PermissionFlagsBits.SendMessages)||!permissions.has(PermissionFlagsBits.EmbedLinks))return null;
 return channel;
}
async function publishNow(interaction,settings){
 if(!await canManage(interaction,settings))return replyEmbed(interaction,{content:"Necesitas Administrador, Gestionar servidor o un rol autorizado en CONTROL para publicar anuncios.",ephemeral:true});
 const channel=await resolveChannel(interaction,settings,interaction.options.getChannel("canal"));
 if(!channel)return replyEmbed(interaction,{content:"Selecciona un canal de texto donde el bot pueda enviar mensajes y embeds.",ephemeral:true});
 const image=interaction.options.getString("imagen");
 if(image&&!validateImage(image))return replyEmbed(interaction,{content:"La imagen debe ser una URL HTTPS válida. Las imágenes personalizadas son gratuitas.",ephemeral:true});
 const row={title:interaction.options.getString("titulo",true).trim(),content:interaction.options.getString("contenido",true).trim(),image_url:image?validateImage(image):null};
 if(!row.title||!row.content)return replyEmbed(interaction,{content:"El título y el contenido no pueden estar vacíos.",ephemeral:true});
 const timezone=await getTimezone(interaction.guildId);
 const saved=await pool.query("INSERT INTO scheduled_posts(guild_id,channel_id,created_by,title,content,image_url,timezone,scheduled_at,status) VALUES($1,$2,$3,$4,$5,$6,$7,NOW(),'publishing') RETURNING id",
  [interaction.guildId,channel.id,interaction.user.id,row.title,row.content,row.image_url,timezone]);
 try{
  const sent=await channel.send({embeds:[makeEmbed(row)],allowedMentions:{parse:[]}});
  await pool.query("UPDATE scheduled_posts SET status='published',posted_message_id=$2,published_at=NOW(),updated_at=NOW(),last_error=NULL WHERE id=$1",[saved.rows[0].id,sent.id]);
 }catch(error){
  await pool.query("UPDATE scheduled_posts SET status='failed',last_error=$2,updated_at=NOW() WHERE id=$1",[saved.rows[0].id,String(error?.message||error).slice(0,500)]).catch(()=>{});
  throw error;
 }
 return replyEmbed(interaction,{content:"La publicación se ha enviado correctamente a <#"+channel.id+">.",ephemeral:true});
}
async function schedulePost(interaction,settings){
 if(!await canManage(interaction,settings))return replyEmbed(interaction,{content:"Necesitas Administrador, Gestionar servidor o un rol autorizado en CONTROL para programar publicaciones.",ephemeral:true});
 const channel=await resolveChannel(interaction,settings,interaction.options.getChannel("canal"));
 if(!channel)return replyEmbed(interaction,{content:"Selecciona un canal de texto donde el bot pueda enviar mensajes y embeds.",ephemeral:true});
 const title=interaction.options.getString("titulo",true).trim(),content=interaction.options.getString("contenido",true).trim();
 if(!title||!content)return replyEmbed(interaction,{content:"El título y el contenido no pueden estar vacíos.",ephemeral:true});
 const image=interaction.options.getString("imagen"),imageUrl=image?validateImage(image):null;
 if(image&&!imageUrl)return replyEmbed(interaction,{content:"La imagen debe ser una URL HTTPS válida. Las imágenes personalizadas son gratuitas.",ephemeral:true});
 const timezone=await getTimezone(interaction.guildId),date=localDateToUtc(interaction.options.getString("fecha",true),timezone);
 if(!date)return replyEmbed(interaction,{content:"La fecha no es válida, ya ha pasado o cae en una hora inexistente por el cambio horario. Usa YYYY-MM-DD HH:mm en la zona "+timezone+".",ephemeral:true});
 const premium=await isPremium(interaction.guildId),limit=premium?Number(settings.premium_pending_limit||50):Number(settings.free_pending_limit||5);
 const count=await pool.query("SELECT COUNT(*)::int AS count FROM scheduled_posts WHERE guild_id=$1 AND status='scheduled'",[interaction.guildId]);
 if(Number(count.rows[0]?.count||0)>=limit)return replyEmbed(interaction,{content:"El servidor ha alcanzado el límite de "+limit+" publicaciones pendientes.",ephemeral:true});
 const inserted=await pool.query("INSERT INTO scheduled_posts(guild_id,channel_id,created_by,title,content,image_url,timezone,scheduled_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id,scheduled_at",
 [interaction.guildId,channel.id,interaction.user.id,title,content,imageUrl,timezone,date.toISOString()]);
 const row=inserted.rows[0],stamp=Math.floor(new Date(row.scheduled_at).getTime()/1000);
 const embed=new EmbedBuilder().setColor(COLOR).setTitle("✅ Publicación programada").setDescription("**"+title+"**\n"+content.slice(0,1000))
  .addFields({name:"Canal",value:"<#"+channel.id+">",inline:true},{name:"Fecha",value:"<t:"+stamp+":F>",inline:true},{name:"Zona horaria",value:timezone,inline:true},{name:"ID",value:"#"+row.id,inline:true})
  .setFooter({text:"NEXUS BOT · Publicaciones programadas"}).setTimestamp();
 if(imageUrl)embed.setThumbnail(imageUrl);
 return replyEmbed(interaction,{embeds:[embed],ephemeral:true});
}
async function listPosts(interaction,settings,history=false){
 const manager=await canManage(interaction,settings);
 if(history&&!manager)return replyEmbed(interaction,{content:"Solo el equipo autorizado puede consultar el historial del servidor.",ephemeral:true});
 const status=history?"":"AND status='scheduled'";
 const limit=(await isPremium(interaction.guildId))?50:15;
 const result=await pool.query("SELECT id,title,channel_id,scheduled_at,status,created_by FROM scheduled_posts WHERE guild_id=$1 "+status+(manager?"":" AND created_by=$2")+" ORDER BY scheduled_at DESC LIMIT "+limit,
 manager?[interaction.guildId]:[interaction.guildId,interaction.user.id]);
 if(!result.rows.length)return replyEmbed(interaction,{content:history?"Todavía no hay publicaciones en el historial.":"No hay publicaciones pendientes.",ephemeral:true});
 const lines=result.rows.map(row=>{
  const stamp=Math.floor(new Date(row.scheduled_at).getTime()/1000);
  const state={scheduled:"Programada",publishing:"Enviando",published:"Publicada",cancelled:"Cancelada",failed:"Fallida"}[row.status]||row.status;
  return "**#"+row.id+" · "+row.title.slice(0,100)+"**\n<#"+row.channel_id+"> · <t:"+stamp+":f> · "+state;
 });
 const embed=new EmbedBuilder().setColor(COLOR).setTitle(history?"📚 Historial de publicaciones":"🗓️ Publicaciones pendientes")
  .setDescription(lines.join("\n\n").slice(0,4000)).setFooter({text:"NEXUS BOT · Publicaciones programadas"});
 return replyEmbed(interaction,{embeds:[embed],ephemeral:true});
}
async function cancelPost(interaction,settings){
 const id=interaction.options.getInteger("id",true),manager=await canManage(interaction,settings);
 const result=await pool.query("UPDATE scheduled_posts SET status='cancelled',updated_at=NOW() WHERE id=$1 AND guild_id=$2 AND status='scheduled' AND (created_by=$3 OR $4=TRUE) RETURNING id",
 [id,interaction.guildId,interaction.user.id,manager]);
 if(!result.rowCount)return replyEmbed(interaction,{content:"No se encontró una publicación pendiente que puedas cancelar.",ephemeral:true});
 return replyEmbed(interaction,{content:"La publicación #"+id+" se ha cancelado.",ephemeral:true});
}
export async function handleScheduledPostsInteraction(interaction){
 if(!interaction.isChatInputCommand()||!interaction.inGuild()||interaction.commandName!=="publicacion")return;
 try{
  const settings=await getSettings(interaction.guildId);
  if(!settings?.enabled)return replyEmbed(interaction,{content:"El módulo Publicaciones programadas está desactivado en este servidor.",ephemeral:true});
  const sub=interaction.options.getSubcommand();
  if(sub==="enviar")await publishNow(interaction,settings);
  else if(sub==="programar")await schedulePost(interaction,settings);
  else if(sub==="listar")await listPosts(interaction,settings,false);
  else if(sub==="historial")await listPosts(interaction,settings,true);
  else if(sub==="cancelar")await cancelPost(interaction,settings);
 }catch(error){
  console.error("[PUBLICACIONES] Error ejecutando comando:",error);
  const payload={content:"No se pudo completar la operación de publicaciones. Inténtalo de nuevo.",ephemeral:true};
  if(interaction.deferred||interaction.replied)await interaction.followUp(payload).catch(()=>{});
  else await replyEmbed(interaction,payload).catch(()=>{});
 }
}
export async function processDueScheduledPosts(client){
 if(processing)return {skipped:true};processing=true;let db;
 try{
  db=await pool.connect();await db.query("BEGIN");
  const due=await db.query("SELECT * FROM scheduled_posts WHERE status='scheduled' AND scheduled_at<=NOW() ORDER BY scheduled_at ASC LIMIT 25 FOR UPDATE SKIP LOCKED");
  let published=0,failed=0;
  for(const row of due.rows){
   try{
    const channel=await client.channels.fetch(row.channel_id);
    if(!channel?.isTextBased()||!channel.send)throw new Error("Canal de destino no disponible.");
    const botMember=channel.guild?.members?.me,permissions=botMember?channel.permissionsFor(botMember):null;
    if(!permissions?.has(PermissionFlagsBits.ViewChannel)||!permissions.has(PermissionFlagsBits.SendMessages)||!permissions.has(PermissionFlagsBits.EmbedLinks))throw new Error("Permisos insuficientes en el canal.");
    const sent=await channel.send({embeds:[makeEmbed(row)],allowedMentions:{parse:[]}});
    await db.query("UPDATE scheduled_posts SET status='published',posted_message_id=$2,published_at=NOW(),updated_at=NOW(),last_error=NULL WHERE id=$1",[row.id,sent.id]);
    published++;
   }catch(error){
    await db.query("UPDATE scheduled_posts SET status='failed',last_error=$2,updated_at=NOW() WHERE id=$1",[row.id,String(error?.message||error).slice(0,500)]);
    failed++;console.error("[PUBLICACIONES] Falló la publicación #"+row.id+":",error);
   }
  }
  await db.query("COMMIT");return {published,failed};
 }catch(error){if(db)await db.query("ROLLBACK").catch(()=>{});throw error;}
 finally{db?.release();processing=false;}
}
