import { createHash } from "node:crypto";
import {
  ActionRowBuilder,ButtonBuilder,ButtonStyle,EmbedBuilder,ModalBuilder,
  PermissionFlagsBits,SlashCommandBuilder,TextInputBuilder,TextInputStyle
} from "discord.js";
import { pool } from "../database/database.js";
import { getGuildSettings } from "../database/guilds.js";

const COLOR=0x5865f2;
const ALERT=0xed4245;
const configs=new Map();

export const confessionsCommandDefinitions=[
  new SlashCommandBuilder()
    .setName("confesar")
    .setDescription("Envía una confesión anónima para revisión del equipo.")
    .addStringOption(option=>option.setName("texto").setDescription("Escribe tu confesión.").setRequired(true).setMaxLength(2000))
    .toJSON(),
  new SlashCommandBuilder()
    .setName("confesiones")
    .setDescription("Gestiona la cola de confesiones anónimas.")
    .addSubcommand(sub=>sub.setName("pendientes").setDescription("Consulta las confesiones pendientes."))
    .addSubcommand(sub=>sub.setName("publicar").setDescription("Publica una confesión aprobada.")
      .addStringOption(option=>option.setName("id").setDescription("ID de la confesión.").setRequired(true)))
    .addSubcommand(sub=>sub.setName("rechazar").setDescription("Rechaza una confesión.")
      .addStringOption(option=>option.setName("id").setDescription("ID de la confesión.").setRequired(true))
      .addStringOption(option=>option.setName("motivo").setDescription("Motivo del rechazo.").setRequired(true).setMaxLength(1000)))
    .addSubcommand(sub=>sub.setName("historial").setDescription("Consulta el historial de confesiones."))
    .addSubcommand(sub=>sub.setName("estadisticas").setDescription("Consulta las estadísticas de confesiones."))
    .toJSON()
];

function makeEmbed(title,description,color=COLOR) {
  return new EmbedBuilder().setColor(color).setTitle(title).setDescription(description).setFooter({text:"NEXUS BOT · Confesiones anónimas"}).setTimestamp();
}
function validId(value){return typeof value==="string"&&/^\d{17,20}$/.test(value);}
function cleanTerms(value){
  if(!Array.isArray(value)) return [];
  return [...new Set(value.map(term=>String(term).trim().toLowerCase()).filter(term=>term.length>=2&&term.length<=80))].slice(0,100);
}
export function setConfessionsConfig(guildId,config,updatedAt){
  if(!validId(guildId)) return false;
  const timestamp=new Date(updatedAt).getTime();
  if(!Number.isFinite(timestamp)) return false;
  const previous=configs.get(guildId);
  if(previous&&previous.updatedAt>=timestamp) return false;
  const value=config&&typeof config==="object"?config:{};
  const premium=value.premium_options&&typeof value.premium_options==="object"?value.premium_options:{};
  configs.set(guildId,{
    updatedAt:timestamp,
    enabled:value.enabled===true,
    reviewChannelId:validId(value.review_channel_id)?value.review_channel_id:null,
    publishChannelId:validId(value.publish_channel_id)?value.publish_channel_id:null,
    staffRoleIds:Array.isArray(value.staff_role_ids)?value.staff_role_ids.filter(validId).slice(0,100):[],
    customBlockedTerms:cleanTerms(premium.blocked_terms),
    cooldownMinutes:Number.isInteger(premium.cooldown_minutes)?Math.min(1440,Math.max(5,premium.cooldown_minutes)):15
  });
  return true;
}
async function hasPermanentPremium(guildId){
  const settings=await getGuildSettings(guildId).catch(()=>null);
  return settings?.premium_status==="premium_permanent";
}
function memberRoleIds(interaction){
  const roles=interaction.member?.roles;
  if(Array.isArray(roles)) return roles;
  if(roles?.cache) return [...roles.cache.keys()];
  return [];
}
function canManage(interaction,config){
  if(interaction.guild?.ownerId===interaction.user.id) return true;
  const permissions=interaction.memberPermissions;
  if(permissions?.has(PermissionFlagsBits.Administrator)||permissions?.has(PermissionFlagsBits.ManageGuild)||permissions?.has(PermissionFlagsBits.ManageMessages)) return true;
  const roles=memberRoleIds(interaction);
  return config.staffRoleIds.some(id=>roles.includes(id));
}
function hashContent(value){
  return createHash("sha256").update(value.toLowerCase().replace(/\s+/g," ").trim()).digest("hex");
}
function validateContent(value,config,premium){
  const content=String(value||"").trim();
  const maxLength=premium?2000:1000;
  if(content.length<10) return {error:"La confesión debe tener al menos 10 caracteres."};
  if(content.length>maxLength) return {error:"Tu plan permite confesiones de hasta "+maxLength+" caracteres."};
  if(/@everyone|@here|<@!?\d{17,20}>|<@&\d{17,20}>/i.test(content)) return {error:"No se permiten menciones de usuarios, roles ni menciones masivas."};
  if(/(?:https?:\/\/|www\.|discord\.gg\/|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?)/i.test(content)) return {error:"No se permiten enlaces ni invitaciones en las confesiones."};
  if(premium){
    const lower=content.toLowerCase();
    const blocked=config.customBlockedTerms.find(term=>lower.includes(term));
    if(blocked) return {error:"La confesión contiene un término no permitido por las reglas del servidor."};
  }
  return {content};
}
async function addEvent(confessionId,actorId,eventType,details={}){
  await pool.query("INSERT INTO confession_events(confession_id,actor_id,event_type,details) VALUES($1,$2,$3,$4::jsonb)",[confessionId,actorId||null,eventType,JSON.stringify(details)]);
}
async function getConfession(guildId,id){
  if(!/^\d{1,20}$/.test(id||"")) return null;
  const result=await pool.query("SELECT * FROM confessions WHERE guild_id=$1 AND id=$2",[guildId,id]);
  return result.rows[0]||null;
}
function reviewActionRow(id){
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId("nexus_confession_publish:"+id).setLabel("Publicar").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("nexus_confession_reject:"+id).setLabel("Rechazar").setStyle(ButtonStyle.Danger)
  );
}
async function buildReviewEmbed(confession){
  return makeEmbed("🕵️ Confesión pendiente #"+confession.id,
    "**Autor (solo equipo):** <@"+confession.author_id+"> ("+confession.author_id+")\n\n"+confession.content,
    confession.status==="pending"?COLOR:confession.status==="published"?0x57f287:ALERT
  );
}
async function refreshReviewMessage(guild,confession){
  if(!confession.review_channel_id||!confession.review_message_id) return;
  const channel=await guild.channels.fetch(confession.review_channel_id).catch(()=>null);
  if(!channel?.isTextBased()) return;
  const message=await channel.messages.fetch(confession.review_message_id).catch(()=>null);
  if(!message) return;
  const status=confession.status==="published"?"Publicada":confession.status==="rejected"?"Rechazada":"Pendiente";
  const description="**Estado:** "+status+"\n"+(confession.rejection_reason?"**Motivo:** "+confession.rejection_reason+"\n":"")+"\n**Autor (solo equipo):** <@"+confession.author_id+"> ("+confession.author_id+")\n\n"+confession.content;
  await message.edit({embeds:[makeEmbed("🕵️ Confesión #"+confession.id,description,confession.status==="published"?0x57f287:confession.status==="rejected"?ALERT:COLOR)],components:confession.status==="pending"?[reviewActionRow(confession.id)]:[],allowedMentions:{parse:[]}}).catch(()=>{});
}
function hasUntrustedReviewAccess(channel,guild,config){
  const everyone=channel.permissionsFor(guild.roles.everyone);
  if(everyone?.has(PermissionFlagsBits.ViewChannel)) return true;
  const trustedRoles=new Set(config.staffRoleIds||[]);
  for(const role of guild.roles.cache.values()){
    if(role.id===guild.id||trustedRoles.has(role.id)) continue;
    if(role.permissions.has(PermissionFlagsBits.Administrator)||role.permissions.has(PermissionFlagsBits.ManageGuild)||role.permissions.has(PermissionFlagsBits.ManageMessages)) continue;
    if(channel.permissionsFor(role)?.has(PermissionFlagsBits.ViewChannel)) return true;
  }
  for(const overwrite of channel.permissionOverwrites?.cache?.values?.()||[]){
    if(overwrite.type===1&&overwrite.id!==guild.client.user.id&&overwrite.allow.has(PermissionFlagsBits.ViewChannel)) return true;
  }
  return false;
}
function hasMissingStaffAccess(channel,guild,config){
  for(const roleId of config.staffRoleIds||[]){
    const role=guild.roles.cache.get(roleId);
    if(!role||!channel.permissionsFor(role)?.has(PermissionFlagsBits.ViewChannel)) return true;
  }
  return false;
}
async function submitConfession(interaction,config,premium){
  await interaction.deferReply({ephemeral:true});
  if(!config.enabled) return interaction.editReply({embeds:[makeEmbed("Módulo desactivado","Activa Confesiones desde NEXUS CONTROL.",ALERT)],ephemeral:true});
  if(!config.reviewChannelId||!config.publishChannelId) return interaction.editReply({embeds:[makeEmbed("Canales sin configurar","El equipo debe configurar el canal privado de revisión y el canal público de publicación.",ALERT)],ephemeral:true});
  const validation=validateContent(interaction.options.getString("texto",true),config,premium);
  if(validation.error) return interaction.editReply({embeds:[makeEmbed("Confesión no válida",validation.error,ALERT)],ephemeral:true});
  const reviewChannel=await interaction.guild.channels.fetch(config.reviewChannelId).catch(()=>null);
  const publishChannel=await interaction.guild.channels.fetch(config.publishChannelId).catch(()=>null);
  const botMember=interaction.guild.members.me;
  if(!reviewChannel?.isTextBased()||!publishChannel?.isTextBased()||!botMember
    ||!reviewChannel.permissionsFor(botMember)?.has(PermissionFlagsBits.ViewChannel)
    ||!reviewChannel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)
    ||!reviewChannel.permissionsFor(botMember)?.has(PermissionFlagsBits.EmbedLinks)
    ||!publishChannel.permissionsFor(botMember)?.has(PermissionFlagsBits.ViewChannel)
    ||!publishChannel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)
    ||!publishChannel.permissionsFor(botMember)?.has(PermissionFlagsBits.EmbedLinks)) {
    return interaction.editReply({embeds:[makeEmbed("Canales no disponibles","El bot necesita permisos para ver los canales y enviar embeds en ambos.",ALERT)],ephemeral:true});
  }
  if(hasUntrustedReviewAccess(reviewChannel,interaction.guild,config)) return interaction.editReply({embeds:[makeEmbed("Canal de revisión público","El canal de revisión permite acceso a @everyone, roles no autorizados o usuarios individuales. No se ha guardado la confesión.",ALERT)],ephemeral:true});
  if(hasMissingStaffAccess(reviewChannel,interaction.guild,config)) return interaction.editReply({embeds:[makeEmbed("Equipo sin acceso","Los roles revisores configurados necesitan permiso para ver el canal privado de revisión.",ALERT)],ephemeral:true});
  const publicPermissions=publishChannel.permissionsFor(interaction.guild.roles.everyone);
  if(!publicPermissions?.has(PermissionFlagsBits.ViewChannel)) return interaction.editReply({embeds:[makeEmbed("Canal de publicación privado","El canal de publicación debe ser visible para los miembros del servidor.",ALERT)],ephemeral:true});

  const cooldown=premium?config.cooldownMinutes:60;
  const digest=hashContent(validation.content);
  const db=await pool.connect();
  let confession;
  try{
    await db.query("BEGIN");
    await db.query("SELECT id FROM guilds WHERE id=$1 FOR UPDATE",[interaction.guildId]);
    const recent=await db.query("SELECT created_at FROM confessions WHERE guild_id=$1 AND author_id=$2 ORDER BY created_at DESC LIMIT 1",[interaction.guildId,interaction.user.id]);
    if(recent.rowCount&&Date.now()-new Date(recent.rows[0].created_at).getTime()<cooldown*60_000){
      await db.query("ROLLBACK");
      const remaining=Math.ceil((cooldown*60_000-(Date.now()-new Date(recent.rows[0].created_at).getTime()))/60_000);
      return interaction.editReply({embeds:[makeEmbed("Espera antes de enviar otra confesión","Podrás enviar otra confesión dentro de "+remaining+" minutos.",ALERT)],ephemeral:true});
    }
    const duplicate=await db.query("SELECT id FROM confessions WHERE guild_id=$1 AND content_hash=$2 AND created_at>NOW()-INTERVAL '24 hours' AND status IN ('pending','published') ORDER BY created_at DESC LIMIT 1",[interaction.guildId,digest]);
    if(duplicate.rowCount){
      await db.query("ROLLBACK");
      return interaction.editReply({embeds:[makeEmbed("Confesión duplicada","Ya existe una confesión igual o muy similar en revisión o publicada: **#"+duplicate.rows[0].id+"**.",ALERT)],ephemeral:true});
    }
    const saved=await db.query("INSERT INTO confessions(guild_id,author_id,content,content_hash) VALUES($1,$2,$3,$4) RETURNING *",[interaction.guildId,interaction.user.id,validation.content,digest]);
    confession=saved.rows[0];
    await db.query("INSERT INTO confession_events(confession_id,actor_id,event_type,details) VALUES($1,$2,'submitted','{}'::jsonb)",[confession.id,interaction.user.id]);
    await db.query("COMMIT");
  }catch(error){
    await db.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{db.release();}

  let posted=null;
  try{
    posted=await reviewChannel.send({embeds:[await buildReviewEmbed(confession)],components:[reviewActionRow(confession.id)],allowedMentions:{parse:[]}});
    const linked=await pool.query("UPDATE confessions SET review_channel_id=$2,review_message_id=$3,updated_at=NOW() WHERE id=$1 RETURNING id",[confession.id,reviewChannel.id,posted.id]);
    if(!linked.rowCount) throw new Error("No se pudo vincular el mensaje de revisión.");
  }catch(error){
    if(posted) await posted.delete().catch(()=>{});
    await pool.query("DELETE FROM confessions WHERE id=$1",[confession.id]).catch(()=>{});
    console.error("[CONFESIONES] No se pudo enviar a revisión:",error);
    return interaction.editReply({embeds:[makeEmbed("No se pudo enviar","No se pudo enviar la confesión al equipo de revisión. Inténtalo más tarde.",ALERT)],ephemeral:true});
  }
  return interaction.editReply({embeds:[makeEmbed("Confesión recibida","Tu confesión se ha enviado al canal privado de revisión. Tu identidad no aparecerá en la publicación pública. Solo se publicará si el equipo la aprueba.\n**Referencia:** #"+confession.id)],ephemeral:true});
}

async function publishConfession(interaction,confession,config){
  await interaction.deferReply({ephemeral:true});
  if(confession.status!=="pending") return interaction.editReply({embeds:[makeEmbed("Confesión ya revisada","Esta confesión ya ha sido publicada o rechazada.",ALERT)],ephemeral:true});
  const channel=await interaction.guild.channels.fetch(config.publishChannelId).catch(()=>null);
  const botMember=interaction.guild.members.me;
  if(!channel?.isTextBased()||!botMember||!channel.permissionsFor(botMember)?.has(PermissionFlagsBits.ViewChannel)||!channel.permissionsFor(botMember)?.has(PermissionFlagsBits.SendMessages)||!channel.permissionsFor(botMember)?.has(PermissionFlagsBits.EmbedLinks)||!channel.permissionsFor(interaction.guild.roles.everyone)?.has(PermissionFlagsBits.ViewChannel)) return interaction.editReply({embeds:[makeEmbed("Canal no disponible","El bot debe poder publicar embeds en un canal visible para todos los miembros.",ALERT)],ephemeral:true});
  let published=null;
  try{
    published=await channel.send({embeds:[makeEmbed("💬 Confesión #"+confession.id,confession.content)],allowedMentions:{parse:[]}});
    const db=await pool.connect();
    let updated;
    try{
      await db.query("BEGIN");
      updated=await db.query("UPDATE confessions SET status='published',published_channel_id=$2,published_message_id=$3,published_at=NOW(),updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING *",[confession.id,channel.id,published.id]);
      if(!updated.rowCount){
        await db.query("ROLLBACK");
      }else{
        await db.query("INSERT INTO confession_events(confession_id,actor_id,event_type,details) VALUES($1,$2,'published',$3::jsonb)",[confession.id,interaction.user.id,JSON.stringify({channelId:channel.id})]);
        await db.query("COMMIT");
      }
    }catch(error){
      await db.query("ROLLBACK").catch(()=>{});
      throw error;
    }finally{db.release();}
    if(!updated?.rowCount){
      await published.delete().catch(()=>{});
      return interaction.editReply({embeds:[makeEmbed("Confesión ya revisada","Otro moderador ha cambiado el estado de esta confesión.",ALERT)],ephemeral:true});
    }
  }catch(error){
    if(published) await published.delete().catch(()=>{});
    console.error("[CONFESIONES] No se pudo publicar la confesión:",error);
    return interaction.editReply({embeds:[makeEmbed("No se pudo publicar","La publicación no se pudo completar y se ha cancelado. Inténtalo de nuevo.",ALERT)],ephemeral:true});
  }
  await refreshReviewMessage(interaction.guild,updated.rows[0]);
  return interaction.editReply({embeds:[makeEmbed("Confesión publicada","La confesión **#"+confession.id+"** se ha publicado de forma anónima en <#"+channel.id+">.")],ephemeral:true});
}

async function rejectConfession(interaction,confession,reason){
  await interaction.deferReply({ephemeral:true});
  if(confession.status!=="pending") return interaction.editReply({embeds:[makeEmbed("Confesión ya revisada","Esta confesión ya no está pendiente.",ALERT)],ephemeral:true});
  const db=await pool.connect();
  let updated;
  try{
    await db.query("BEGIN");
    updated=await db.query("UPDATE confessions SET status='rejected',rejection_reason=$2,updated_at=NOW() WHERE id=$1 AND status='pending' RETURNING *",[confession.id,reason]);
    if(!updated.rowCount){
      await db.query("ROLLBACK");
      return interaction.editReply({embeds:[makeEmbed("Confesión ya revisada","Otro moderador ha cambiado el estado.",ALERT)],ephemeral:true});
    }
    await db.query("INSERT INTO confession_events(confession_id,actor_id,event_type,details) VALUES($1,$2,'rejected',$3::jsonb)",[confession.id,interaction.user.id,JSON.stringify({reason})]);
    await db.query("COMMIT");
  }catch(error){
    await db.query("ROLLBACK").catch(()=>{});
    throw error;
  }finally{db.release();}
  await refreshReviewMessage(interaction.guild,updated.rows[0]);
  return interaction.editReply({embeds:[makeEmbed("Confesión rechazada","La confesión **#"+confession.id+"** se ha rechazado.")],ephemeral:true});
}

async function staffCommand(interaction,config,premium,subcommand){
  if(!canManage(interaction,config)) return interaction.reply({embeds:[makeEmbed("Acceso restringido","Necesitas permisos de moderación o un rol revisor configurado.",ALERT)],ephemeral:true});
  if(subcommand==="pendientes"){
    const limit=premium?50:15;
    const result=await pool.query("SELECT id,author_id,created_at FROM confessions WHERE guild_id=$1 AND status='pending' ORDER BY created_at ASC LIMIT $2",[interaction.guildId,limit]);
    const description=(result.rows.map(row=>"**#"+row.id+"** · <@"+row.author_id+"> · <t:"+Math.floor(new Date(row.created_at).getTime()/1000)+":R>").join("\n")||"No hay confesiones pendientes.").slice(0,4000);
    return interaction.reply({embeds:[makeEmbed("🕵️ Cola de revisión",description)],ephemeral:true,allowedMentions:{parse:[]}});
  }
  if(subcommand==="historial"){
    const limit=premium?100:20;
    const result=await pool.query("SELECT id,status,created_at FROM confessions WHERE guild_id=$1 ORDER BY created_at DESC LIMIT $2",[interaction.guildId,limit]);
    const description=(result.rows.map(row=>"**#"+row.id+"** · "+({pending:"Pendiente",published:"Publicada",rejected:"Rechazada"})[row.status]+" · <t:"+Math.floor(new Date(row.created_at).getTime()/1000)+":R>").join("\n")||"No hay confesiones en el historial.").slice(0,4000);
    return interaction.reply({embeds:[makeEmbed("📚 Historial de confesiones",description)],ephemeral:true});
  }
  if(subcommand==="estadisticas"){
    const result=await pool.query("SELECT status,COUNT(*)::int AS total FROM confessions WHERE guild_id=$1 GROUP BY status",[interaction.guildId]);
    let description=result.rows.map(row=>"**"+({pending:"Pendientes",published:"Publicadas",rejected:"Rechazadas"})[row.status]+"**: "+row.total).join("\n")||"Todavía no hay confesiones.";
    if(premium){
      const metrics=await pool.query("SELECT COUNT(*) FILTER(WHERE status='published')::int AS published,AVG(EXTRACT(EPOCH FROM (published_at-created_at))/60) FILTER(WHERE status='published' AND published_at IS NOT NULL) AS avg_minutes,COUNT(*) FILTER(WHERE created_at>NOW()-INTERVAL '7 days')::int AS last_week FROM confessions WHERE guild_id=$1",[interaction.guildId]);
      const row=metrics.rows[0]||{};
      description+="\n\n**Publicadas:** "+(row.published||0)+"\n**Media hasta publicación:** "+(row.avg_minutes===null||row.avg_minutes===undefined?"—":Math.round(Number(row.avg_minutes))+" min")+"\n**Enviadas en 7 días:** "+(row.last_week||0);
    }
    return interaction.reply({embeds:[makeEmbed("📊 Estadísticas de confesiones",description)],ephemeral:true});
  }
  const id=interaction.options.getString("id",true).trim();
  const confession=await getConfession(interaction.guildId,id);
  if(!confession) return interaction.reply({embeds:[makeEmbed("Confesión no encontrada","No existe una confesión con ese ID.",ALERT)],ephemeral:true});
  if(subcommand==="publicar") return publishConfession(interaction,confession,config);
  if(subcommand==="rechazar"){
    const reason=interaction.options.getString("motivo",true).trim();
    if(reason.length<3) return interaction.reply({embeds:[makeEmbed("Motivo obligatorio","Explica el motivo del rechazo con al menos 3 caracteres.",ALERT)],ephemeral:true});
    return rejectConfession(interaction,confession,reason);
  }
}
async function handleReviewButton(interaction,config){
  if(!canManage(interaction,config)) return interaction.reply({embeds:[makeEmbed("Acceso restringido","No tienes permisos para revisar confesiones.",ALERT)],ephemeral:true});
  const [prefix,id]=interaction.customId.split(":");
  const confession=await getConfession(interaction.guildId,id);
  if(!confession) return interaction.reply({embeds:[makeEmbed("Confesión no encontrada","No existe esa confesión.",ALERT)],ephemeral:true});
  if(prefix==="nexus_confession_publish") return publishConfession(interaction,confession,config);
  if(prefix==="nexus_confession_reject"){
    const modal=new ModalBuilder().setCustomId("nexus_confession_reject_form:"+id).setTitle("Motivo del rechazo");
    const input=new TextInputBuilder().setCustomId("reason").setLabel("Motivo del rechazo").setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000);
    modal.addComponents(new ActionRowBuilder().addComponents(input));
    return interaction.showModal(modal);
  }
}
async function handleRejectModal(interaction,config){
  if(!canManage(interaction,config)) return interaction.reply({embeds:[makeEmbed("Acceso restringido","No tienes permisos para revisar confesiones.",ALERT)],ephemeral:true});
  const id=interaction.customId.split(":")[1];
  const confession=await getConfession(interaction.guildId,id);
  if(!confession) return interaction.reply({embeds:[makeEmbed("Confesión no encontrada","No existe esa confesión.",ALERT)],ephemeral:true});
  const reason=interaction.fields.getTextInputValue("reason").trim();
  if(reason.length<3) return interaction.reply({embeds:[makeEmbed("Motivo obligatorio","Añade un motivo de al menos 3 caracteres.",ALERT)],ephemeral:true});
  return rejectConfession(interaction,confession,reason);
}

export async function handleConfessionsInteraction(interaction){
  const isSubmit=interaction.isChatInputCommand()&&interaction.commandName==="confesar";
  const isStaff=interaction.isChatInputCommand()&&interaction.commandName==="confesiones";
  const isButton=interaction.isButton()&&interaction.customId.startsWith("nexus_confession_");
  const isModal=interaction.isModalSubmit()&&interaction.customId.startsWith("nexus_confession_reject_form:");
  if(!isSubmit&&!isStaff&&!isButton&&!isModal) return;
  if(!interaction.guildId) return interaction.reply({embeds:[makeEmbed("Servidor requerido","Confesiones solo funciona dentro de un servidor.",ALERT)],ephemeral:true});
  const config=configs.get(interaction.guildId)||{enabled:false,reviewChannelId:null,publishChannelId:null,staffRoleIds:[],customBlockedTerms:[],cooldownMinutes:15};
  const premium=await hasPermanentPremium(interaction.guildId).catch(()=>false);
  try{
    if(isSubmit) return await submitConfession(interaction,config,premium);
    if(isStaff) return await staffCommand(interaction,config,premium,interaction.options.getSubcommand());
    if(isButton) return await handleReviewButton(interaction,config);
    if(isModal) return await handleRejectModal(interaction,config);
  }catch(error){
    console.error("[CONFESIONES] Error procesando interacción:",error);
    const payload={embeds:[makeEmbed("Error de Confesiones","No se pudo completar la acción. Inténtalo de nuevo.",ALERT)],ephemeral:true};
    if(interaction.deferred||interaction.replied) await interaction.followUp(payload).catch(()=>{});
    else await interaction.reply(payload).catch(()=>{});
  }
}
